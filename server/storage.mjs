import { mkdir, lstat, readFile, readdir, open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AppError } from './errors.mjs';
import { acquireLock } from './locks.mjs';
import { Workflow, syncDirectory } from './workflow.mjs';
import { assertSize, DOCUMENT_LIMIT, dateMilliseconds, validateSessionId, validateReport, validateFeedback, validateMutation, validateRouteId } from './validation.mjs';

const storageError = () => new AppError(500, 'STORAGE_ERROR', 'Stored data is missing, invalid, or inaccessible. Check the server data directory; files were not reset.');
const notFound = (what) => new AppError(404, 'NOT_FOUND', `${what} not found.`);
async function stat(file) {
  try { return await lstat(file); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; }
}
export async function safeDirectory(dir, create = false) {
  if (create) {
    try { await mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const info = await stat(dir);
  if (info && (!info.isDirectory() || info.isSymbolicLink())) throw storageError();
  return Boolean(info);
}
export async function readDocument(file, limit = DOCUMENT_LIMIT) {
  const info = await stat(file);
  if (!info) return undefined;
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit) throw storageError();
  try {
    const bytes = await readFile(file);
    if (bytes.length > limit) throw storageError();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw storageError(); }
}

// A temporary file is always on the same filesystem. Never unlink the target.
export async function atomicWrite(file, value, { beforeRename, limit = DOCUMENT_LIMIT } = {}) {
  const json = assertSize(value, limit);
  const temp = path.join(path.dirname(file), `.write-${randomUUID()}.tmp`);
  let handle, created = false;
  try {
    const target = await stat(file);
    if (target && (!target.isFile() || target.isSymbolicLink())) throw storageError();
    handle = await open(temp, 'wx', 0o600);
    created = true;
    await handle.writeFile(json, 'utf8');
    await handle.sync();
    await handle.close(); handle = undefined;
    await beforeRename?.();
    await rename(temp, file);
    await syncDirectory(path.dirname(file));
  } finally {
    await handle?.close().catch(() => {});
    if (created) await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; });
  }
}

export class Storage {
  constructor(dataDir = path.join(homedir(), '.agent-review'), { writeJson = atomicWrite } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.sessionsDir = path.join(this.dataDir, 'sessions');
    this.writeJson = writeJson;
    this.queues = new Map();
    this.workflow = new Workflow(this);
  }
  async init() {
    await mkdir(this.dataDir, { recursive: true });
    await safeDirectory(this.dataDir);
    await safeDirectory(this.sessionsDir, true);
    await safeDirectory(path.join(this.dataDir, 'locks'), true);
    return this;
  }
  directory(id) { validateSessionId(id); return path.join(this.sessionsDir, `session-${id}`); }
  run(id, operation) {
    validateSessionId(id);
    const result = (this.queues.get(id) ?? Promise.resolve()).then(async () => {
      await safeDirectory(path.join(this.dataDir, 'locks'));
      const release = await acquireLock(path.join(this.dataDir, 'locks', `session-${id}.lock`));
      try { return await operation(); } finally { await release(); }
    });
    const tail = result.catch(() => {}).finally(() => { if (this.queues.get(id) === tail) this.queues.delete(id); });
    this.queues.set(id, tail);
    return result;
  }
  async drain() { while (this.queues.size) await Promise.all(this.queues.values()); }
  async prepare(id, create = false) {
    await safeDirectory(this.dataDir);
    if (!await safeDirectory(this.sessionsDir)) throw storageError();
    const dir = this.directory(id);
    return await safeDirectory(dir, create) ? dir : undefined;
  }
  validateStored(report, feedback, id) {
    try {
      validateReport(report, id);
      validateFeedback(feedback, report);
    } catch { throw storageError(); }
    return { report, feedback };
  }
  async readUnlocked(id) {
    const dir = await this.prepare(id);
    if (!dir) throw notFound('Session');
    await this.workflow.recover(id, dir);
    const report = await readDocument(path.join(dir, 'report.json'));
    if (report === undefined) throw notFound('Published session');
    const feedback = await readDocument(path.join(dir, 'feedback.json'));
    if (feedback === undefined) throw storageError();
    return this.validateStored(report, feedback, id);
  }
  read(id) { return this.run(id, () => this.readUnlocked(id)); }
  async readFeedback(id) { return (await this.read(id)).feedback; }
  async list() {
    await safeDirectory(this.dataDir);
    if (!await safeDirectory(this.sessionsDir)) throw storageError();
    const result = [];
    for (const entry of await readdir(this.sessionsDir, { withFileTypes: true })) {
      if (!entry.name.startsWith('session-')) continue;
      const id = entry.name.slice(8);
      try { validateSessionId(id); } catch { throw storageError(); }
      const item = await this.run(id, async () => {
        const dir = await this.prepare(id);
        if (!dir) return;
        await this.workflow.recover(id, dir);
        const report = await readDocument(path.join(dir, 'report.json'));
        if (report === undefined) {
          const orphan = await readDocument(path.join(dir, 'feedback.json'));
          if (orphan !== undefined) this.validateOrphan(orphan, id);
          return;
        }
        const feedback = await readDocument(path.join(dir, 'feedback.json'));
        const snapshot = this.validateStored(report, feedback, id);
        return { sessionId: id, title: report.title, revision: report.revision, publishedAt: report.publishedAt, feedbackVersion: snapshot.feedback.version, requirementCount: report.requirements.length };
      });
      if (item) result.push(item);
    }
    return result.sort((a, b) => dateMilliseconds(b.publishedAt) - dateMilliseconds(a.publishedAt) || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0));
  }
  validateOrphan(feedback, id) {
    try { validateFeedback(feedback, { sessionId: id, revision: 1 }); } catch { throw storageError(); }
    if (feedback.version !== 0 || feedback.reviews.length || feedback.comments.length) throw storageError();
  }
  publishReport(id, input, context = {}) {
    // Detach caller objects before entering the queue.
    validateSessionId(id); validateReport(input, id);
    const report = structuredClone(input);
    context = { ...context };
    if (context.expectedFeedbackVersion !== undefined) {
      const version = context.expectedFeedbackVersion;
      if (!/^(?:0|[1-9]\d*)$/.test(String(version)) || !Number.isSafeInteger(Number(version))) throw new AppError(400, 'INVALID_PRECONDITION', 'Expected feedback version must be a nonnegative safe integer.');
      context.expectedFeedbackVersion = Number(version);
    }
    return this.run(id, async () => {
      const dir = await this.prepare(id, true);
      await this.workflow.recover(id, dir);
      const reportFile = path.join(dir, 'report.json');
      const feedbackFile = path.join(dir, 'feedback.json');
      const current = await readDocument(reportFile);
      const feedback = await readDocument(feedbackFile);
      if (current !== undefined) {
        this.validateStored(current, feedback, id);
        if (report.revision === current.revision && isDeepStrictEqual(report, current)) return { created: false, sessionId: id, revision: report.revision };
        if (report.revision !== current.revision + 1) throw new AppError(409, 'REVISION_CONFLICT', 'Publish the next report revision, or repeat the identical current report.', { currentReportRevision: current.revision });
        // Same lock as feedback mutations. Identical replay above remains idempotent.
        if (context.expectedFeedbackVersion !== undefined) {
          const submission = context.submissionId ? await this.workflow.submissionUnlocked(id, context.submissionId) : undefined;
          const actualVersion = context.submissionId ? submission?.feedbackVersion : feedback.version;
          if (context.expectedFeedbackVersion !== actualVersion) throw new AppError(409, 'FEEDBACK_CONFLICT', 'Analyzed feedback changed. Read the correct snapshot before publishing.', { currentFeedbackVersion: feedback.version });
        }
      } else {
        if (feedback !== undefined) this.validateOrphan(feedback, id);
        if (report.revision !== 1) throw new AppError(409, 'REVISION_CONFLICT', 'The first report must have revision 1.');
        if (feedback === undefined) await this.writeJson(feedbackFile, { schemaVersion: 1, sessionId: id, version: 0, updatedAt: new Date().toISOString(), reviews: [], comments: [] });
      }
      if (current !== undefined) {
        const workflow = await this.workflow.publication(id, current, report, context);
        await this.workflow.commit(id, [{ name: 'report.json', value: report }, { name: 'workflow.json', value: workflow }]);
      } else {
        if (context.runId || context.submissionId) throw new AppError(409, 'RUN_CONFLICT', 'The first report cannot complete a managed run.');
        await this.writeJson(reportFile, report);
        await this.workflow.load(id, report);
      }
      return { created: current === undefined, sessionId: id, revision: report.revision };
    });
  }
  mutateFeedback(id, kind, input, targetId) {
    validateSessionId(id); validateMutation(kind, input);
    if (kind === 'patch') validateRouteId(targetId, 'comment');
    if (kind === 'review') validateRouteId(targetId, 'requirement');
    const payload = structuredClone(input);
    return this.run(id, async () => {
      const { report, feedback } = await this.readUnlocked(id);
      if (payload.expectedFeedbackVersion !== feedback.version || payload.expectedReportRevision !== report.revision) throw new AppError(409, 'VERSION_CONFLICT', 'Feedback or report was changed. Reload and review before retrying.', { currentFeedbackVersion: feedback.version, currentReportRevision: report.revision });
      const now = new Date().toISOString();
      const requirement = report.requirements.find(r => r.id === (kind === 'comment' ? payload.requirementId : targetId));
      let changed = true;
      if (kind === 'comment') {
        if (!requirement) throw notFound('Requirement');
        feedback.comments.push({ id: randomUUID(), requirementId: requirement.id, requirementTitle: requirement.title, reportRevision: report.revision, text: payload.text, status: 'open', createdAt: now, updatedAt: now });
      } else if (kind === 'patch') {
        const comment = feedback.comments.find(c => c.id.toLowerCase() === targetId.toLowerCase());
        if (!comment) throw notFound('Comment');
        changed = (payload.text !== undefined && payload.text !== comment.text) || (payload.status !== undefined && payload.status !== comment.status);
        if (payload.text !== undefined) comment.text = payload.text;
        if (payload.status !== undefined) comment.status = payload.status;
        if (changed) comment.updatedAt = new Date(Math.max(Date.now(), dateMilliseconds(comment.createdAt), dateMilliseconds(comment.updatedAt))).toISOString();
      } else {
        if (!requirement) throw notFound('Requirement');
        const index = feedback.reviews.findIndex(r => r.requirementId === targetId);
        const old = feedback.reviews[index];
        changed = !old || old.status !== payload.status || old.reviewedRevision !== report.revision || old.requirementTitle !== requirement.title;
        const review = { requirementId: targetId, requirementTitle: requirement.title, status: payload.status, reviewedRevision: report.revision, updatedAt: now };
        if (index < 0) feedback.reviews.push(review); else if (changed) feedback.reviews[index] = review;
      }
      if (changed) {
        feedback.version += 1;
        feedback.updatedAt = now;
        validateFeedback(feedback, report);
        await this.writeJson(path.join(this.directory(id), 'feedback.json'), feedback);
      }
      return feedback;
    });
  }
}
