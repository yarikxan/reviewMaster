import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, unlink, rm } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import path from 'node:path';
import { acquireLock } from '../server/locks.mjs';

test('live and incomplete locks are not stolen; dead locks recover and orphan reapers time out', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-lock-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'owner.lock');
  const release = await acquireLock(file);
  await assert.rejects(acquireLock(file, { timeout: 50 }), { code: 'LOCK_BUSY' }); await release();
  await writeFile(file, ''); await assert.rejects(acquireLock(file, { timeout: 50 }), { code: 'LOCK_BUSY' });
  await writeFile(file, JSON.stringify({ pid: 999999999, host: hostname(), nonce: 'dead-owner' }));
  await writeFile(`${file}.reaper`, ''); await assert.rejects(acquireLock(file, { timeout: 50 }), { code: 'LOCK_BUSY' });
  await unlink(`${file}.reaper`); const releaseRecovered = await acquireLock(file); await releaseRecovered();
});
