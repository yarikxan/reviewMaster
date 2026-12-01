import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateReport, validateFeedback, validateMutation, validateSessionId, DOCUMENT_LIMIT, dateMilliseconds } from '../server/validation.mjs';

const report = JSON.parse(await readFile(new URL('../examples/report.json', import.meta.url)));
const feedback = JSON.parse(await readFile(new URL('../examples/feedback.json', import.meta.url)));
const copy = value => structuredClone(value);
const rejects = (fn, status = 400) => assert.throws(fn, e => e.status === status && (status !== 400 || Array.isArray(e.details)));

test('v1 examples validate without coercion or mutation', () => {
  const original = copy(report);
  validateReport(report); validateFeedback(feedback, report);
  assert.deepEqual(report, original);
  const legacy = copy(report); legacy.requirements.forEach(r => { delete r.context; }); validateReport(legacy);
  validateMutation('comment', { expectedFeedbackVersion: 0, expectedReportRevision: 1, requirementId: 'R-001', text: 'Замечание' });
  validateMutation('patch', { expectedFeedbackVersion: 0, expectedReportRevision: 1, status: 'resolved' });
  validateMutation('review', { expectedFeedbackVersion: 0, expectedReportRevision: 1, status: 'accepted' });
});

for (const [name, mutate] of Object.entries({
  'wrong type': r => { r.revision = '1'; },
  'unsupported version': r => { r.schemaVersion = 2; },
  'unknown root property': r => { r.feedback = feedback; },
  'unknown nested property': r => { r.requirements[0].source.extra = true; },
  'unknown enum': r => { r.requirements[0].implementation.status = 'done'; },
  'null optional': r => { r.description = null; },
  'null context': r => { r.requirements[0].context = null; },
  'missing context summary': r => { delete r.requirements[0].context.summary; },
  'blank context summary': r => { r.requirements[0].context.summary = ' \n'; },
  'missing context references': r => { delete r.requirements[0].context.references; },
  'context version side': r => { r.requirements[0].context.references[0].side = 'after'; },
  'context implementation status': r => { r.requirements[0].context.status = 'implemented'; },
  'too many context references': r => { r.requirements[0].context.references = Array(31).fill(r.requirements[0].context.references[0]); },
  'missing required': r => { delete r.title; },
  'blank title': r => { r.title = ' \n\t'; },
  'duplicate ID': r => { r.requirements.push(copy(r.requirements[0])); },
  'empty requirements': r => { r.requirements = []; },
  'too many requirements': r => { r.requirements = Array(201).fill(r.requirements[0]); },
  'too long text': r => { r.requirements[0].description = 'x'.repeat(20001); },
  'too many limitations': r => { r.knownLimitations = Array(51).fill('x'); },
  'invalid date': r => { r.publishedAt = '2026-02-30T00:00:00Z'; },
  'timezone absent': r => { r.publishedAt = '2026-11-29T00:00:00'; },
  'unsafe integer': r => { r.revision = Number.MAX_SAFE_INTEGER + 1; },
  'mismatched session': r => { r.sessionId = 'another'; }
})) test(`report rejects ${name}`, () => {
  const r = copy(report); mutate(r); rejects(() => validateReport(r, report.sessionId));
});

for (const file of ['/etc/passwd', 'C:/file', 'C:file', 'a\\b', '../x', 'a/../b', './a', 'a/./b', 'a//b', 'a/', '//server/x', 'https://host/x', 'a\0b', 'a\u0085b']) {
  test(`reject unsafe path ${JSON.stringify(file)}`, () => {
    for (const section of ['implementation', 'context']) {
      const r = copy(report); r.requirements[0][section].references[0].file = file;
      assert.throws(() => validateReport(r), e => e.status === 400 && e.details[0].path === `/requirements/0/${section}/references/0/file`);
    }
  });
}
for (const [name, mutate] of Object.entries({
  'partial range': ref => { delete ref.endLine; },
  'reverse range': ref => { ref.endLine = 1; },
  'line count': ref => { ref.snippet = 'one line'; },
  'empty snippet': ref => { ref.snippet = ''; },
  'zero line': ref => { ref.startLine = 0; },
  'unsafe line': ref => { ref.endLine = Number.MAX_SAFE_INTEGER + 1; }
})) test(`reference rejects ${name}`, () => {
  for (const section of ['implementation', 'context']) {
    const r = copy(report); mutate(r.requirements[0][section].references[0]); rejects(() => validateReport(r));
  }
});
test('CRLF, one trailing newline, blank code lines and file-only references', () => {
  for (const section of ['implementation', 'context']) {
    const r = copy(report); const ref = r.requirements[0][section].references[0];
    ref.snippet = ref.snippet.replaceAll('\n', '\r\n') + '\r\n'; validateReport(r);
    ref.startLine = 1; ref.endLine = 1; ref.snippet = '\n'; validateReport(r);
    delete ref.snippet; delete ref.startLine; delete ref.endLine; validateReport(r);
  }
});
test('context can explain prior decisions without code and cannot replace implementation evidence', () => {
  const r = copy(report); r.requirements[0].context.references = []; validateReport(r);
  delete r.requirements[0].implementation; rejects(() => validateReport(r));
});
for (const [name, mutate] of Object.entries({
  'duplicate comments': f => { f.comments.push(copy(f.comments[0])); },
  'duplicate reviews': f => { f.reviews.push(copy(f.reviews[0])); },
  'future comment revision': f => { f.comments[0].reportRevision = 2; },
  'future review revision': f => { f.reviews[0].reviewedRevision = 2; },
  'invalid UUID': f => { f.comments[0].id = 'abc'; },
  'invalid timestamp order': f => { f.comments[0].updatedAt = '2026-01-01T00:00:00Z'; },
  'negative version': f => { f.version = -1; },
  'unknown property': f => { f.reviews[0].stale = true; },
  'blank comment': f => { f.comments[0].text = '  '; },
  'long comment': f => { f.comments[0].text = 'x'.repeat(4001); },
  'session mismatch': f => { f.sessionId = 'other'; }
})) test(`feedback rejects ${name}`, () => {
  const f = copy(feedback); mutate(f); rejects(() => validateFeedback(f, report));
});
test('old feedback may reference removed requirements', () => {
  const r = copy(report); r.requirements.shift(); r.revision = 2; validateFeedback(feedback, r);
});
test('RFC 3339 timezone syntax and leap seconds have defined ordering', () => {
  for (const publishedAt of ['2026-11-29T00:00:00+03', '2026-11-29T00:00:00+0300']) rejects(() => validateReport({ ...report, publishedAt }));
  validateReport({ ...report, publishedAt: '2026-11-29T03:00:00+03:00' });
  const f = copy(feedback); f.comments[0].createdAt = '2016-12-31T23:59:60Z'; f.comments[0].updatedAt = '2017-01-01T00:00:00Z';
  validateFeedback(f, report);
  assert.equal(dateMilliseconds(f.comments[0].createdAt), dateMilliseconds(f.comments[0].updatedAt));
});
test('mutation metadata, unknown fields, empty patch and types are strict', () => {
  const base = { expectedFeedbackVersion: 0, expectedReportRevision: 1 };
  for (const payload of [base, { ...base, text: null }, { ...base, text: 'a', id: 'x' }, { ...base, text: 'a', expectedReportRevision: '1' }]) rejects(() => validateMutation('patch', payload));
  rejects(() => validateMutation('review', { ...base, status: 'accepted', reviewedRevision: 1 }));
});
test('UTF-8 byte limit and route identifiers', () => {
  const r = copy(report); r.description = 'я'.repeat(DOCUMENT_LIMIT); rejects(() => validateReport(r), 413);
  for (const id of ['..', 'A', 'a/b', 'a%2fb', '', 'x'.repeat(65)]) rejects(() => validateSessionId(id));
  for (const id of ['con', 'nul', 'a_b-1']) validateSessionId(id);
});
