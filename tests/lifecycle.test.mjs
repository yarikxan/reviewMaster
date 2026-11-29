import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir, networkInterfaces } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Storage, atomicWrite } from '../server/storage.mjs';
import { createReviewServer, closeReviewServer } from '../server/api.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const report = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
async function port() {
  const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
  const value = socket.address().port; await new Promise(resolve => socket.close(resolve)); return value;
}
async function processServer(t, dir, config = {}) {
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, windowsHide: true, env: { ...process.env, AGENT_REVIEW_TOKEN: '', AGENT_REVIEW_DATA_DIR: dir, AGENT_REVIEW_HOST: '127.0.0.1', AGENT_REVIEW_PORT: String(await port()), ...config } });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
  const exited = once(child, 'exit');
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; };
  t.after(stop);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Server startup timed out')); }, 8000);
    child.stdout.on('data', () => { if (stdout.includes('API token:')) { clearTimeout(timer); resolve(); } });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited before ready (${code}): ${stderr}`)); });
    child.once('error', reject);
  });
  return { child, stop, stdout: () => stdout, base: stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] };
}
test('AC-06: feedback survives an actual independent Node process restart', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-process-'));
  // Cleanup runs after child hooks (LIFO is not assumed).
  const first = await processServer(t, dir);
  const endpoint = `${first.base}/api/sessions/${report.sessionId}`;
  const headers = { 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${endpoint}/report`, { method: 'PUT', headers, body: JSON.stringify(report) })).status, 201);
  const response = await fetch(`${endpoint}/comments`, { method: 'POST', headers, body: JSON.stringify({ expectedFeedbackVersion: 0, expectedReportRevision: 1, requirementId: 'R-001', text: 'Survives restart' }) });
  const feedback = await response.json(); assert.equal(response.status, 201);
  await first.stop();
  const second = await processServer(t, dir);
  assert.deepEqual(await (await fetch(`${second.base}/api/sessions/${report.sessionId}/feedback`)).json(), feedback);
  await second.stop(); await rm(dir, { recursive: true, force: true });
});
test('LAN bind requires auth, logs usable URLs and never logs the token; self-connect is not a second-device test', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-lan-'));
  const token = 'test-secret-'.padEnd(40, 'x');
  const instance = await processServer(t, dir, { AGENT_REVIEW_HOST: '0.0.0.0', AGENT_REVIEW_TOKEN: token });
  assert.equal(instance.stdout().includes(token), false); assert.equal(instance.stdout().includes('http://0.0.0.0:'), false);
  assert.equal((await fetch(`${instance.base}/api/sessions`)).status, 401);
  const ip = Object.values(networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address;
  const url = ip ? instance.base.replace('127.0.0.1', ip) : instance.base;
  assert.equal((await fetch(`${url}/api/sessions`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })).status, 200);
  assert.equal((await fetch(url)).status, 200);
  if (ip) assert.ok(instance.stdout().includes(`http://${ip}:`));
  await instance.stop(); await rm(dir, { recursive: true, force: true });
});
test('EADDRINUSE exits clearly and leaves the existing process running', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-port-'));
  const instance = await processServer(t, dir);
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: root, windowsHide: true, env: { ...process.env, AGENT_REVIEW_HOST: '127.0.0.1', AGENT_REVIEW_PORT: new URL(instance.base).port, AGENT_REVIEW_TOKEN: '', AGENT_REVIEW_DATA_DIR: dir } });
  let stderr = ''; child.stderr.on('data', data => { stderr += data; });
  const [code] = await once(child, 'exit'); assert.equal(code, 1); assert.match(stderr, /Port is already in use/);
  assert.equal((await fetch(`${instance.base}/api/sessions`)).status, 200);
  await instance.stop(); await rm(dir, { recursive: true, force: true });
});
test('graceful close waits for an in-flight durable write', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'implementation-review-close-'));
  let block = false, release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { entered = resolve; });
  const storage = await new Storage(dir, { writeJson: (file, value) => atomicWrite(file, value, { beforeRename: async () => { if (block) { entered(); await gate; } } }) }).init();
  await storage.publishReport(report.sessionId, report);
  const server = createReviewServer({ storage }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { release(); if (server.listening) await closeReviewServer(server, storage); await rm(dir, { recursive: true, force: true }); });
  block = true;
  const writing = fetch(`http://127.0.0.1:${server.address().port}/api/sessions/${report.sessionId}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedFeedbackVersion: 0, expectedReportRevision: 1, requirementId: 'R-001', text: 'Wait for this write' }) });
  await waiting; let closed = false;
  const closing = closeReviewServer(server, storage).then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(closed, false);
  release(); assert.equal((await writing).status, 201); await closing;
  assert.equal((await storage.readFeedback(report.sessionId)).comments[0].text, 'Wait for this write');
});
