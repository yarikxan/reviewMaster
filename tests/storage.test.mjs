import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Storage, atomicWrite } from '../server/storage.mjs';
import { DOCUMENT_LIMIT, validateFeedback } from '../server/validation.mjs';

const fixture = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
async function setup(t, options) {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storage = await new Storage(dir, options).init();
  return { dir, storage, report: structuredClone(fixture) };
}
const expected = (feedbackVersion = 0, reportRevision = 1) => ({ expectedFeedbackVersion: feedbackVersion, expectedReportRevision: reportRevision });
test('publish, isolated sessions, persistence, immutable feedback across revisions, removed comments', async t => {
  const { dir, storage, report } = await setup(t);
  assert.equal((await storage.publishReport(report.sessionId, report)).created, true);
  let f = await storage.mutateFeedback(report.sessionId, 'comment', { ...expected(), requirementId: 'R-001', text: '<script>text</script>' });
  f = await storage.mutateFeedback(report.sessionId, 'review', { ...expected(1), status: 'accepted' }, 'R-001');
  assert.equal(f.version, 2);
  const old = structuredClone(f.comments[0]);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json');
  const bytes = await readFile(file);
  const r2 = structuredClone(report); r2.revision = 2; r2.requirements.shift();
  await storage.publishReport(report.sessionId, r2);
  assert.deepEqual(await readFile(file), bytes);
  const restarted = await new Storage(dir).init();
  assert.deepEqual((await restarted.read(report.sessionId)).feedback, f);
  for (const status of ['resolved', 'open']) {
    f = await restarted.mutateFeedback(report.sessionId, 'patch', { ...expected(f.version, 2), status, text: 'edited' }, old.id);
    for (const field of ['id', 'requirementId', 'requirementTitle', 'reportRevision', 'createdAt']) assert.equal(f.comments[0][field], old[field]);
  }
  await assert.rejects(restarted.mutateFeedback(report.sessionId, 'review', { ...expected(f.version, 2), status: 'pending' }, 'R-001'), { status: 404 });
  const second = { ...report, sessionId: 'other' }; await storage.publishReport('other', second);
  assert.equal((await storage.list()).length, 2);
  assert.equal((await storage.readFeedback('other')).version, 0);
});
test('same revision is structurally idempotent; skip, rollback and changed replay conflict', async t => {
  const { storage, report } = await setup(t);
  await assert.rejects(storage.publishReport(report.sessionId, { ...report, revision: 2 }), { status: 409 });
  await storage.publishReport(report.sessionId, report);
  assert.equal((await storage.publishReport(report.sessionId, Object.fromEntries(Object.entries(report).reverse()))).created, false);
  for (const r of [{ ...report, title: 'changed' }, { ...report, revision: 3 }]) await assert.rejects(storage.publishReport(report.sessionId, r), { status: 409 });
});
test('accepting the same status on a new revision explicitly refreshes the review', async t => {
  const { storage, report } = await setup(t); await storage.publishReport(report.sessionId, report);
  await storage.mutateFeedback(report.sessionId, 'review', { ...expected(), status: 'accepted' }, 'R-001');
  await storage.publishReport(report.sessionId, { ...report, revision: 2 });
  const f = await storage.mutateFeedback(report.sessionId, 'review', { ...expected(1, 2), status: 'accepted' }, 'R-001');
  assert.equal(f.version, 2); assert.equal(f.reviews[0].reviewedRevision, 2);
});
test('a mutation exceeding the serialized document limit leaves the prior feedback intact', async t => {
  const { storage, report } = await setup(t); await storage.publishReport(report.sessionId, report);
  const f = await storage.readFeedback(report.sessionId);
  const make = text => ({ id: randomUUID(), requirementId: 'R-001', requirementTitle: 'Title', reportRevision: 1, text, status: 'open', createdAt: f.updatedAt, updatedAt: f.updatedAt });
  const byteSize = value => Buffer.byteLength(JSON.stringify(value));
  const full = make('я'.repeat(4000));
  while (byteSize(f) + byteSize(full) + 2 < DOCUMENT_LIMIT - 1000) f.comments.push({ ...full, id: randomUUID() });
  const last = make('я'); f.comments.push(last);
  last.text = 'я'.repeat(Math.floor((DOCUMENT_LIMIT - 1000 - byteSize(f)) / 2) + 1);
  validateFeedback(f, report);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json'); const bytes = JSON.stringify(f);
  await writeFile(file, bytes);
  await assert.rejects(storage.mutateFeedback(report.sessionId, 'comment', { ...expected(), requirementId: 'R-001', text: 'я'.repeat(4000) }), { status: 413 });
  assert.equal(await readFile(file, 'utf8'), bytes);
});
test('queue prevents lost updates and recovers after conflicts; old revision cannot mutate', async t => {
  const { storage, report } = await setup(t); await storage.publishReport(report.sessionId, report);
  const payload = { ...expected(), requirementId: 'R-001', text: 'one' };
  const results = await Promise.allSettled([storage.mutateFeedback(report.sessionId, 'comment', payload), storage.mutateFeedback(report.sessionId, 'comment', payload)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  await storage.publishReport(report.sessionId, { ...report, revision: 2 });
  await assert.rejects(storage.mutateFeedback(report.sessionId, 'comment', { ...payload, expectedFeedbackVersion: 1 }), { status: 409 });
  const f = await storage.mutateFeedback(report.sessionId, 'review', { ...expected(1, 2), status: 'pending' }, 'R-001');
  assert.equal(f.version, 2);
  assert.equal((await storage.mutateFeedback(report.sessionId, 'review', { ...expected(2, 2), status: 'pending' }, 'R-001')).version, 2);
});
test('corrupted or missing feedback is preserved, including publication and list', async t => {
  const { storage, report } = await setup(t); await storage.publishReport(report.sessionId, report);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json');
  await writeFile(file, '{broken');
  for (const fn of [() => storage.read(report.sessionId), () => storage.list(), () => storage.publishReport(report.sessionId, { ...report, revision: 2 })]) await assert.rejects(fn(), { status: 500 });
  assert.equal(await readFile(file, 'utf8'), '{broken');
  await rm(file); await assert.rejects(storage.read(report.sessionId), { status: 500 });
  await assert.rejects(storage.publishReport(report.sessionId, { ...report, revision: 2 }), { status: 500 });
});
test('write error before rename preserves valid target and cleans temp files', async t => {
  let fail = false;
  const { storage, report } = await setup(t, { writeJson: (file, value) => atomicWrite(file, value, { beforeRename: () => { if (fail) throw new Error('Simulated disk error'); } }) });
  await storage.publishReport(report.sessionId, report);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json');
  const before = await readFile(file); fail = true;
  await assert.rejects(storage.mutateFeedback(report.sessionId, 'comment', { ...expected(), requirementId: 'R-001', text: 'must not save' }));
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual((await readdir(storage.directory(report.sessionId))).sort(), ['feedback.json', 'report.json', 'workflow.json']);
});
test('valid JSON with the wrong root type is corruption, never an absent file', async t => {
  const { storage, report } = await setup(t);
  await storage.publishReport(report.sessionId, report);
  const dir = storage.directory(report.sessionId);
  for (const file of ['feedback.json', 'report.json']) {
    const name = path.join(dir, file); const before = await readFile(name);
    for (const body of ['null', 'false', '0', '[]', '{}']) {
      await writeFile(name, body);
      await assert.rejects(storage.read(report.sessionId), { status: 500 });
      await assert.rejects(storage.publishReport(report.sessionId, { ...report, revision: 2 }), { status: 500 });
      assert.equal(await readFile(name, 'utf8'), body);
    }
    await writeFile(name, before);
  }
});
test('interrupted first publication reuses only a valid empty version-zero orphan', async t => {
  let failReport = true;
  const { storage, report } = await setup(t, { writeJson: (file, value) => { if (failReport && path.basename(file) === 'report.json') throw new Error('interrupted'); return atomicWrite(file, value); } });
  await assert.rejects(storage.publishReport(report.sessionId, report));
  assert.deepEqual(await storage.list(), []);
  const file = path.join(storage.directory(report.sessionId), 'feedback.json'); const before = await readFile(file);
  failReport = false; await storage.publishReport(report.sessionId, report); assert.deepEqual(await readFile(file), before);
  await rm(path.join(storage.directory(report.sessionId), 'report.json'));
  const f = JSON.parse(before); f.version = 1; await writeFile(file, JSON.stringify(f));
  await assert.rejects(storage.publishReport(report.sessionId, report), { status: 500 });
  assert.equal(JSON.parse(await readFile(file)).version, 1);
});
test('safe prefixed Windows names and rejected symlink session directory', async t => {
  const { dir, storage, report } = await setup(t);
  await storage.publishReport('con', { ...report, sessionId: 'con' });
  assert.match(storage.directory('con'), /session-con$/);
  const outside = path.join(dir, 'outside'); await mkdir(outside);
  // A Windows directory junction does not require administrator symlink privileges.
  await symlink(outside, storage.directory('linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(storage.publishReport('linked', { ...report, sessionId: 'linked' }), { status: 500 });
  assert.deepEqual(await readdir(outside), []);
});
