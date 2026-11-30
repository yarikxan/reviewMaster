import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { ensureServer } from '../scripts/ensure-server.mjs';

async function freePort() { const s = createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const port = s.address().port; await new Promise(r => s.close(r)); return port; }
async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-ensure-')); const pids = new Set();
  t.after(async () => {
    for (const pid of pids) { try { process.kill(pid); } catch {} }
    for (let i = 0; i < 100; i++) { let alive = false; for (const pid of pids) { try { process.kill(pid, 0); alive = true; } catch {} } if (!alive) break; await new Promise(r => setTimeout(r, 20)); }
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...process.env, AGENT_REVIEW_DATA_DIR: dir, AGENT_REVIEW_HOST: '127.0.0.1', AGENT_REVIEW_PORT: String(await freePort()), AGENT_REVIEW_TOKEN: '' };
  return { dir, env, pids };
}
test('ensure starts detached server once, repeated and concurrent requests reuse it, and restart recovers a dead lock', async t => {
  const s = await setup(t); const values = await Promise.all([ensureServer(s.env), ensureServer(s.env), ensureServer(s.env)]);
  assert.equal(values.filter(v => v.started).length, 1); const pid = values.find(v => v.started).pid; s.pids.add(pid);
  assert.equal((await ensureServer(s.env)).started, false);
  const health = await fetch(`http://127.0.0.1:${s.env.AGENT_REVIEW_PORT}/api/health`); assert.equal((await health.json()).status, 'ready');
  process.kill(pid); while (true) { try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 10)); } catch { break; } }
  const next = await ensureServer(s.env); assert.equal(next.started, true); s.pids.add(next.pid);
});
test('ensure recognizes a manually started compatible server and rejects token mismatch without spawning', async t => {
  const s = await setup(t); s.env.AGENT_REVIEW_TOKEN = 'a'.repeat(32);
  const child = spawn(process.execPath, ['server/index.mjs'], { env: s.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); s.pids.add(child.pid);
  child.stderr.resume();
  await new Promise((resolve, reject) => { let log = ''; child.stdout.on('data', data => { log += data; if (log.includes('API token:')) resolve(); }); child.once('exit', () => reject(new Error('Manual server exited'))); });
  assert.equal((await ensureServer(s.env)).started, false);
  await assert.rejects(ensureServer({ ...s.env, AGENT_REVIEW_TOKEN: 'b'.repeat(32) }), /Health check failed/);
  assert.equal((await fetch(`http://127.0.0.1:${s.env.AGENT_REVIEW_PORT}/api/health`, { headers: { Authorization: `Bearer ${s.env.AGENT_REVIEW_TOKEN}` } })).status, 200);
});
test('ensure detects another application on the port and invalid configuration', async t => {
  const s = await setup(t), other = createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"service":"other"}'); });
  other.listen(Number(s.env.AGENT_REVIEW_PORT), '127.0.0.1'); await once(other, 'listening'); t.after(() => new Promise(r => other.close(r)));
  await assert.rejects(ensureServer(s.env), /Health check failed/);
  assert.equal((await fetch(`http://127.0.0.1:${s.env.AGENT_REVIEW_PORT}`)).status, 200);
  await assert.rejects(ensureServer({ ...s.env, AGENT_REVIEW_PORT: 'bad' }), /integer/);
});
