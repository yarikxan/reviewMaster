import { open, readFile, unlink, lstat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from './errors.mjs';

export function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// Never steal a live/foreign/partially written lock. PID reuse errs toward blocking.
export async function acquireLock(file, { timeout = 5000 } = {}) {
  const started = Date.now(), owner = { pid: process.pid, host: hostname(), nonce: randomUUID() };
  while (true) {
    try {
      const handle = await open(file, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify(owner)); await handle.sync(); } finally { await handle.close(); }
      return async () => {
        const current = JSON.parse(await readFile(file, 'utf8'));
        if (current.nonce !== owner.nonce) throw new Error('Lock ownership changed');
        await unlink(file);
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink()) throw new AppError(503, 'LOCK_UNSAFE', 'Unsafe storage lock; inspect local storage.');
        const old = JSON.parse(await readFile(file, 'utf8'));
        if (old.host === hostname() && !processAlive(old.pid)) {
          // Re-read ownership immediately before removal. Reapers serialize below.
          const reaper = `${file}.reaper`;
          let h, reaped = false;
          try {
            h = await open(reaper, 'wx', 0o600);
            const same = JSON.parse(await readFile(file, 'utf8'));
            if (same.nonce === old.nonce) { await unlink(file); reaped = true; }
          } catch (err) { if (!['EEXIST', 'ENOENT'].includes(err.code)) throw err; }
          finally { if (h) { await h.close(); await unlink(reaper); } }
          if (reaped) continue;
        }
      } catch (err) { if (err.code === 'ENOENT') continue; if (err instanceof AppError) throw err; }
      if (Date.now() - started >= timeout) throw new AppError(503, 'LOCK_BUSY', 'Storage or controller is busy. An uncertain lock requires local inspection.');
      await delay(30);
    }
  }
}
