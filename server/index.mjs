import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { acquireLock } from './locks.mjs';
import { readConfig, startupUrls } from './config.mjs';
import { Storage } from './storage.mjs';
import { createReviewServer, closeReviewServer } from './api.mjs';

export async function start(env = process.env) {
  const config = readConfig(env);
  const storage = await new Storage(config.dataDir).init();
  const release = await acquireLock(path.join(storage.dataDir, 'server.lock'), { timeout: 500 });
  await storage.list().catch(async e => { await release(); throw e; });
  const server = createReviewServer({ storage, ...config });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  }).catch(async e => { await release(); throw e; });
  console.log('Implementation Review');
  for (const url of startupUrls(config.host, config.port)) console.log(`  ${url}`);
  console.log(`Data: ${config.dataDir}`);
  console.log(`API token: ${config.token ? 'required' : 'not configured (loopback only)'}`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping; waiting for active writes…');
    try { await closeReviewServer(server, storage); await release(); }
    catch { console.error('Shutdown failed. Inspect the data directory before restarting.'); process.exitCode = 1; }
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  return { server, storage, stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await start(); }
  catch (error) {
    console.error(['EADDRINUSE', 'LOCK_BUSY'].includes(error.code) ? 'Port is already in use or this data directory has an active server. Check your other instance or set AGENT_REVIEW_PORT; no process was terminated.' : error.code ? `Startup failed (${error.code}). Check the bind address and data directory permissions.` : error.message);
    process.exitCode = 1;
  }
}
