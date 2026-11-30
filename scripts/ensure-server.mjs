import { spawn } from 'node:child_process';
import { get } from 'node:http';
import { open, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig, urlHost } from '../server/config.mjs';
import { acquireLock } from '../server/locks.mjs';

export async function probe(config, retries = 3) {
  const host = config.host === '0.0.0.0' ? '127.0.0.1' : config.host === '::' ? '::1' : config.host;
  try {
    const value = await new Promise((resolve, reject) => {
      const request = get(`http://${urlHost(host)}:${config.port}/api/health`, { agent: false, signal: AbortSignal.timeout(1000), headers: config.token ? { Authorization: `Bearer ${config.token}` } : {} }, response => {
        let body = '';
        response.on('data', data => { body += data; if (body.length > 4096) request.destroy(new Error('Health response too large.')); });
        response.on('error', reject);
        response.on('end', () => { try { if (response.statusCode !== 200) throw new Error(); resolve(JSON.parse(body)); } catch { reject(new Error('Incompatible health response or authentication mismatch.')); } });
      });
      request.setTimeout(1000, () => request.destroy(new Error('Health timeout.'))); request.on('error', reject);
    });
    if (value.service !== 'reviewmaster' || value.status !== 'ready' || value.apiVersion !== 1) throw new Error('Port belongs to an incompatible service.');
    return true;
  } catch (e) {
    if (e.code === 'ECONNREFUSED') return false;
    if (['ECONNRESET', 'EPIPE'].includes(e.code) && retries > 0) { await delay(100); return probe(config, retries - 1); }
    throw new Error('Health check failed: occupied port, unavailable address or configuration mismatch.', { cause: e });
  }
}
export async function ensureServer(env = process.env) {
  const config = readConfig(env);
  if (await probe(config)) return { started: false };
  await mkdir(config.dataDir, { recursive: true });
  const release = await acquireLock(path.join(config.dataDir, 'startup.lock'), { timeout: 15000 });
  try {
    if (await probe(config)) return { started: false };
    const log = await open(path.join(config.dataDir, 'server.log'), 'a', 0o600);
    let child;
    try {
      child = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...env, AGENT_REVIEW_DATA_DIR: config.dataDir }, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
      let launchError; child.once('error', e => { launchError = e; }); child.unref();
      for (let count = 0; count < 80; count++) {
        await delay(100);
        if (launchError || child.exitCode !== null) throw new Error('Server exited before readiness; inspect local server.log.');
        if (await probe(config)) return { started: true, pid: child.pid };
      }
      throw new Error('Server did not become ready; inspect local server.log and configuration.');
    } finally { await log.close(); }
  } finally { await release(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const result = await ensureServer(); console.log(result.started ? 'ReviewMaster started and ready.' : 'Compatible ReviewMaster is already ready.'); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
