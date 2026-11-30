import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { CodexExecutor, buildCommand } from '../bridge/codex-executor.mjs';

async function setup(t, mode = 'ok') {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-codex-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const record = path.join(dir, 'transport.json');
  const job = { registration: { threadId: randomUUID(), workspace: dir, profile: 'safe' }, config: { controlDir: path.join(dir, 'controller'), serverUrl: 'http://127.0.0.1:8765', codexExecutable: process.execPath, timeoutMs: 2000, profiles: { safe: { sandbox: 'workspace-write', approval: 'on-request' } } }, workflow: { lastRun: { runId: randomUUID() } }, submission: { sessionId: 'safe', submissionId: randomUUID(), reportRevision: 1, feedbackVersion: 3 } };
  const executor = new CodexExecutor({ dataDir: dir, stopGraceMs: 100, env: { ...process.env, AGENT_REVIEW_TOKEN: 'secret-never-in-prompt' }, spawnProcess: (executable, args, options) => {
    assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
    return spawn(executable, [fileURLToPath(new URL('./fixtures/codex-stub.mjs', import.meta.url)), record, mode, ...args], options);
  } });
  return { dir, job, executor, record };
}
test('CLI transport targets exact saved UUID, uses stdin and environment credentials, and retains sandbox/approval', async t => {
  const { job, executor, record } = await setup(t); const result = await executor.execute(job, { signal: new AbortController().signal });
  assert.equal(result.code, 'OK'); const data = JSON.parse(await readFile(record));
  assert.deepEqual(data.args, buildCommand(job).args); assert.equal(data.args.at(-1), '-');
  assert.ok(data.args.includes(job.registration.threadId)); assert.ok(!data.args.includes('--last'));
  assert.equal(data.tokenInEnvironment, true); assert.equal(JSON.stringify(data).includes('secret-never-in-prompt'), false);
  assert.equal(data.context.expectedNextRevision, 2); assert.equal(data.context.feedbackVersion, 3);
  assert.equal(data.context.runId, job.workflow.lastRun.runId);
  const metadata = JSON.parse(await readFile(path.join(job.config.controlDir, 'runs', `${data.context.runId}.json`)));
  assert.ok(metadata.pid > 0); assert.equal(metadata.exitCode, 0); assert.equal(metadata.code, 'OK'); assert.equal(JSON.stringify(metadata).includes('secret-never-in-prompt'), false);
});
test('CLI native launch failure and nonzero exit are reported without stderr leakage', async t => {
  const { job, executor } = await setup(t, 'fail'); assert.equal((await executor.execute(job, {})).code, 'EXECUTOR_FAILED');
  job.config.codexExecutable = path.join(job.registration.workspace, 'missing.exe');
  assert.equal((await executor.execute(job, {})).code, 'START_FAILED');
});
test('CLI interruption is conservatively uncertain; it never claims portable process-tree termination', async t => {
  const { job, executor, record } = await setup(t, 'hang'); const signal = new AbortController();
  const running = executor.execute(job, { signal: signal.signal });
  while (true) { try { await readFile(record); break; } catch { await new Promise(r => setTimeout(r, 10)); } }
  signal.abort(); assert.equal((await running).code, 'EXECUTION_UNCERTAIN');
});
