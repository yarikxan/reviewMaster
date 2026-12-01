// Append-only operation journal, shared by CLI, MCP and deterministic hook readers.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { writeOnce, getBaseline } from './baseline.mjs';
import { canonicalRepo, fingerprint, inside, noLinks, sha256, documentDigest } from './fingerprint.mjs';

export async function receiptScope({ repo, sessionId, env = process.env }) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(sessionId)) throw Error('Invalid receipt session');
  const workspace = await canonicalRepo(repo);
  const identity = { workspace, sessionId, taskId: env.REVIEWMASTER_TASK_ID || null, threadId: env.REVIEWMASTER_THREAD_ID || null, turnId: env.REVIEWMASTER_TURN_ID || null, submissionId: env.REVIEWMASTER_SUBMISSION_ID || null, runId: env.REVIEWMASTER_RUN_ID || null };
  const root = path.resolve(env.AGENT_REVIEW_DATA_DIR || path.join(os.homedir(), '.agent-review'));
  if (inside(workspace, root)) throw Error('Receipt data directory must be outside reviewed repository');
  // Validate nearest existing ancestor before mkdir, including junctions.
  let ancestor = root;
  while (true) { try { await noLinks(ancestor); break; } catch (e) { if (e.code !== 'ENOENT') throw e; ancestor = path.dirname(ancestor); } }
  return { identity, root, directory: path.join(root, 'receipts', sha256(JSON.stringify(identity))) };
}
export async function readReceipts(scope) {
  let names;
  try { await noLinks(scope.directory); names = (await fs.readdir(scope.directory)).filter(n => /^receipt-\d{10}\.json$/.test(n)).sort(); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  if (names.length > 10000) throw Error('Receipt journal limit exceeded');
  const records = [];
  for (const name of names) {
    const file = path.join(scope.directory, name); await noLinks(file);
    const st = await fs.lstat(file); if (!st.isFile() || st.size > 65536) throw Error('Invalid receipt');
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    if (record.schemaVersion !== 1 || record.sequence !== records.length + 1 || JSON.stringify(record.identity) !== JSON.stringify(scope.identity)) throw Error('Invalid receipt identity/sequence');
    records.push(record);
  }
  return records;
}
export async function writeReceipt(scope, fields) {
  await fs.mkdir(scope.directory, { recursive: true, mode: 0o700 }); await noLinks(scope.directory);
  for (let attempt = 0; attempt < 100; attempt++) {
    const sequence = (await readReceipts(scope)).length + 1;
    const record = { schemaVersion: 1, sequence, identity: scope.identity, updatedAt: new Date().toISOString(), ...fields };
    const file = path.join(scope.directory, `receipt-${String(sequence).padStart(10, '0')}.json`);
    try { await writeOnce(file, record); return { path: file, record }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw Error('Receipt contention limit exceeded');
}
export function operationId() { return randomUUID(); }
export async function checkReceipt({ repo, sessionId, env = process.env, operation = 'publish', snapshot }) {
  const scope = await receiptScope({ repo, sessionId, env }), records = await readReceipts(scope);
  const relevant = records.filter(r => operation === 'baseline' ? ['baseline-create', 'baseline-append'].includes(r.operation) : r.operation === operation);
  const latest = operation === 'baseline' ? relevant.filter(r=>r.operationStatus==='succeeded').at(-1) : relevant.at(-1);
  if (!latest || latest.operationStatus !== 'succeeded') return { valid: false, reason: latest?.operationStatus || 'missing' };
  // Any pending later mutation/verification invalidates an older handoff.
  if (operation !== 'baseline' && records.some(r => r.sequence > latest.sequence)) return { valid: false, reason: 'superseded' };
  const starts=records.filter(r=>r.operationStatus==='pending');
  const start=starts.find(r=>r.operationId===latest.operationId);
  if(operation !== 'baseline' && starts.some(r=>r.sequence>=(start?.sequence??0)&&!records.some(end=>end.operationId===r.operationId&&end.operationStatus!=='pending')))return {valid:false,reason:'pending'};
  const baseline = await getBaseline(sessionId, repo, { dataDir: env.AGENT_REVIEW_DATA_DIR });
  if (baseline.baselineVersion !== latest.baselineVersion || documentDigest(baseline) !== latest.baselineDigest) return { valid: false, reason: 'baseline_changed' };
  if (operation === 'baseline') return { valid: true, identityScope:scope.identity.turnId?'turn':'session-worktree', receipt: latest };
  const current = await fingerprint(repo);
  if (current.fingerprint !== latest.verifiedFingerprint) return { valid: false, reason: 'git_changed' };
  if (operation === 'publish' && snapshot && (snapshot.report?.revision !== latest.publishedRevision || documentDigest(snapshot.report) !== latest.reportDigest || snapshot.workflow?.cancelRequested || latest.identity.runId && (snapshot.workflow?.publication?.runId !== latest.identity.runId || !['verifying', 'awaiting_review'].includes(snapshot.workflow.state)))) return { valid: false, reason: 'server_changed' };
  return { valid: true, identityScope:scope.identity.turnId?'turn':'session-worktree', serverChecked: !!snapshot, receipt: latest };
}
