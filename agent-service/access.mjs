import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalRepo, inside, noLinks, sha256 } from '../agent/implementation-review/scripts/fingerprint.mjs';
import { AgentServiceError } from './index.mjs';
import { readPrivateFile, writePrivateFile } from '../agent/implementation-review/scripts/files.mjs';

const rejected = () => { throw new AgentServiceError('ACCESS_DENIED', 'Path or identity is outside trusted launch configuration.'); };
export async function createAccess(env) {
  let roots;
  try { roots = env.REVIEWMASTER_WORKSPACES ? JSON.parse(env.REVIEWMASTER_WORKSPACES) : [env.REVIEWMASTER_WORKSPACE]; }
  catch { rejected(); }
  if (!Array.isArray(roots) || !roots.length || roots.length > 100 || roots.some(r => typeof r !== 'string' || !path.isAbsolute(r))) rejected();
  const workspaces = await Promise.all(roots.map(async root => { await noLinks(root); const real = await fs.realpath(root); if (real !== await canonicalRepo(real)) rejected(); return real; }));
  if (env.REVIEWMASTER_RUN_ID && (!env.REVIEWMASTER_WORKSPACE || workspaces.length !== 1 || !env.REVIEWMASTER_SESSION_ID || !env.REVIEWMASTER_SUBMISSION_ID)) rejected();
  const artifacts = env.REVIEWMASTER_ARTIFACT_DIR;
  if (!artifacts || !path.isAbsolute(artifacts)) rejected();
  await noLinks(artifacts); const artifactRoot = await fs.realpath(artifacts);
  if (!(await fs.stat(artifactRoot)).isDirectory() || workspaces.some(w => inside(w, artifactRoot) || inside(artifactRoot, w))) rejected();
  const appDir = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
  // The trusted installation is derived from this entry point, never a tool argument.
  const workspace = async requested => {
    const root = requested ?? (workspaces.length === 1 ? workspaces[0] : undefined);
    if (!root || !path.isAbsolute(root)) rejected();
    await noLinks(root); const real = await fs.realpath(root);
    if (!workspaces.includes(real) || env.REVIEWMASTER_WORKSPACE && real !== await fs.realpath(env.REVIEWMASTER_WORKSPACE)) rejected();
    return real;
  };
  const artifact = async (file, output = false) => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !inside(artifactRoot, path.resolve(file)) || path.resolve(file) === artifactRoot) rejected();
    await noLinks(file, { missingLeaf: output });
    const parent = await fs.realpath(path.dirname(file)); if (!inside(artifactRoot, parent)) rejected();
    if (!output) { const st = await fs.lstat(file); if (!st.isFile() || st.size > 5 * 1024 * 1024) rejected(); }
    return path.join(parent, path.basename(file));
  };
  const session = id => { if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || env.REVIEWMASTER_SESSION_ID && id !== env.REVIEWMASTER_SESSION_ID) rejected(); return id; };
  const documentSession = async file => {
    const bytes = await readPrivateFile(await artifact(file),5 * 1024 * 1024); if (bytes.length > 5 * 1024 * 1024) rejected();
    let doc; try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new AgentServiceError('VALIDATION_FAILED', 'Expected bounded UTF-8 JSON.'); }
    session(doc.sessionId); return doc.sessionId;
  };
  const saveSnapshot = async value => {
    const bytes = JSON.stringify(value), digest = sha256(bytes);
    if (Buffer.byteLength(bytes) > 11 * 1024 * 1024) throw new AgentServiceError('RESULT_TOO_LARGE', 'Snapshot exceeds supported document size.');
    const file = path.join(artifactRoot, `snapshot-${digest}.json`);
    await artifact(file, true);
    try { await writePrivateFile(file, bytes); }
    catch (e) { if (e.code !== 'EEXIST') throw e; if (sha256(await fs.readFile(await artifactSnapshot(file))) !== digest) rejected(); }
    await noLinks(file);
    return { path: file, bytes: Buffer.byteLength(bytes), sha256: digest };
  };
  // Submission snapshots can exceed the 5 MiB report input limit.
  const artifactSnapshot = async file => { await noLinks(file); if (!inside(artifactRoot, await fs.realpath(file)) || (await fs.stat(file)).size > 11 * 1024 * 1024) rejected(); return file; };
  return { workspace, artifact, session, documentSession, saveSnapshot, appDir, workspaces };
}
