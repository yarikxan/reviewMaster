// Portable deterministic repository fingerprint v1. No source text is returned.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const MAX = 16 * 1024 * 1024;
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export function canonicalJson(value) {
  if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
  if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson(value[key])).join(',')+'}';
  return JSON.stringify(value);
}
export const documentDigest=value=>sha256(canonicalJson(value));
export function gitBytes(repo, args) {
  return execFileSync('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-C', repo, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX });
}
export async function canonicalRepo(repo) {
  return fs.realpath(gitBytes(repo, ['rev-parse', '--show-toplevel']).toString().trim());
}
export function inside(root, file) {
  const rel = path.relative(root, file);
  return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
export async function noLinks(file, { missingLeaf = false } = {}) {
  const absolute = path.resolve(file), parsed = path.parse(absolute);
  let current = parsed.root;
  const segments = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]);
    let st;
    try { st = await fs.lstat(current); }
    catch (e) { if (missingLeaf && i === segments.length - 1 && e.code === 'ENOENT') return absolute; throw e; }
    if (st.isSymbolicLink() || i < segments.length - 1 && !st.isDirectory()) throw Error('Symlink/junction or unsafe directory');
  }
  return absolute;
}
async function sample(repo) {
  const hash = createHash('sha256');
  const field = (name, value) => { const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value); hash.update(name + ':' + bytes.length + ':'); hash.update(bytes); };
  field('algorithm', 'reviewmaster-git-v1');
  for (const [name, args] of [
    ['head', ['rev-parse', '--verify', 'HEAD']],
    ['branch', ['symbolic-ref', '--quiet', 'HEAD']],
    ['index', ['ls-files', '--stage', '-z']],
    ['status', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']]
  ]) {
    try { const bytes=gitBytes(repo,args);if(name==='index'&&bytes.toString('utf8').split('\0').some(entry=>/^(?:120000|160000) /.test(entry)))throw Error('Unsupported symlink/submodule index entry');field(name,bytes); }
    catch (e) { if (name === 'head' || name === 'branch') field(name, 'absent'); else throw e; }
  }
  const names = new Set(new TextDecoder('utf-8', { fatal: true }).decode(gitBytes(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean));
  if (names.size > 100000) throw Error('Fingerprint file limit exceeded');
  for (const name of [...names].sort()) {
    const file = path.resolve(repo, name);
    if (!inside(repo, file) || name.split('/').includes('..')) throw Error('Unsafe Git path');
    field('path', name);
    try {
      await noLinks(file);
      const st = await fs.lstat(file);
      // Submodules need their own explicitly scoped worktree; never silently ignore them.
      if (!st.isFile() || st.size > MAX) throw Error('Unsupported or oversized fingerprint source');
      const handle = await fs.open(file, 'r');
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.size > MAX || before.ino !== st.ino || before.dev !== st.dev) throw Error('Unsafe fingerprint source');
        const bytes = await handle.readFile();
        const after = await handle.stat();
        if (bytes.length > MAX || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) throw Error('Repository changed while fingerprinting');
        field('mode', String(st.mode & 0o777)); field('content', bytes);
      } finally { await handle.close(); }
      await noLinks(file);
    } catch (e) { if (e.code === 'ENOENT') field('deleted', ''); else throw e; }
  }
  return hash.digest('hex');
}
export async function fingerprint(repoArg) {
  const repo = await canonicalRepo(repoArg);
  const first = await sample(repo), second = await sample(repo);
  if (first !== second) throw Error('Repository changed while fingerprinting');
  return { algorithm: 'reviewmaster-git-v1', workspace: repo, fingerprint: first };
}
export async function assertFingerprint(repo, expected) {
  const actual = await fingerprint(repo);
  if (actual.fingerprint !== expected) throw Error('Repository changed since verification');
  return actual;
}
