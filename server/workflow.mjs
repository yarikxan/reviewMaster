import path from 'node:path';
import { unlink, open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AppError } from './errors.mjs';
import { compileSchema, checkSchema, validateWorkflow, validateSubmission, validateRouteId, validateReport, SUBMISSION_LIMIT } from './validation.mjs';
import { readDocument, safeDirectory } from './storage.mjs';

export const TRANSITIONS = Object.freeze({
  implementing: ['verifying', 'awaiting_review', 'blocked', 'failed', 'cancelled'],
  verifying: ['verifying', 'awaiting_review', 'blocked', 'failed', 'cancelled'],
  awaiting_review: ['completed', 'queued', 'awaiting_review'],
  queued: ['reworking', 'awaiting_review', 'blocked', 'cancelled'],
  reworking: ['verifying', 'blocked', 'failed', 'cancelled'],
  completed: ['awaiting_review'],
  blocked: ['queued', 'failed', 'awaiting_review', 'cancelled'],
  failed: ['queued', 'awaiting_review', 'cancelled'],
  cancelled: ['queued', 'awaiting_review']
});
const conflict = (code, message, details) => new AppError(409, code, message, details);
const counter = minimum => ({ type: 'integer', minimum, maximum: Number.MAX_SAFE_INTEGER });
const uuid = { type: 'string', format: 'uuid' };
const expected = { expectedReportRevision: counter(1), expectedFeedbackVersion: counter(0) };
const shape = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const submitCheck = compileSchema(shape({ ...expected, decision: { enum: ['approve', 'request_changes'] }, submissionId: uuid }));
const actionCheck = compileSchema(shape({ expectedWorkflowVersion: counter(1), action: { enum: ['disable', 'cancel', 'retry'] } }));
const statusCheck = compileSchema(shape({ runId: uuid, submissionId: uuid, phase: { const: 'verifying' } }));

export function transition(workflow, state, fields = {}) {
  if (!TRANSITIONS[workflow.state]?.includes(state)) throw conflict('STATE_CONFLICT', `Cannot transition from ${workflow.state} to ${state}.`);
  return changed(workflow, { ...fields, state });
}
function changed(workflow, fields) {
  const next = { ...workflow, ...fields, version: workflow.version + 1, updatedAt: new Date().toISOString() };
  validateWorkflow(next); return next;
}
export function reviewGate(report, feedback, workflow) {
  const approve = [], requestChanges = [];
  if (workflow.state !== 'awaiting_review') {
    approve.push('Дождитесь состояния «Ожидание ревью».'); requestChanges.push(...approve);
  }
  if (workflow.lastRun?.outcome === 'running') { approve.push('Предыдущий запуск ещё активен.'); requestChanges.push('Предыдущий запуск ещё активен.'); }
  if (workflow.lastRun?.code === 'EXECUTION_UNCERTAIN') { approve.push('Сначала выполните локальную сверку неопределённого запуска.'); requestChanges.push('Сначала выполните локальную сверку неопределённого запуска.'); }
  if (report.requirements.some(r => !feedback.reviews.some(v => v.requirementId === r.id && v.reviewedRevision === report.revision && v.status === 'accepted'))) approve.push('Примите каждое требование текущей ревизии.');
  if (feedback.comments.some(c => c.status === 'open')) approve.push('Разрешите все открытые замечания, включая замечания к удалённым требованиям.');
  const open = feedback.comments.filter(c => c.status === 'open');
  if (!open.length) requestChanges.push('Добавьте открытое замечание с описанием необходимых изменений.');
  if (feedback.reviews.some(v => v.status === 'changes_requested' && v.reviewedRevision === report.revision && report.requirements.some(r => r.id === v.requirementId) && !open.some(c => c.requirementId === v.requirementId))) requestChanges.push('Добавьте замечание к каждому требованию со статусом «Нужны доработки».');
  return { approve: { allowed: !approve.length, reasons: approve }, request_changes: { allowed: !requestChanges.length, reasons: requestChanges } };
}

export async function syncDirectory(dir) {
  // Windows does not support fsync on directories. Atomic replace remains intact.
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try { await handle.sync(); }
  catch (e) { if (!['EINVAL', 'ENOTSUP', 'EISDIR'].includes(e.code)) throw e; }
  finally { await handle.close(); }
}

export class Workflow {
  constructor(storage) { this.s = storage; }
  async load(id, report) {
    const file = path.join(this.s.directory(id), 'workflow.json');
    let workflow = await readDocument(file);
    if (workflow === undefined) {
      const now = new Date().toISOString();
      workflow = { schemaVersion: 1, sessionId: id, version: 1, state: 'awaiting_review', reportRevision: report.revision, iteration: 0, iterationId: null, submissionId: null, registration: { id: null, autoContinue: false, maxIterations: 10 }, lastRun: null, publication: null, cancelRequested: false, problem: null, createdAt: now, updatedAt: now };
      await this.save(id, workflow);
    }
    try { validateWorkflow(workflow, id); if (workflow.reportRevision !== report.revision) throw new Error(); }
    catch { throw new AppError(500, 'WORKFLOW_CORRUPT', 'Workflow is inconsistent; inspect local storage. Data was preserved.'); }
    return workflow;
  }
  async save(id, workflow) { validateWorkflow(workflow, id); await this.s.writeJson(path.join(this.s.directory(id), 'workflow.json'), workflow); }
  async recover(id, dir) {
    const journal = await readDocument(path.join(dir, 'transaction.json'), 16 * 1024 * 1024);
    if (journal === undefined) return;
    try {
      if (journal.schemaVersion !== 1 || journal.sessionId !== id || !Array.isArray(journal.writes) || journal.writes.length < 1 || journal.writes.length > 3) throw new Error();
      const names = new Set();
      for (const item of journal.writes) {
        if (names.has(item.name)) throw new Error(); names.add(item.name);
        if (item.name === 'workflow.json') validateWorkflow(item.value, id);
        else if (item.name === 'report.json') validateReport(item.value, id);
        else if (/^submissions\/[a-f0-9-]{36}\.json$/.test(item.name)) {
          validateSubmission(item.value, id);
          if (item.name !== `submissions/${item.value.submissionId}.json`) throw new Error();
        } else throw new Error();
      }
    } catch { throw new AppError(500, 'RECOVERY_REQUIRED', 'Invalid workflow transaction; manual recovery is required. Data was preserved.'); }
    await this.apply(id, dir, journal);
  }
  async apply(id, dir, journal) {
    for (const item of journal.writes) {
      if (item.name.startsWith('submissions/')) {
        await safeDirectory(path.join(dir, 'submissions'), true);
        const old = await readDocument(path.join(dir, item.name), SUBMISSION_LIMIT);
        if (old !== undefined) {
          if (!isDeepStrictEqual(old, item.value)) throw new AppError(500, 'RECOVERY_REQUIRED', 'Immutable submission conflicts with transaction.');
          continue;
        }
      }
      await this.s.writeJson(path.join(dir, item.name), item.value, { limit: 16 * 1024 * 1024 });
      await syncDirectory(path.dirname(path.join(dir, item.name)));
    }
    await unlink(path.join(dir, 'transaction.json')); await syncDirectory(dir);
  }
  async commit(id, writes) {
    const dir = this.s.directory(id);
    await this.s.writeJson(path.join(dir, 'transaction.json'), { schemaVersion: 1, sessionId: id, writes }, { limit: 16 * 1024 * 1024 });
    await syncDirectory(dir);
    await this.apply(id, dir, { writes });
  }
  async snapshotUnlocked(id) {
    const snapshot = await this.s.readUnlocked(id);
    const workflow = await this.load(id, snapshot.report);
    return { ...snapshot, workflow, gate: reviewGate(snapshot.report, snapshot.feedback, workflow) };
  }
  snapshot(id) { return this.s.run(id, () => this.snapshotUnlocked(id)); }
  async submissionUnlocked(id, submissionId) {
    validateRouteId(submissionId, 'comment');
    const dir = this.s.directory(id);
    if (!await safeDirectory(path.join(dir, 'submissions'))) return undefined;
    const value = await readDocument(path.join(dir, 'submissions', `${submissionId.toLowerCase()}.json`), SUBMISSION_LIMIT);
    if (value !== undefined) { try { validateSubmission(value, id); } catch { throw new AppError(500, 'SUBMISSION_CORRUPT', 'Stored submission is invalid.'); } }
    return value;
  }
  submission(id, submissionId) { return this.s.run(id, async () => {
    await this.s.readUnlocked(id);
    const value = await this.submissionUnlocked(id, submissionId);
    if (!value) throw new AppError(404, 'NOT_FOUND', 'Submission not found.');
    return value;
  }); }
  submit(id, input) {
    checkSchema(submitCheck, input); const payload = structuredClone(input); payload.submissionId = payload.submissionId.toLowerCase();
    return this.s.run(id, async () => {
      const { report, feedback, workflow, gate } = await this.snapshotUnlocked(id);
      const old = await this.submissionUnlocked(id, payload.submissionId);
      if (old) {
        if (old.decision !== payload.decision || old.reportRevision !== payload.expectedReportRevision || old.feedbackVersion !== payload.expectedFeedbackVersion) throw conflict('SUBMISSION_CONFLICT', 'Submission ID was already used with different content.');
        return { submission: old, workflow, replayed: true };
      }
      if (report.revision !== payload.expectedReportRevision || feedback.version !== payload.expectedFeedbackVersion) throw conflict('VERSION_CONFLICT', 'Review changed. Reload before submitting.', { currentReportRevision: report.revision, currentFeedbackVersion: feedback.version });
      if (!gate[payload.decision].allowed) throw conflict('REVIEW_NOT_READY', 'Review cannot be submitted.', { reasons: gate[payload.decision].reasons });
      const submission = { schemaVersion: 1, sessionId: id, submissionId: payload.submissionId, reportRevision: report.revision, feedbackVersion: feedback.version, decision: payload.decision, submittedAt: new Date().toISOString(), report, feedback };
      validateSubmission(submission, id);
      const next = transition(workflow, payload.decision === 'approve' ? 'completed' : 'queued', { submissionId: submission.submissionId, iteration: workflow.iteration + (payload.decision === 'request_changes' ? 1 : 0), iterationId: payload.decision === 'request_changes' ? randomUUID() : workflow.iterationId, publication: null, cancelRequested: false, problem: null });
      await this.commit(id, [{ name: `submissions/${submission.submissionId}.json`, value: submission }, { name: 'workflow.json', value: next }]);
      return { submission, workflow: next, replayed: false };
    });
  }
  async publication(id, current, report, context = {}) {
    const workflow = await this.load(id, current);
    const running = workflow.lastRun?.outcome === 'running';
    if (workflow.cancelRequested) throw conflict('RUN_CANCELLED', 'Publication is cancelled.');
    if (running) {
      if (!['reworking', 'verifying'].includes(workflow.state) || context.submissionId !== workflow.submissionId || context.runId !== workflow.lastRun.runId || workflow.publication) throw conflict('RUN_CONFLICT', 'Publication must identify the active submission/run and may happen only once.');
      const submission = await this.submissionUnlocked(id, workflow.submissionId);
      if (report.revision !== submission.reportRevision + 1) throw conflict('REVISION_CONFLICT', 'Managed run must publish exactly the next submitted revision.');
      return transition(workflow, 'verifying', { reportRevision: report.revision, publication: { submissionId: workflow.submissionId, runId: workflow.lastRun.runId, revision: report.revision } });
    }
    if (context.runId) throw conflict('RUN_CONFLICT', 'Run is no longer active.');
    if (context.submissionId && (workflow.state !== 'queued' || workflow.submissionId !== context.submissionId || workflow.registration.autoContinue)) throw conflict('SUBMISSION_CONFLICT', 'Manual publication requires the current inactive, nonautomatic queued submission.');
    if (workflow.state === 'queued' && context.submissionId !== workflow.submissionId) throw conflict('SUBMISSION_CONFLICT', 'Manual rework publication must identify the queued submission.');
    if (workflow.lastRun?.code === 'EXECUTION_UNCERTAIN') throw conflict('RECOVERY_REQUIRED', 'Reconcile the uncertain executor locally first.');
    return transition(workflow, 'awaiting_review', { reportRevision: report.revision, publication: null, problem: null, cancelRequested: false });
  }
  action(id, input) {
    checkSchema(actionCheck, input); const payload = structuredClone(input);
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id);
      if (payload.expectedWorkflowVersion !== workflow.version) throw conflict('WORKFLOW_CONFLICT', 'Workflow changed. Reload before retrying.');
      let next;
      if (payload.action === 'disable') {
        next = changed(workflow, { registration: { ...workflow.registration, autoContinue: false } });
        if (workflow.state === 'queued') next = transition(next, 'cancelled');
        else if (workflow.lastRun?.outcome === 'running') next = changed(next, { cancelRequested: true });
      } else if (payload.action === 'cancel') {
        if (workflow.lastRun?.code === 'EXECUTION_UNCERTAIN') throw conflict('RECOVERY_REQUIRED', 'Reconcile the uncertain executor locally first.');
        if (workflow.lastRun?.outcome === 'running') next = changed(workflow, { cancelRequested: true });
        else next = transition(workflow, 'cancelled');
      } else {
        if (!['failed', 'blocked', 'cancelled'].includes(workflow.state) || workflow.lastRun?.outcome === 'running' || workflow.lastRun?.code === 'EXECUTION_UNCERTAIN') throw conflict('RECOVERY_REQUIRED', 'Reconcile executor state locally before retry.');
        const submission = await this.submissionUnlocked(id, workflow.submissionId);
        if (!submission || submission.decision !== 'request_changes' || submission.reportRevision !== workflow.reportRevision) throw conflict('REVISION_CONFLICT', 'Retry is unavailable after a report has been published.');
        next = transition(workflow, 'queued', { iterationId: randomUUID(), cancelRequested: false, problem: null, publication: null });
      }
      await this.save(id, next); return next;
    });
  }
  register(id, registration) {
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id);
      if (workflow.lastRun?.outcome === 'running') throw conflict('RUN_CONFLICT', 'Cannot register during an active run.');
      const next = changed(workflow, { registration: { id: registration.id, autoContinue: registration.enabled, maxIterations: registration.maxIterations } });
      await this.save(id, next); return next;
    });
  }
  claim(id, registration, authorized = false) {
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id);
      if (workflow.state !== 'queued' || workflow.registration.id !== registration.id) return null;
      if (!authorized && (!workflow.registration.autoContinue || !registration.enabled)) return null;
      if (!authorized && workflow.iteration > workflow.registration.maxIterations) {
        const next = transition(workflow, 'blocked', { problem: { code: 'ITERATION_LIMIT', message: 'Достигнут лимит автоматических итераций. Требуется локальное решение пользователя.' } });
        await this.save(id, next); return null;
      }
      const submission = await this.submissionUnlocked(id, workflow.submissionId);
      if (!submission || submission.reportRevision !== workflow.reportRevision || submission.decision !== 'request_changes') throw conflict('SUBMISSION_CONFLICT', 'Queued submission is inconsistent.');
      const now = new Date().toISOString();
      const next = transition(workflow, 'reworking', { lastRun: { runId: randomUUID(), outcome: 'running', startedAt: now, finishedAt: null, code: null }, cancelRequested: false, problem: null, publication: null });
      await this.save(id, next); return { workflow: next, submission };
    });
  }
  status(id, input) {
    checkSchema(statusCheck, input); const payload = structuredClone(input);
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id);
      this.assertRun(workflow, payload.runId, payload.submissionId);
      if (workflow.cancelRequested || !['reworking', 'verifying'].includes(workflow.state) || workflow.publication) throw conflict('RUN_CONFLICT', 'Run is cancelled or already published.');
      if (workflow.state === 'verifying') return workflow;
      const next = transition(workflow, 'verifying'); await this.save(id, next); return next;
    });
  }
  assertRun(workflow, runId, submissionId = workflow.submissionId) {
    if (workflow.lastRun?.outcome !== 'running' || workflow.lastRun.runId !== runId || workflow.submissionId !== submissionId) throw conflict('RUN_CONFLICT', 'Run identity is no longer active.');
  }
  finish(id, runId, result) {
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id); this.assertRun(workflow, runId);
      const submission = await this.submissionUnlocked(id, workflow.submissionId);
      const valid = workflow.publication?.runId === runId && workflow.publication.submissionId === submission.submissionId && workflow.publication.revision === submission.reportRevision + 1 && workflow.reportRevision === submission.reportRevision + 1;
      const success = result.code === 'OK' && valid && !workflow.cancelRequested;
      const code = result.code === 'EXECUTION_UNCERTAIN' ? result.code : workflow.cancelRequested ? 'CANCELLED' : result.code === 'OK' && !valid ? 'REPORT_NOT_PUBLISHED' : result.code;
      const target = success ? 'awaiting_review' : code === 'CANCELLED' ? 'cancelled' : code === 'EXECUTION_UNCERTAIN' ? 'blocked' : 'failed';
      const next = transition(workflow, target, { lastRun: { ...workflow.lastRun, outcome: success ? 'succeeded' : target, finishedAt: new Date().toISOString(), code }, problem: success ? null : { code, message: diagnostics(code) }, cancelRequested: false });
      await this.save(id, next); return next;
    });
  }
  reconcile(id, { expectedWorkflowVersion, executorStopped }) {
    return this.s.run(id, async () => {
      const { workflow } = await this.snapshotUnlocked(id);
      if (workflow.version !== expectedWorkflowVersion || executorStopped !== true || !['blocked', 'failed', 'cancelled'].includes(workflow.state) || !workflow.lastRun) throw conflict('RECOVERY_REQUIRED', 'Confirm executor stopped and inspect the current workflow before reconciliation.');
      const submission = await this.submissionUnlocked(id, workflow.submissionId);
      const published = workflow.publication?.runId === workflow.lastRun.runId && workflow.publication.submissionId === workflow.submissionId && workflow.reportRevision === submission.reportRevision + 1;
      const next = transition(workflow, published ? 'awaiting_review' : 'failed', { lastRun: { ...workflow.lastRun, outcome: published ? 'succeeded' : 'failed', code: published ? 'OK' : 'INTERRUPTED', finishedAt: new Date().toISOString() }, problem: published ? null : { code: 'INTERRUPTED', message: diagnostics('INTERRUPTED') } });
      await this.save(id, next); return next;
    });
  }
}
function diagnostics(code) {
  if(code==='MCP_HANDOFF_UNCONFIRMED')return 'MCP handoff не подтверждён: проверьте receipt, рабочее дерево и сохранённый отчёт локально.';
  return ({ REPORT_NOT_PUBLISHED: 'Агент завершился без подтверждённой следующей ревизии отчёта.', EXECUTION_UNCERTAIN: 'Предыдущее выполнение прервано или его результат неизвестен. Проверьте процесс и рабочее дерево локально.', CANCELLED: 'Выполнение отменено. Изменения исходников сохранены.', START_FAILED: 'Не удалось запустить локальный исполнитель.', INTERRUPTED: 'Исполнитель остановлен; проверьте рабочее дерево перед повтором.', EXECUTOR_FAILED: 'Исполнитель завершился с ошибкой.', TIMEOUT: 'Лимит времени истёк; состояние исполнителя требует проверки.' })[code] ?? 'Ошибка локального исполнителя. Проверьте локальную конфигурацию.';
}
