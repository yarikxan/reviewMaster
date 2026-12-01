// Codex hook adapter. No model calls, no publication, no environment escalation.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { decide, classifyTool } from './policy.mjs';

const exec = promisify(execFile);
const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;
const session = env.REVIEWMASTER_SESSION_ID;
const workspace = env.REVIEWMASTER_WORKSPACE;
const hookMode = env.REVIEWMASTER_HOOK_MODE || 'warn';
const required = env.REVIEWMASTER_REVIEW_REQUIRED === '1' || !!env.REVIEWMASTER_RUN_ID;
const warn = message => ({ systemMessage: 'ReviewMaster: ' + message });
const isId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
const emit = value => process.stdout.write(JSON.stringify(value) + '\n');

async function input() {
  let chunks = [], size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) throw Error('input too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function check(operation, server = false) {
  try {
    const { stdout } = await exec(process.execPath, [
      path.join(app, 'scripts', 'check-receipt.mjs'), operation, session, workspace,
      ...(server ? ['--server'] : [])
    ], { env, windowsHide: true, timeout: 20000, maxBuffer: 128 * 1024 });
    const data = JSON.parse(stdout);
    return data.valid === true && (!server || data.serverChecked === true) ? data : null;
  } catch { return null; }
}
async function managedPreflight() {
  if (!env.REVIEWMASTER_SUBMISSION_ID) return !env.REVIEWMASTER_RUN_ID;
  try {
    const { createAgentService } = await import('../../agent-service/index.mjs');
    const result = await createAgentService().resumeContext({ sessionId: session, submissionId: env.REVIEWMASTER_SUBMISSION_ID });
    return result.alreadyPublished === false;
  } catch { return false; }
}
async function previousBaseline() {
  // Managed resumes intentionally reuse the original baseline. The new run's
  // receipt scope differs, so validate actual persisted baseline and context,
  // rather than fabricating a baseline-create receipt in the new scope.
  if (!env.REVIEWMASTER_SUBMISSION_ID) return false;
  try {
    const { createAgentService } = await import('../../agent-service/index.mjs');
    const baseline = await createAgentService().getBaseline({ sessionId: session, repo: workspace });
    return baseline.sessionId === session && baseline.repositoryRoot === workspace;
  } catch { return false; }
}
async function retryMarker(event) {
  const root = path.join(env.AGENT_REVIEW_DATA_DIR || path.join(os.homedir(), '.agent-review'), 'hook-state');
  const { noLinks, inside } = await import('../implementation-review/scripts/fingerprint.mjs');
  if (inside(workspace, path.resolve(root))) throw Error('hook data inside repo');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await noLinks(root);
  const scope = createHash('sha256').update(JSON.stringify([workspace, session, event.session_id, event.turn_id, env.REVIEWMASTER_SUBMISSION_ID || null, env.REVIEWMASTER_RUN_ID || null])).digest('hex');
  // Exclusive file creation; max two retries even under concurrent Stop hooks.
  for (let i=0;i<2;i++) {
    try { await fs.writeFile(path.join(root, scope+'-'+i), randomUUID(), { flag: 'wx', mode: 0o600 }); return true; }
    catch (e) { if(e.code !== 'EEXIST') throw e; }
  }
  return false;
}
async function main(event) {
  if (hookMode === 'off' || !required || env.REVIEWMASTER_INTEGRATION_MODE === 'cli') return {};
  if (!['warn','enforce'].includes(hookMode)) return warn('Unknown hook mode; enforcement disabled.');
  if (!isId(session) || !workspace || !path.isAbsolute(workspace)) return warn('Missing trusted task/session/worktree; no enforcement.');
  try {
    const { canonicalRepo } = await import('../implementation-review/scripts/fingerprint.mjs');
    if (await canonicalRepo(event.cwd) !== workspace) return warn('Hook worktree differs from configured worktree; no enforcement.');
  } catch { return warn('Cannot establish canonical worktree; no enforcement.'); }
  // The actual MCP launch environment must already contain the same IDs.
  // Never copy event IDs into env just to make a receipt match.
  if (env.REVIEWMASTER_THREAD_ID && env.REVIEWMASTER_THREAD_ID !== event.session_id) return warn('Runtime thread mismatch; no enforcement.');
  const exactTurn = !!env.REVIEWMASTER_THREAD_ID && !!env.REVIEWMASTER_TURN_ID &&
    env.REVIEWMASTER_THREAD_ID === event.session_id && env.REVIEWMASTER_TURN_ID === event.turn_id;
  if (env.REVIEWMASTER_TURN_ID && !exactTurn) return warn('Runtime turn mismatch; no enforcement.');
  const identityScope = exactTurn ? 'turn' : 'session-worktree';
  const base = { event, required, mode: hookMode, identityScope };
  if (event.hook_event_name === 'UserPromptSubmit' || event.hook_event_name === 'SessionStart') {
    return warn('Use semantic MCP tools for the configured task '+session+'. Capture baseline before edits; do not use direct HTTP or CLI fallback. '+(exactTurn?'':'Turn identity unavailable; hooks are advisory.'));
  }
  if (event.hook_event_name === 'PreToolUse' && classifyTool(event) === 'edit') {
    const resume = await managedPreflight();
    const baseline = !!await check('baseline') || (resume && await previousBaseline());
    const d = decide({ ...base, baseline, resume });
    if (d.action === 'deny') return { hookSpecificOutput: { hookEventName:'PreToolUse', permissionDecision:'deny', permissionDecisionReason:d.reason } };
    if (d.action === 'warn') return warn(d.reason);
  }
  if (event.hook_event_name === 'Stop') {
    const publication = await check('publish', true);
    const valid = publication && (!exactTurn || publication.identityScope === 'turn');
    const d = decide({ ...base, publication:valid });
    if (d.action === 'retry' && await retryMarker(event)) return { decision:'block', reason:d.reason };
    if (d.action !== 'allow') return warn(d.reason);
  }
  return {};
}
try { emit(await main(await input())); }
catch { emit(warn('Hook check failed; enforcement disabled for this event. Inspect trusted configuration.')); }
