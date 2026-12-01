import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.mjs';
import { DOCUMENT_LIMIT, MUTATION_LIMIT, validateSessionId, validateRouteId } from './validation.mjs';
import { localAddresses, urlHost } from './config.mjs';

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/diff.js', ['diff.js', 'text/javascript; charset=utf-8']],
  ['/diff-view.js', ['diff-view.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer'
};
function json(res, status, body, extra = {}) {
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(body));
}
async function readJson(req, limit) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] ?? '')) throw new AppError(415, 'CONTENT_TYPE', 'Use Content-Type: application/json.');
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') throw new AppError(415, 'CONTENT_ENCODING', 'Compressed request bodies are not supported.');
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw new AppError(413, 'BODY_TOO_LARGE', 'Request body exceeds the size limit.'); }
  const chunks = []; let length = 0;
  // Keep the stream alive long enough to send the 413 response.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) { req.resume(); throw new AppError(413, 'BODY_TOO_LARGE', 'Request body exceeds the size limit.'); }
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new AppError(400, 'INVALID_JSON', 'Expected valid UTF-8 JSON.'); }
}
function authorize(req, token) {
  if (!token) return;
  const given = Buffer.from(req.headers.authorization ?? '', 'utf8');
  const wanted = Buffer.from(`Bearer ${token}`, 'utf8');
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new AppError(401, 'UNAUTHORIZED', 'Enter a valid API token.');
}
function guardOrigin(req, host, port) {
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', host, ...localAddresses()]
    .filter(ip => ip !== '0.0.0.0' && ip !== '::')
    .map(ip => new URL(`http://${urlHost(ip)}:${port}`).host.toLowerCase()));
  let url;
  try { url = new URL(`http://${req.headers.host}`); } catch { throw new AppError(403, 'HOST_FORBIDDEN', 'Host is not a local server address.'); }
  if (!req.headers.host || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !allowedHosts.has(url.host.toLowerCase())) throw new AppError(403, 'HOST_FORBIDDEN', 'Host is not a local server address.');
  if (req.headers.origin !== undefined && req.headers.origin !== url.origin) throw new AppError(403, 'ORIGIN_FORBIDDEN', 'Only same-origin API requests are allowed.');
}
function route(pathname) {
  if (pathname === '/api/health') return { type: 'health', allow: 'GET' };
  if (pathname === '/api/sessions') return { type: 'list', allow: 'GET' };
  const match = /^\/api\/sessions\/([^/]+)(?:\/(feedback|report|comments|reviews|workflow|review-submit|submissions|workflow-actions|agent-status)(?:\/([^/]+))?)?$/.exec(pathname);
  if (!match) return undefined;
  let id, target;
  try { id = decodeURIComponent(match[1]); target = match[3] === undefined ? undefined : decodeURIComponent(match[3]); }
  catch { throw new AppError(400, 'INVALID_ID', 'Malformed URL identifier.'); }
  validateSessionId(id);
  const part = match[2];
  if (!part) return { type: 'snapshot', id, allow: 'GET' };
  if (['workflow', 'review-submit', 'workflow-actions', 'agent-status'].includes(part) && target === undefined) return { type: part, id, allow: part === 'workflow' ? 'GET' : 'POST' };
  if (part === 'submissions' && target !== undefined) { validateRouteId(target, 'comment'); return { type: 'submission', id, target, allow: 'GET' }; }
  if (part === 'feedback' && target === undefined) return { type: 'feedback', id, allow: 'GET' };
  if (part === 'report' && target === undefined) return { type: 'report', id, allow: 'PUT' };
  if (part === 'comments') {
    if (target !== undefined) validateRouteId(target, 'comment');
    return { type: target === undefined ? 'comment' : 'patch', id, target, allow: target === undefined ? 'POST' : 'PATCH' };
  }
  if (part === 'reviews' && target !== undefined) { validateRouteId(target, 'requirement'); return { type: 'review', id, target, allow: 'PUT' }; }
}

export function createReviewServer({ storage, host = '127.0.0.1', token, logger = console }) {
  const server = createServer(async (req, res) => {
    try {
      guardOrigin(req, host, server.address().port);
      const pathname = req.url.split('?')[0];
      if (pathname.startsWith('/api/')) {
        authorize(req, token);
        const r = route(pathname);
        if (!r) throw new AppError(404, 'NOT_FOUND', 'Route not found.');
        if (req.method !== r.allow) { json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not supported.' } }, { Allow: r.allow }); return; }
        if (r.type === 'health') json(res, 200, { service: 'reviewmaster', status: 'ready', apiVersion: 1 }, { 'X-ReviewMaster-Agent-Preconditions': '1' });
        else if (r.type === 'list') json(res, 200, { sessions: await storage.list() });
        else if (r.type === 'snapshot') json(res, 200, await storage.workflow.snapshot(r.id));
        else if (r.type === 'workflow') { const { workflow, gate } = await storage.workflow.snapshot(r.id); json(res, 200, { workflow, gate }); }
        else if (r.type === 'submission') json(res, 200, await storage.workflow.submission(r.id, r.target));
        else if (r.type === 'review-submit') { const result = await storage.workflow.submit(r.id, await readJson(req, MUTATION_LIMIT)); json(res, result.replayed ? 200 : 201, { submissionId: result.submission.submissionId, workflow: result.workflow, replayed: result.replayed }); }
        else if (r.type === 'workflow-actions') json(res, 200, { workflow: await storage.workflow.action(r.id, await readJson(req, MUTATION_LIMIT)) });
        else if (r.type === 'agent-status') json(res, 200, { workflow: await storage.workflow.status(r.id, await readJson(req, MUTATION_LIMIT)) });
        else if (r.type === 'feedback') json(res, 200, await storage.readFeedback(r.id));
        else if (r.type === 'report') {
          const result = await storage.publishReport(r.id, await readJson(req, DOCUMENT_LIMIT), { submissionId: req.headers['x-review-submission-id'], runId: req.headers['x-review-run-id'], expectedFeedbackVersion: req.headers['x-review-expected-feedback-version'] });
          json(res, result.created ? 201 : 200, { sessionId: result.sessionId, revision: result.revision });
        } else {
          const feedback = await storage.mutateFeedback(r.id, r.type, await readJson(req, MUTATION_LIMIT), r.target);
          json(res, r.type === 'comment' ? 201 : 200, feedback);
        }
      } else {
        const file = staticFiles.get(pathname);
        if (!file) throw new AppError(404, 'NOT_FOUND', 'Route not found.');
        if (req.method !== 'GET') { json(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not supported.' } }, { Allow: 'GET' }); return; }
        const body = await readFile(new URL(`../web/${file[0]}`, import.meta.url));
        res.writeHead(200, { ...headers, 'Content-Type': file[1] }); res.end(body);
      }
    } catch (error) {
      req.resume();
      if (req.aborted || res.destroyed) return;
      const known = error instanceof AppError;
      const status = known ? error.status : 500;
      // Never log request content, tokens, JSON parser excerpts or stack traces.
      if (status === 500) logger.error(`Request failed: ${known ? error.code : (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'INTERNAL_ERROR')}`);
      json(res, status, { error: { code: known ? error.code : 'INTERNAL_ERROR', message: known ? error.message : 'The operation could not be saved or read. Check server storage access.', ...(known && error.details ? { details: error.details } : {}) } });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

export async function closeReviewServer(server, storage) {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await storage.drain();
}
