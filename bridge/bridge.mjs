import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { acquireLock } from '../server/locks.mjs';
import { safeDirectory } from '../server/storage.mjs';
import { checkReceipt } from '../agent-service/index.mjs';

// The lock is held for the controller lifetime, including external execution.
// A single serial worker protects all registered threads and worktrees.
export class ReviewBridge {
  constructor({ storage, config, executor }) { Object.assign(this, { storage, config, executor }); this.release = null; this.busy = false; this.active = null; }
  async open() {
    await mkdir(this.config.controlDir, { recursive: true }); await safeDirectory(this.config.controlDir);
    this.release = await acquireLock(path.join(this.config.controlDir, 'controller.lock'), { timeout: 100 });
    try { await this.recover(); } catch (e) { await this.close(); throw e; }
    return this;
  }
  async close() {
    if (this.busy) throw new Error('Stop and await the active execution before closing the controller.');
    if (this.release) { const release = this.release; this.release = null; await release(); }
  }
  async recover() {
    // Include sessions removed from configuration: removing a registration must
    // not hide an uncertain executor that may still own a worktree.
    for (const session of await this.storage.list()) {
      const { workflow } = await this.storage.workflow.snapshot(session.sessionId);
      if (workflow.lastRun?.outcome === 'running') await this.storage.workflow.finish(session.sessionId, workflow.lastRun.runId, { code: 'EXECUTION_UNCERTAIN' });
    }
  }
  async uncertain() {
    for (const session of await this.storage.list()) {
      const { workflow } = await this.storage.workflow.snapshot(session.sessionId);
      if (workflow.lastRun?.code === 'EXECUTION_UNCERTAIN') return true;
    }
    return false;
  }
  async register() {
    if (!this.release || this.busy) throw new Error('Controller must be locked and idle.');
    for (const reg of this.config.registrations) await this.storage.workflow.register(reg.sessionId, reg);
  }
  async tick(authorization) {
    if (!this.release || this.busy) throw new Error('Controller must be locked and idle.');
    if (await this.uncertain()) return { blocked: true };
    this.busy = true;
    try {
      for (const reg of this.config.registrations) {
        const { workflow: before } = await this.storage.workflow.snapshot(reg.sessionId);
        const authorized = authorization?.sessionId === reg.sessionId && authorization.submissionId === before.submissionId;
        const job = await this.storage.workflow.claim(reg.sessionId, reg, authorized);
        if (!job) continue;
        const abort = new AbortController(); this.active = abort;
        let checking = false;
        const monitor = setInterval(async () => {
          if (checking) return; checking = true;
          try { const { workflow } = await this.storage.workflow.snapshot(reg.sessionId); if (workflow.cancelRequested) abort.abort(); }
          catch { abort.abort(); } finally { checking = false; }
        }, 100);
        let result;
        try {
          result = await this.executor.execute({ ...job, registration: reg, config: this.config }, { signal: abort.signal });
          if (!['OK', 'START_FAILED', 'EXECUTOR_FAILED', 'CANCELLED', 'EXECUTION_UNCERTAIN'].includes(result?.code)) result = { code: 'EXECUTION_UNCERTAIN' };
        } catch { result = { code: 'EXECUTION_UNCERTAIN' }; }
        finally { clearInterval(monitor); this.active = null; }
        if (result.code === 'OK' && this.config.integrationMode === 'mcp') {
          try {
            const snapshot = await this.storage.workflow.snapshot(reg.sessionId);
            const receipt = await checkReceipt({ repo:reg.workspace, sessionId:reg.sessionId, snapshot, env:{AGENT_REVIEW_DATA_DIR:this.storage.dataDir,REVIEWMASTER_TASK_ID:reg.sessionId,REVIEWMASTER_THREAD_ID:reg.threadId,REVIEWMASTER_SUBMISSION_ID:job.submission.submissionId,REVIEWMASTER_RUN_ID:job.workflow.lastRun.runId} });
            if (!receipt.valid) result = {code:'MCP_HANDOFF_UNCONFIRMED'};
          } catch { result = {code:'MCP_HANDOFF_UNCONFIRMED'}; }
        }
        const workflow = await this.storage.workflow.finish(reg.sessionId, job.workflow.lastRun.runId, result);
        return { executed: true, workflow };
      }
      return { executed: false };
    } finally { this.busy = false; }
  }
  interrupt() { this.active?.abort(); }
}
