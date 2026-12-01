import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { Storage, atomicWrite } from '../server/storage.mjs';
import { createReviewServer, closeReviewServer } from '../server/api.mjs';
import { readConfig } from '../server/config.mjs';

const fixture = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
const expected = (version = 0, revision = 1) => ({ expectedFeedbackVersion: version, expectedReportRevision: revision });
async function setup(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-api-'));
  const storage = await new Storage(dir, options).init();
  const server = createReviewServer({ storage, logger: { error() {} }, ...options });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await closeReviewServer(server, storage); await rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) }).catch(cause => { throw new Error(`${method} ${url} failed`, { cause }); });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  return { dir, storage, server, base, call, report: structuredClone(fixture), url: `/api/sessions/${fixture.sessionId}` };
}
test('AC-01/02/03/05/09/10/11/12/13/14/20: complete publication and feedback API', async t => {
  const { call, report, url, storage } = await setup(t);
  assert.deepEqual((await call('GET', '/api/sessions')).body, { sessions: [] });
  assert.equal((await call('PUT', `${url}/report`, report)).status, 201);
  assert.equal((await call('PUT', `${url}/report`, report)).status, 200);
  assert.deepEqual((await call('GET', url)).body.report, report);
  const original = await readFile(path.join(storage.directory(report.sessionId), 'report.json'));
  const invalidContext = structuredClone(report); invalidContext.requirements[0].context.references[0].file = '../outside';
  for (const broken of [ { ...report, reviews: [] }, { ...report, requirements: [report.requirements[0], report.requirements[0]] }, { ...report, revision: '1' }, invalidContext ]) {
    const result = await call('PUT', `${url}/report`, broken); assert.equal(result.status, 400); assert.ok(result.body.error.details[0].path !== undefined);
  }
  assert.deepEqual(await readFile(path.join(storage.directory(report.sessionId), 'report.json')), original);
  const payload = { ...expected(), requirementId: 'R-001', text: '<img src=x onerror=alert(1)>' };
  const two = await Promise.all([call('POST', `${url}/comments`, payload), call('POST', `${url}/comments`, payload)]);
  assert.deepEqual(two.map(r => r.status).sort(), [201, 409]);
  let f = two.find(r => r.status === 201).body; const oldComment = structuredClone(f.comments[0]);
  f = (await call('PUT', `${url}/reviews/R-001`, { ...expected(1), status: 'changes_requested' })).body;
  assert.equal(f.version, 2);
  const feedbackFile = path.join(storage.directory(report.sessionId), 'feedback.json'); const bytes = await readFile(feedbackFile);
  assert.equal((await call('PUT', `${url}/report`, { ...report, title: 'different' })).status, 409);
  assert.equal((await call('PUT', `${url}/report`, { ...report, revision: 3 })).status, 409);
  const next = { ...report, revision: 2, requirements: [report.requirements[1]] };
  assert.equal((await call('PUT', `${url}/report`, next)).status, 200);
  assert.deepEqual(await readFile(feedbackFile), bytes);
  assert.equal((await call('POST', `${url}/comments`, { ...payload, ...expected(2, 1) })).status, 409);
  assert.equal((await call('PUT', `${url}/reviews/R-001`, { ...expected(2, 2), status: 'accepted' })).status, 404);
  for (const status of ['resolved', 'open']) {
    const response = await call('PATCH', `${url}/comments/${oldComment.id}`, { ...expected(f.version, 2), text: 'edited', status });
    assert.equal(response.status, 200); f = response.body;
    for (const key of ['id', 'requirementId', 'requirementTitle', 'reportRevision', 'createdAt']) assert.equal(f.comments[0][key], oldComment[key]);
  }
  assert.equal((await call('PUT', '/api/sessions/second/report', { ...report, sessionId: 'second' })).status, 201);
  assert.equal((await call('GET', '/api/sessions')).body.sessions.length, 2);
  assert.equal((await call('GET', '/api/sessions/second/feedback')).body.comments.length, 0);
  assert.deepEqual((await call('GET', url)).body.feedback, f);
});
test('AC-16/17: auth, Origin, Host, methods, content type, invalid JSON and limits', async t => {
  const token = 'a'.repeat(32);
  const { call, base, url, report } = await setup(t, { token });
  assert.equal((await call('GET', '/api/sessions')).status, 401);
  assert.equal((await call('GET', '/api/no-route')).status, 401);
  const auth = { Authorization: `Bearer ${token}` };
  assert.equal((await call('GET', '/api/sessions', undefined, auth)).status, 200);
  assert.equal((await call('GET', '/api/sessions', undefined, { ...auth, Origin: 'http://attacker.test' })).status, 403);
  assert.equal((await call('GET', '/api/sessions', undefined, { ...auth, Origin: base })).status, 200);
  assert.equal((await call('GET', '/api/sessions', undefined, { ...auth, Origin: 'null' })).status, 403);
  const badHost = await new Promise(resolve => {
    http.get(`${base}/api/sessions`, { headers: { ...auth, Host: `attacker.test:${new URL(base).port}` } }, res => { res.resume(); resolve(res.statusCode); });
  }); assert.equal(badHost, 403);
  const method = await call('DELETE', url, undefined, auth); assert.equal(method.status, 405); assert.equal(method.headers.get('allow'), 'GET');
  assert.equal((await call('PUT', `${url}/report`, report, { ...auth, 'Content-Type': 'text/plain' })).status, 415);
  const malformed = await fetch(`${base}${url}/report`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{' }); assert.equal(malformed.status, 400);
  for (const suffix of ['%2e%2e%2foutside', 'UPPER', 'a%5cb']) assert.equal((await call('PUT', `/api/sessions/${suffix}/report`, report, auth)).status, 400);
  assert.equal((await call('PUT', `${url}/report`, { ...report, description: 'x'.repeat(5 * 1024 * 1024) }, auth)).status, 413);
  assert.equal((await call('POST', `${url}/comments`, { text: 'x'.repeat(65536) }, auth)).status, 413);
  assert.equal((await call('PUT', `${url}/report`, report, auth)).status, 201);
  const unknown = await call('POST', `${url}/comments`, { ...expected(), requirementId: 'R-001', text: 'x', createdAt: new Date().toISOString() }, auth); assert.equal(unknown.status, 400);
});
test('AC-18/19: disk failure and corrupted persisted feedback produce 500 without resetting data', async t => {
  let fail = false;
  const { call, report, url, storage } = await setup(t, { writeJson: (file, value) => atomicWrite(file, value, { beforeRename: () => { if (fail) throw new Error('simulated'); } }) });
  await call('PUT', `${url}/report`, report);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json'); const before = await readFile(file); fail = true;
  const failed = await call('POST', `${url}/comments`, { ...expected(), requirementId: 'R-001', text: 'draft' });
  assert.equal(failed.status, 500); assert.deepEqual(await readFile(file), before);
  assert.equal(JSON.stringify(failed.body).includes(storage.dataDir), false);
  fail = false; await writeFile(file, 'broken');
  assert.equal((await call('GET', url)).status, 500);
  assert.equal((await call('GET', '/api/sessions')).status, 500);
  assert.equal(await readFile(file, 'utf8'), 'broken');
});
test('configuration rejects insecure LAN and invalid settings', () => {
  for (const env of [{ AGENT_REVIEW_HOST: '0.0.0.0' }, { AGENT_REVIEW_HOST: '192.168.1.2', AGENT_REVIEW_TOKEN: 'short' }, { AGENT_REVIEW_PORT: '0' }, { AGENT_REVIEW_PORT: 'NaN' }, { AGENT_REVIEW_HOST: 'evil.test' }]) assert.throws(() => readConfig(env));
  assert.equal(readConfig({}).host, '127.0.0.1');
  assert.equal(readConfig({ AGENT_REVIEW_HOST: '0.0.0.0', AGENT_REVIEW_TOKEN: 'x'.repeat(32) }).host, '0.0.0.0');
});
test('static shell is public, CSP and no-store applied; arbitrary paths never served', async t => {
  const { base } = await setup(t, { token: 'x'.repeat(32) });
  // Run once UI files exist.
  for (const file of ['/', '/app.js', '/diff.js', '/diff-view.js', '/styles.css']) {
    const response = await fetch(base + file); assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await fetch(`${base}/schemas/report.schema.json`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e%2fimplementation-review-mvp.md`)).status, 404);
});
