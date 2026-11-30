import { readFile } from 'node:fs/promises';
import { validateSessionId, validateRouteId, validateReport } from '../server/validation.mjs';

// Credentials come from the environment, never command arguments or URLs.
try {
  const [command, first, second] = process.argv.slice(2);
  const origin = new URL(process.env.REVIEWMASTER_URL ?? 'http://127.0.0.1:8765');
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') throw new Error();
  const headers = process.env.AGENT_REVIEW_TOKEN ? { Authorization: `Bearer ${process.env.AGENT_REVIEW_TOKEN}` } : {};
  let endpoint, method = 'GET', body;
  if (command === 'health') endpoint = '/api/health';
  else if (command === 'publish') {
    body = JSON.parse(await readFile(first, 'utf8')); validateReport(body);
    if (process.env.REVIEWMASTER_SESSION_ID && body.sessionId !== process.env.REVIEWMASTER_SESSION_ID) throw new Error();
    endpoint = `/api/sessions/${body.sessionId}/report`; method = 'PUT';
    if (process.env.REVIEWMASTER_SUBMISSION_ID) headers['X-Review-Submission-Id'] = process.env.REVIEWMASTER_SUBMISSION_ID;
    if (process.env.REVIEWMASTER_RUN_ID) headers['X-Review-Run-Id'] = process.env.REVIEWMASTER_RUN_ID;
  } else {
    validateSessionId(first);
    if (['feedback', 'workflow'].includes(command)) endpoint = `/api/sessions/${first}/${command}`;
    else if (command === 'submission') { validateRouteId(second, 'comment'); endpoint = `/api/sessions/${first}/submissions/${second}`; }
    else if (command === 'verifying') { endpoint = `/api/sessions/${first}/agent-status`; method = 'POST'; body = { phase: 'verifying', runId: process.env.REVIEWMASTER_RUN_ID, submissionId: process.env.REVIEWMASTER_SUBMISSION_ID }; }
    else throw new Error();
  }
  const response = await fetch(origin.origin + endpoint, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const result = await response.json();
  if (!response.ok) { console.error(JSON.stringify({ status: response.status, error: result.error })); process.exitCode = 1; }
  else console.log(JSON.stringify(result, null, 2));
} catch { console.error('Request unconfirmed or invalid input. Check configuration and read current workflow before retrying. No credentials or source contents were logged.'); process.exitCode = 1; }
