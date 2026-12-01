import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Storage } from '../server/storage.mjs';
import { createReviewServer, closeReviewServer } from '../server/api.mjs';

const report = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
async function setup(t, token) {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-http-')), storage = await new Storage(dir).init();
  const server = createReviewServer({ storage, token, logger: { error() {} } }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await closeReviewServer(server, storage); await rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, suffix, body, headers = {}) => {
    const res = await fetch(base + suffix, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { call, storage, base, url: `/api/sessions/${report.sessionId}` };
}
test('health observes authentication, origin, methods and contains no private information', async t => {
  const { base, call } = await setup(t, 'a'.repeat(32));
  assert.equal((await fetch(base + '/api/health')).status, 401);
  assert.deepEqual((await call('GET', '/api/health')).body, { service: 'reviewmaster', status: 'ready', apiVersion: 1 });
  assert.equal((await call('GET', '/api/health', undefined, { Origin: 'http://evil.test' })).status, 403);
  assert.equal((await call('POST', '/api/health', {})).status, 405);
});
test('HTTP review gate, immutable snapshot, managed publication identity and no arbitrary command registration', async t => {
  const { call, storage, url } = await setup(t);
  assert.equal((await call('PUT', url + '/report', report)).status, 201);
  await storage.workflow.register(report.sessionId, { id: 'opaque', enabled: false, maxIterations: 5, workspace: 'private-path', threadId: 'private-thread' });
  const state = await call('GET', url); assert.equal(state.body.workflow.state, 'awaiting_review');
  assert.equal(JSON.stringify(state.body).includes('private-path'), false); assert.equal(JSON.stringify(state.body).includes('private-thread'), false);
  const expected = { expectedReportRevision: 1, expectedFeedbackVersion: 0 };
  const submissionId = randomUUID();
  assert.equal((await call('POST', url + '/review-submit', { ...expected, submissionId, decision: 'approve' })).status, 409);
  assert.equal((await call('POST', url + '/comments', { ...expected, requirementId: 'R-001', text: 'Fix this.' })).status, 201);
  const body = { ...expected, expectedFeedbackVersion: 1, submissionId, decision: 'request_changes' };
  assert.equal((await call('POST', url + '/review-submit', body)).status, 201);
  assert.equal((await call('POST', url + '/review-submit', body)).status, 200);
  const snapshot = (await call('GET', url + '/submissions/' + submissionId)).body;
  assert.equal(snapshot.feedback.version, 1); assert.deepEqual(snapshot.report, report);
  const reg = { id: 'opaque', enabled: true }; const job = await storage.workflow.claim(report.sessionId, reg, true);
  const next = { ...structuredClone(report), revision: 2 };
  next.requirements[0].context.summary = 'Updated context for the next review.';
  assert.equal((await call('PUT', url + '/report', next)).status, 409);
  assert.equal((await call('POST', url + '/agent-status', { runId: randomUUID(), submissionId, phase: 'verifying' })).status, 409);
  assert.equal((await call('POST', url + '/agent-status', { runId: job.workflow.lastRun.runId, submissionId, phase: 'verifying' })).status, 200);
  assert.equal((await call('PUT', url + '/report', next, { 'X-Review-Run-Id': job.workflow.lastRun.runId, 'X-Review-Submission-Id': submissionId })).status, 200);
  assert.deepEqual((await call('GET', url + '/submissions/' + submissionId)).body.report, report);
  for (const [method, route, payload] of [
    ['PUT', '/workflow', { state: 'completed' }], ['POST', '/register', { command: 'calc.exe' }],
    ['POST', '/workflow-actions', { action: 'execute', expectedWorkflowVersion: 1, command: 'calc.exe' }],
    ['POST', '/review-submit', { ...body, command: 'calc.exe' }], ['POST', '/agent-status', { runId: job.workflow.lastRun.runId, submissionId, phase: 'completed' }]
  ]) assert.ok([400, 404, 405].includes((await call(method, url + route, payload)).status));
});
test('agent-client uses environment auth and managed headers across real subprocess HTTP calls', async t => {
  const token = 'client-test-'.padEnd(40, 'x'); const { storage, base } = await setup(t, token);
  const env = { ...process.env, AGENT_REVIEW_TOKEN: token, REVIEWMASTER_URL: base, REVIEWMASTER_SESSION_ID: report.sessionId, REVIEWMASTER_SUBMISSION_ID: '', REVIEWMASTER_RUN_ID: '' };
  const client = async (...args) => {
    const result = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/agent-client.mjs', import.meta.url)), ...args], { env, windowsHide: true });
    assert.equal(result.stdout.includes(token), false); assert.equal(result.stderr.includes(token), false); return JSON.parse(result.stdout);
  };
  assert.equal((await client('health')).service, 'reviewmaster');
  const file = path.join(storage.dataDir, 'report-input.json'); await writeFile(file, JSON.stringify(report));
  assert.equal((await client('publish', file)).revision, 1);
  await storage.mutateFeedback(report.sessionId, 'comment', { expectedReportRevision: 1, expectedFeedbackVersion: 0, requirementId: 'R-001', text: 'Fix this.' });
  const submissionId = randomUUID(); await storage.workflow.submit(report.sessionId, { submissionId, decision: 'request_changes', expectedReportRevision: 1, expectedFeedbackVersion: 1 });
  await storage.workflow.register(report.sessionId, { id: 'client', enabled: false, maxIterations: 5 });
  const job = await storage.workflow.claim(report.sessionId, { id: 'client' }, true);
  env.REVIEWMASTER_SUBMISSION_ID = submissionId; env.REVIEWMASTER_RUN_ID = job.workflow.lastRun.runId;
  assert.equal((await client('submission', report.sessionId, submissionId)).feedback.comments.length, 1);
  assert.equal((await client('verifying', report.sessionId)).workflow.state, 'verifying');
  await writeFile(file, JSON.stringify({ ...report, revision: 2 })); assert.equal((await client('publish', file)).revision, 2);
  assert.equal((await storage.workflow.finish(report.sessionId, env.REVIEWMASTER_RUN_ID, { code: 'OK' })).state, 'awaiting_review');
});
