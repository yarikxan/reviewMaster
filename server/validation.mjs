import { readFile } from 'node:fs/promises';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { AppError, invalid } from './errors.mjs';

export const DOCUMENT_LIMIT = 5 * 1024 * 1024;
export const MUTATION_LIMIT = 64 * 1024;
export const SESSION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const REQUIREMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ajv = new Ajv2020({ strict: true, allErrors: true, coerceTypes: false, removeAdditional: false });
addFormats(ajv);
const load = async (name) => JSON.parse(await readFile(new URL(`../schemas/${name}.schema.json`, import.meta.url), 'utf8'));
const reportCheck = ajv.compile(await load('report'));
const feedbackCheck = ajv.compile(await load('feedback'));
const workflowCheck = ajv.compile(await load('workflow'));
const submissionCheck = ajv.compile(await load('submission'));
const counter = (minimum) => ({ type: 'integer', minimum, maximum: Number.MAX_SAFE_INTEGER });
const expected = { expectedFeedbackVersion: counter(0), expectedReportRevision: counter(1) };
const text = { type: 'string', maxLength: 4000, pattern: '\\S' };
const mutationChecks = Object.fromEntries(Object.entries({
  comment: { required: ['requirementId', 'text'], properties: { requirementId: { type: 'string', pattern: REQUIREMENT_ID.source }, text } },
  patch: { required: [], anyOf: [{ required: ['text'], properties: { text: true } }, { required: ['status'], properties: { status: true } }], properties: { text, status: { enum: ['open', 'resolved'] } } },
  review: { required: ['status'], properties: { status: { enum: ['pending', 'accepted', 'changes_requested'] } } }
}).map(([name, spec]) => [name, ajv.compile({
  type: 'object', additionalProperties: false,
  ...spec, required: [...Object.keys(expected), ...spec.required], properties: { ...expected, ...spec.properties }
})]));

export function assertSize(value, limit = DOCUMENT_LIMIT) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > limit) throw new AppError(413, 'DOCUMENT_TOO_LARGE', 'Document exceeds the size limit.');
  return json;
}

export function checkSchema(check, value) {
  if (!check(value)) throw invalid(check.errors.map(e => {
    const field = e.params.additionalProperty ?? e.params.missingProperty;
    return { path: e.instancePath + (field === undefined ? '' : `/${field.replaceAll('~', '~0').replaceAll('/', '~1')}`), message: e.message };
  }));
}
export function compileSchema(schema) { return ajv.compile(schema); }
export function validateWorkflow(value, id = value?.sessionId) {
  assertSize(value); checkSchema(workflowCheck, value);
  requireInvariant(value.sessionId === id, '/sessionId', 'Workflow session mismatch.');
  requireInvariant(dateMilliseconds(value.updatedAt) >= dateMilliseconds(value.createdAt), '/updatedAt', 'Update precedes creation.');
  requireInvariant(!['queued', 'reworking'].includes(value.state) || Boolean(value.submissionId && value.iterationId), '/state', 'Active work requires submission and iteration.');
  return value;
}
export const SUBMISSION_LIMIT = 11 * 1024 * 1024;
export function validateSubmission(value, id = value?.sessionId) {
  assertSize(value, SUBMISSION_LIMIT); checkSchema(submissionCheck, value);
  validateReport(value.report, id); validateFeedback(value.feedback, value.report);
  requireInvariant(value.sessionId === id && value.reportRevision === value.report.revision && value.feedbackVersion === value.feedback.version, '/', 'Snapshot coordinates mismatch.');
  return value;
}
// RFC 3339 permits leap seconds, which Date.parse alone cannot represent.
export function dateMilliseconds(value) {
  const leapSecond = /:60(?=(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$)/;
  return Date.parse(value.replace(leapSecond, ':59')) + (leapSecond.test(value) ? 1000 : 0);
}
function requireInvariant(condition, path, message) {
  if (!condition) throw invalid([{ path, message }]);
}
function unique(items, field, path) {
  const seen = new Set();
  items.forEach((item, i) => {
    requireInvariant(!seen.has(item[field]), `${path}/${i}/${field}`, 'Duplicate identifier.');
    seen.add(item[field]);
  });
}
export function validateSessionId(id) {
  requireInvariant(typeof id === 'string' && SESSION_ID.test(id), '/sessionId', 'Invalid session identifier.');
  return id;
}
export function validateRouteId(id, kind) {
  const valid = kind === 'comment' ? ajv.formats.uuid.test(id) : REQUIREMENT_ID.test(id);
  requireInvariant(valid, `/${kind}Id`, 'Invalid identifier.');
}
export function validateReport(report, sessionId = report?.sessionId) {
  assertSize(report);
  checkSchema(reportCheck, report);
  requireInvariant(report.sessionId === sessionId, '/sessionId', 'Session identifier does not match route/directory.');
  unique(report.requirements, 'id', '/requirements');
  report.requirements.forEach((r, i) => {
    for (const section of ['implementation', 'context']) {
      (r[section]?.references ?? []).forEach((ref, j) => {
        const p = `/requirements/${i}/${section}/references/${j}`;
        requireInvariant(!/[\\:\u0000-\u001f\u007f-\u009f]/u.test(ref.file) && ref.file.split('/').every(s => s && s !== '.' && s !== '..'), `${p}/file`, 'Expected a safe relative repository path.');
        if (ref.snippet !== undefined) {
          const normalized = ref.snippet.replaceAll('\r\n', '\n');
          const lines = normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
          requireInvariant(ref.endLine >= ref.startLine && lines.length === ref.endLine - ref.startLine + 1, p, 'Snippet line count does not match the inclusive range.');
        }
      });
    }
  });
  return report;
}
export function validateFeedback(feedback, report) {
  assertSize(feedback);
  checkSchema(feedbackCheck, feedback);
  if (report) requireInvariant(feedback.sessionId === report.sessionId, '/sessionId', 'Session identifier does not match report.');
  unique(feedback.reviews, 'requirementId', '/reviews');
  unique(feedback.comments.map(c => ({ ...c, id: c.id.toLowerCase() })), 'id', '/comments');
  for (const [key, field] of [['reviews', 'reviewedRevision'], ['comments', 'reportRevision']]) {
    feedback[key].forEach((entry, i) => {
      if (report) requireInvariant(entry[field] <= report.revision, `/${key}/${i}/${field}`, 'Revision is newer than the current report.');
      if (key === 'comments') requireInvariant(dateMilliseconds(entry.updatedAt) >= dateMilliseconds(entry.createdAt), `/${key}/${i}/updatedAt`, 'Update precedes creation.');
    });
  }
  return feedback;
}
export function validateMutation(kind, payload) {
  assertSize(payload, MUTATION_LIMIT);
  checkSchema(mutationChecks[kind], payload);
  return payload;
}
