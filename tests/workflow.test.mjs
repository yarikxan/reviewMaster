import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Storage, atomicWrite } from '../server/storage.mjs';
import { TRANSITIONS, transition } from '../server/workflow.mjs';
import { validateWorkflow, validateSubmission } from '../server/validation.mjs';
import { ReviewBridge } from '../bridge/bridge.mjs';
import { FakeExecutor } from '../bridge/fake-executor.mjs';
import { validateBridgeConfig } from '../bridge/config.mjs';

const fixture = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
async function setup(t, options) {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-workflow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = await new Storage(dir, options).init(); const id = fixture.sessionId;
  const report = structuredClone(fixture); await storage.publishReport(id, report);
  const registration = { id: 'test-agent', sessionId: id, threadId: randomUUID(), workspace: dir, profile: 'safe', enabled: true, exclusiveUse: true, maxIterations: 5 };
  const config = { schemaVersion: 1, controlDir: path.join(dir, 'controller'), serverUrl: 'http://127.0.0.1:8765', allowedRoots: [dir], codexExecutable: process.execPath, profiles: { safe: { sandbox: 'workspace-write', approval: 'on-request' } }, registrations: [registration] };
  return { dir, storage, id, report, registration, config };
}
async function comment(s) {
  const { report, feedback } = await s.storage.read(s.id);
  return s.storage.mutateFeedback(s.id, 'comment', { expectedReportRevision: report.revision, expectedFeedbackVersion: feedback.version, requirementId: report.requirements[0].id, text: 'Исправить обработку отмены.' });
}
async function submit(s, decision = 'request_changes', submissionId = randomUUID()) {
  const { report, feedback } = await s.storage.read(s.id);
  return s.storage.workflow.submit(s.id, { decision, submissionId, expectedReportRevision: report.revision, expectedFeedbackVersion: feedback.version });
}
async function queued(t, options) { const s = await setup(t, options); await comment(s); await submit(s); return s; }
async function bridge(s, executor) { const b = await new ReviewBridge({ storage: s.storage, config: s.config, executor }).open(); await b.register(); return b; }
async function publish(s, job) {
  return s.storage.publishReport(s.id, { ...s.report, revision: job.submission.reportRevision + 1 }, { submissionId: job.submission.submissionId, runId: job.workflow.lastRun.runId });
}

test('workflow/submission schema strictness, semantic identities and exhaustive transition matrix', async t => {
  validateWorkflow(JSON.parse(await readFile(new URL('../examples/workflow.json', import.meta.url))));
  validateSubmission(JSON.parse(await readFile(new URL('../examples/submission.json', import.meta.url))));
  const s = await queued(t); const { workflow } = await s.storage.workflow.snapshot(s.id);
  validateWorkflow(workflow); const snapshot = await s.storage.workflow.submission(s.id, workflow.submissionId); validateSubmission(snapshot);
  for (const value of [{ ...workflow, state: 'other' }, { ...workflow, extra: true }, { ...workflow, version: '1' }, { ...workflow, iterationId: null }]) assert.throws(() => validateWorkflow(value));
  for (const value of [{ ...snapshot, reportRevision: 8 }, { ...snapshot, sessionId: 'wrong' }, { ...snapshot, extra: true }]) assert.throws(() => validateSubmission(value));
  for (const from of Object.keys(TRANSITIONS)) for (const to of Object.keys(TRANSITIONS)) {
    const w = { ...workflow, state: from };
    if (TRANSITIONS[from].includes(to)) assert.equal(transition(w, to).state, to);
    else assert.throws(() => transition(w, to), { code: 'STATE_CONFLICT' });
  }
});
test('legacy lazy initialization never enrolls or executes agents; comments do not queue work', async t => {
  const s = await setup(t); await unlink(path.join(s.storage.directory(s.id), 'workflow.json'));
  const w = (await s.storage.workflow.snapshot(s.id)).workflow;
  assert.equal(w.state, 'awaiting_review'); assert.equal(w.registration.autoContinue, false);
  await comment(s); assert.equal((await s.storage.workflow.snapshot(s.id)).workflow.state, 'awaiting_review');
  const fake = new FakeExecutor(); const b = await new ReviewBridge({ storage: s.storage, config: { ...s.config, registrations: [] }, executor: fake }).open();
  try { assert.equal((await b.tick()).executed, false); assert.equal(fake.calls.length, 0); } finally { await b.close(); }
});
test('snapshot is immutable, UUID replay is idempotent, stale versions and concurrent browsers conflict', async t => {
  const s = await setup(t); await comment(s);
  const payload = { submissionId: randomUUID(), decision: 'request_changes', expectedReportRevision: 1, expectedFeedbackVersion: 1 };
  const copy = await new Storage(s.dir).init();
  const results = await Promise.allSettled([s.storage.workflow.submit(s.id, payload), copy.workflow.submit(s.id, { ...payload, submissionId: randomUUID() })]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const first = results.find(r => r.status === 'fulfilled').value;
  const used = { ...payload, submissionId: first.submission.submissionId };
  const bytes = await readFile(path.join(s.storage.directory(s.id), 'submissions', `${used.submissionId}.json`));
  await comment(s);
  assert.equal((await s.storage.workflow.submit(s.id, used)).replayed, true);
  await assert.rejects(s.storage.workflow.submit(s.id, { ...used, decision: 'approve' }), { code: 'SUBMISSION_CONFLICT' });
  assert.deepEqual(await readFile(path.join(s.storage.directory(s.id), 'submissions', `${used.submissionId}.json`)), bytes);
  assert.equal((await s.storage.workflow.snapshot(s.id)).workflow.iteration, 1);
  const other = await setup(t); await comment(other);
  for (const stale of [{ expectedFeedbackVersion: 0 }, { expectedReportRevision: 2 }]) await assert.rejects(other.storage.workflow.submit(other.id, { ...payload, ...stale }), { code: 'VERSION_CONFLICT' });
});
test('approval requires all current accepted reviews and no open comments, including removed requirements', async t => {
  const s = await setup(t);
  await assert.rejects(submit(s, 'approve'), { code: 'REVIEW_NOT_READY' });
  await assert.rejects(submit(s), { code: 'REVIEW_NOT_READY' });
  let f = await s.storage.mutateFeedback(s.id, 'review', { expectedReportRevision: 1, expectedFeedbackVersion: 0, status: 'changes_requested' }, 'R-001');
  await assert.rejects(submit(s), { code: 'REVIEW_NOT_READY' });
  f = await comment(s);
  await s.storage.publishReport(s.id, { ...s.report, revision: 2, requirements: [s.report.requirements[1]] });
  await s.storage.mutateFeedback(s.id, 'review', { expectedReportRevision: 2, expectedFeedbackVersion: f.version, status: 'accepted' }, 'R-002');
  await assert.rejects(submit(s, 'approve'), { code: 'REVIEW_NOT_READY' });
});
for (const failName of ['submissions/', 'workflow.json']) test(`durable submission journal recovers crash before ${failName}`, async t => {
  let fail = false;
  const s = await setup(t, { writeJson: async (file, value, options) => {
    if (fail && (failName === 'submissions/' ? file.includes(`${path.sep}submissions${path.sep}`) : file.endsWith('workflow.json'))) throw new Error('crash');
    return atomicWrite(file, value, options);
  } });
  await comment(s); fail = true;
  const id = randomUUID(); await assert.rejects(submit(s, 'request_changes', id));
  const restarted = await new Storage(s.dir).init(); const w = (await restarted.workflow.snapshot(s.id)).workflow;
  assert.equal(w.state, 'queued'); assert.equal(w.submissionId, id);
  assert.equal((await restarted.workflow.submission(s.id, id)).feedback.comments.length, 1);
  await assert.rejects(readFile(path.join(s.storage.directory(s.id), 'transaction.json')), { code: 'ENOENT' });
});
test('report/workflow transaction recovers after report write and before workflow replace', async t => {
  let fail = false;
  const s = await setup(t, { writeJson: (file, value, options) => { if (fail && file.endsWith('workflow.json')) throw new Error('crash'); return atomicWrite(file, value, options); } });
  fail = true; await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 2 }));
  const restarted = await new Storage(s.dir).init(); const result = await restarted.workflow.snapshot(s.id);
  assert.equal(result.report.revision, 2); assert.equal(result.workflow.reportRevision, 2);
});
test('invalid recovery journal is preserved and cannot write arbitrary paths', async t => {
  const s = await setup(t); const file = path.join(s.storage.directory(s.id), 'transaction.json');
  const value = { schemaVersion: 1, sessionId: s.id, writes: [{ name: '../escape.json', value: {} }] };
  await writeFile(file, JSON.stringify(value)); await assert.rejects(s.storage.read(s.id), { code: 'RECOVERY_REQUIRED' });
  assert.deepEqual(JSON.parse(await readFile(file)), value);
});
test('E2E revision 1 → submit → fake executor → revision 2 → human approval → completed', async t => {
  const s = await queued(t); const fake = new FakeExecutor(async job => { await publish(s, job); return { code: 'OK' }; });
  const b = await bridge(s, fake);
  try {
    const result = await b.tick(); assert.equal(result.workflow.state, 'awaiting_review'); assert.equal(result.workflow.lastRun.outcome, 'succeeded');
    assert.equal((await b.tick()).executed, false); assert.equal(fake.calls.length, 1);
    let { feedback } = await s.storage.read(s.id);
    feedback = await s.storage.mutateFeedback(s.id, 'patch', { expectedReportRevision: 2, expectedFeedbackVersion: feedback.version, status: 'resolved' }, feedback.comments[0].id);
    for (const r of s.report.requirements) feedback = await s.storage.mutateFeedback(s.id, 'review', { expectedReportRevision: 2, expectedFeedbackVersion: feedback.version, status: 'accepted' }, r.id);
    assert.equal((await submit(s, 'approve')).workflow.state, 'completed');
    assert.equal((await b.tick()).executed, false);
  } finally { await b.close(); }
});
test('competing controllers and competing claims cannot execute the same submission', async t => {
  const s = await queued(t); const b = await bridge(s, new FakeExecutor());
  const other = new ReviewBridge({ storage: s.storage, config: s.config, executor: new FakeExecutor() });
  try {
    await assert.rejects(other.open(), { code: 'LOCK_BUSY' });
    const copy = await new Storage(s.dir).init();
    const claims = await Promise.all([s.storage.workflow.claim(s.id, s.registration), copy.workflow.claim(s.id, s.registration)]);
    assert.equal(claims.filter(Boolean).length, 1);
  } finally { await b.close(); }
});
for (const mode of ['no-report', 'wrong-revision', 'wrong-session', 'start-error']) test(`fake executor failure: ${mode}`, async t => {
  const s = await queued(t);
  const fake = new FakeExecutor(async job => {
    if (mode === 'start-error') return { code: 'START_FAILED' };
    if (mode === 'wrong-revision') await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 3 }, { runId: job.workflow.lastRun.runId, submissionId: job.submission.submissionId }), { code: 'REVISION_CONFLICT' });
    if (mode === 'wrong-session') await s.storage.publishReport('wrong', { ...s.report, sessionId: 'wrong' });
    return { code: 'OK' };
  });
  const b = await bridge(s, fake);
  try { const result = await b.tick(); assert.equal(result.workflow.state, 'failed'); assert.equal(result.workflow.lastRun.code, mode === 'start-error' ? 'START_FAILED' : 'REPORT_NOT_PUBLISHED'); }
  finally { await b.close(); }
});
test('restarting a controller blocks uncertain execution and only explicit local reconciliation enables retry', async t => {
  const s = await queued(t); let b = await bridge(s, new FakeExecutor());
  const job = await s.storage.workflow.claim(s.id, s.registration); await b.close();
  b = await new ReviewBridge({ storage: s.storage, config: s.config, executor: new FakeExecutor() }).open();
  try {
    let w = (await s.storage.workflow.snapshot(s.id)).workflow; assert.equal(w.state, 'blocked'); assert.equal((await b.tick()).blocked, true);
    await assert.rejects(s.storage.workflow.action(s.id, { action: 'retry', expectedWorkflowVersion: w.version }), { code: 'RECOVERY_REQUIRED' });
    await assert.rejects(s.storage.workflow.action(s.id, { action: 'cancel', expectedWorkflowVersion: w.version }), { code: 'RECOVERY_REQUIRED' });
    await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 2 }), { code: 'RECOVERY_REQUIRED' });
    w = await s.storage.workflow.reconcile(s.id, { expectedWorkflowVersion: w.version, executorStopped: true });
    assert.equal(w.state, 'failed'); w = await s.storage.workflow.action(s.id, { action: 'retry', expectedWorkflowVersion: w.version });
    assert.equal(w.state, 'queued'); assert.notEqual(w.iterationId, job.workflow.iterationId);
  } finally { await b.close(); }
});
test('publication replay after lost response succeeds; restart after uncertain exit reconciles an already published report', async t => {
  const s = await queued(t); const b = await bridge(s, new FakeExecutor(async job => {
    await publish(s, job); assert.equal((await publish(s, job)).created, false); throw new Error('connection lost after publication');
  }));
  try {
    const { workflow: w } = await b.tick(); assert.equal(w.state, 'blocked');
    const fixed = await s.storage.workflow.reconcile(s.id, { expectedWorkflowVersion: w.version, executorStopped: true });
    assert.equal(fixed.state, 'awaiting_review'); assert.equal(fixed.reportRevision, 2);
  } finally { await b.close(); }
});
test('cancel queued work, disable automation, and interrupt an active fake executor without rollback', async t => {
  const s = await queued(t); const b = await bridge(s, new FakeExecutor(async (job, { signal }) => {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return { code: 'CANCELLED' };
  }));
  try {
    let w = (await s.storage.workflow.snapshot(s.id)).workflow;
    w = await s.storage.workflow.action(s.id, { action: 'cancel', expectedWorkflowVersion: w.version }); assert.equal(w.state, 'cancelled');
    assert.equal((await b.tick()).executed, false);
    w = await s.storage.workflow.action(s.id, { action: 'retry', expectedWorkflowVersion: w.version });
    const running = b.tick();
    while ((await s.storage.workflow.snapshot(s.id)).workflow.state === 'queued') await new Promise(r => setTimeout(r, 10));
    w = (await s.storage.workflow.snapshot(s.id)).workflow;
    await s.storage.workflow.action(s.id, { action: 'cancel', expectedWorkflowVersion: w.version });
    assert.equal((await running).workflow.state, 'cancelled');
    w = (await s.storage.workflow.snapshot(s.id)).workflow;
    w = await s.storage.workflow.action(s.id, { action: 'disable', expectedWorkflowVersion: w.version }); assert.equal(w.registration.autoContinue, false);
    assert.equal((await s.storage.read(s.id)).report.revision, 1);
  } finally { await b.close(); }
});
test('manual workflow works without a bridge; manual rework requires the submitted identity', async t => {
  const s = await queued(t); const w = (await s.storage.workflow.snapshot(s.id)).workflow;
  await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 2 }), { code: 'SUBMISSION_CONFLICT' });
  await s.storage.publishReport(s.id, { ...s.report, revision: 2 }, { submissionId: w.submissionId });
  assert.equal((await s.storage.workflow.snapshot(s.id)).workflow.state, 'awaiting_review');
});
test('local registration validates profiles, canonical workspaces and exclusive-use opt-in', async t => {
  const s = await setup(t); await validateBridgeConfig(s.config);
  for (const change of [c => c.registrations[0].exclusiveUse = false, c => c.registrations[0].workspace = path.dirname(s.dir), c => c.profiles.safe.sandbox = 'danger-full-access', c => c.registrations[0].command = 'evil', c => c.serverUrl = 'http://attacker.test']) {
    const c = structuredClone(s.config); change(c); await assert.rejects(validateBridgeConfig(c));
  }
});
test('independent OS processes serialize job claims and controller ownership', async t => {
  const s = await queued(t); await s.storage.workflow.register(s.id, s.registration);
  function worker(mode, s) {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/storage-worker.mjs', import.meta.url)), mode, s.dir, s.id], { windowsHide: true });
    let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.resume();
    const finished = once(child, 'exit').then(([code]) => ({ code, output: output.trim() }));
    return { child, finished };
  }
  const a = worker('claim', s), b = worker('claim', s); const claims = await Promise.all([a.finished, b.finished]);
  assert.deepEqual(claims.map(x => x.output).sort(), ['false', 'true']);
  const other = await setup(t), first = worker('controller', other);
  await once(first.child.stdout, 'data'); const second = worker('controller', other);
  assert.equal((await second.finished).output, 'LOCK_BUSY'); assert.equal((await first.finished).code, 0);
});
test('disabled automatic execution needs exact local authorization and managed publication cannot conflict', async t => {
  const s = await queued(t); s.registration.enabled = false; s.registration.exclusiveUse = false;
  const fake = new FakeExecutor(async job => {
    await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 2 }, { runId: randomUUID(), submissionId: job.submission.submissionId }), { code: 'RUN_CONFLICT' });
    await publish(s, job);
    await assert.rejects(s.storage.publishReport(s.id, { ...s.report, revision: 3 }, { runId: job.workflow.lastRun.runId, submissionId: job.submission.submissionId }), { code: 'RUN_CONFLICT' });
    return { code: 'OK' };
  });
  const b = await bridge(s, fake);
  try {
    assert.equal((await b.tick()).executed, false);
    assert.equal((await b.tick({ sessionId: s.id, submissionId: randomUUID() })).executed, false);
    const w = (await s.storage.workflow.snapshot(s.id)).workflow;
    assert.equal((await b.tick({ sessionId: s.id, submissionId: w.submissionId })).workflow.state, 'awaiting_review');
    assert.equal(fake.calls.length, 1);
  } finally { await b.close(); }
});
test('automatic iteration cap blocks scheduling; a deliberate local run may exceed the automatic cap', async t => {
  const s = await queued(t); s.registration.maxIterations = 1;
  const b = await bridge(s, new FakeExecutor(async job => { await publish(s, job); return { code: 'OK' }; }));
  try {
    await b.tick(); await submit(s); assert.equal((await b.tick()).executed, false);
    let w = (await s.storage.workflow.snapshot(s.id)).workflow; assert.equal(w.problem.code, 'ITERATION_LIMIT');
    w = await s.storage.workflow.action(s.id, { action: 'retry', expectedWorkflowVersion: w.version });
    assert.equal((await b.tick({ sessionId: s.id, submissionId: w.submissionId })).workflow.reportRevision, 3);
  } finally { await b.close(); }
});
