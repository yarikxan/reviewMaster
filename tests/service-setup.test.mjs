import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('launchd generator writes explicit arguments and escaped paths without installing services', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reviewmaster-launchd-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'private & config');
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../scripts/launchd-plist.mjs', import.meta.url)), output, path.join(dir, 'secret.env'), path.join(dir, 'bridge.json')], { windowsHide: true });
  for (const name of ['server', 'bridge']) {
    const plist = await readFile(path.join(output, `local.reviewmaster.${name}.plist`), 'utf8');
    assert.match(plist, /<key>ProgramArguments<\/key><array>/); assert.match(plist, /private &amp; config/);
    assert.match(plist, /--env-file=/); assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
    assert.equal(plist.includes('AGENT_REVIEW_TOKEN='), false); assert.equal(plist.includes('/bin/sh'), false);
  }
});
