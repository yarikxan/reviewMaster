import { createAgentService, AgentServiceError } from '../agent-service/index.mjs';
import { createAccess } from '../agent-service/access.mjs';
import { TOOLS, CONTRACT_VERSION } from './schemas.mjs';

export async function createToolHandlers({ env = process.env, fetchRequest } = {}) {
  env = { ...env };
  const access = await createAccess(env);
  const service = createAgentService({ env: { ...env, AGENT_REVIEW_APP_DIR: access.appDir }, fetchRequest, requireBaseline: true });
  const metadata = snapshot => ({ sessionId: snapshot.report.sessionId, revision: snapshot.report.revision, feedbackVersion: snapshot.feedback.version, workflowState: snapshot.workflow?.state ?? 'unknown', requirementCount: snapshot.report.requirements.length });
  const submissionMeta = s => ({ sessionId: s.sessionId, submissionId: s.submissionId, reportRevision: s.reportRevision, feedbackVersion: s.feedbackVersion, decision: s.decision, openCommentCount: s.feedback.comments.filter(c=>c.status==='open').length });
  async function invoke(name, args) {
    const definition = TOOLS.find(t=>t.name===name);
    if (!definition) throw new AgentServiceError('UNKNOWN_TOOL','Tool is not available.');
    const a = { ...args };
    if (a.sessionId) access.session(a.sessionId);
    if (a.workspace !== undefined || ['create_baseline','get_baseline','append_baseline','prepare_report','verify_report','publish_report'].includes(name)) a.repo = await access.workspace(a.workspace);
    for (const field of ['draftPath','changePath','reportPath']) if (a[field] !== undefined) a[field] = await access.artifact(a[field], name==='prepare_report' && field==='reportPath');
    if (a.draftPath) a.sessionId = await access.documentSession(a.draftPath);
    if (a.reportPath && name!=='prepare_report') a.sessionId = await access.documentSession(a.reportPath);
    if (env.REVIEWMASTER_RUN_ID && name==='create_baseline') throw new AgentServiceError('CONTEXT_REJECTED','Managed iterations must reuse the existing baseline.');
    if (env.REVIEWMASTER_RUN_ID && ['append_baseline','prepare_report','verify_report','publish_report'].includes(name)) {
      const current = await service.resumeContext({ sessionId:a.sessionId, submissionId:env.REVIEWMASTER_SUBMISSION_ID });
      if (current.alreadyPublished && name!=='publish_report') throw new AgentServiceError('CONTEXT_REJECTED','This managed iteration has already published.');
    }
    if (name==='health') return service.health();
    if (name==='ensure_server') return service.ensureServer({ appDir:access.appDir });
    if (name==='list_sessions') {
      let { sessions } = await service.listSessions();
      if (env.REVIEWMASTER_SESSION_ID) sessions=sessions.filter(s=>s.sessionId===env.REVIEWMASTER_SESSION_ID);
      const offset=a.offset??0,limit=a.limit??20,total=sessions.length;
      return {sessions:sessions.slice(offset,offset+limit),total,...(offset+limit<total?{nextOffset:offset+limit}:{})};
    }
    if (name==='get_session') {
      const snapshot=await service.getSession(a),view=a.view??'metadata';
      return {...metadata(snapshot),...(view==='metadata'?{}:{artifact:await access.saveSnapshot(view==='snapshot'?snapshot:view==='workflow'?{workflow:snapshot.workflow,gate:snapshot.gate}:snapshot[view])})};
    }
    if (name==='get_baseline') {
      const b=await service.getBaseline(a);
      return {sessionId:b.sessionId,baselineVersion:b.baselineVersion,captureMode:b.captureMode,requirementCount:b.effectiveRequirements.length,...(a.includeSnapshot?{artifact:await access.saveSnapshot(b)}:{})};
    }
    if (name==='get_submission') {
      const s=await service.getSubmission(a);
      return {...submissionMeta(s),...(a.includeSnapshot?{artifact:await access.saveSnapshot(s)}:{})};
    }
    if (name==='resume_context') {
      const c=await service.resumeContext(a);
      if(c.alreadyPublished)return c;
      return {alreadyPublished:false,sessionId:a.sessionId,workflowState:c.workflow.state,expectedNextRevision:c.expectedNextRevision,submissionId:c.submission.submissionId,feedbackVersion:c.submission.feedbackVersion,artifact:await access.saveSnapshot(c.submission)};
    }
    return service[definition.method](a);
  }
  return { invoke, service, access };
}
const messages = {
  ACCESS_DENIED:'Path or identity is outside trusted launch configuration.',
  CONTEXT_REJECTED:'Session or managed iteration is no longer authorized. Read the exact current context.',
  CONFLICT:'Input, Git state or baseline changed. Read and reconcile before retrying.',
  FEEDBACK_CONFLICT:'Analyzed feedback changed before publication. Read and reconcile before retrying.',
  PUBLICATION_UNCERTAIN:'Publication outcome is uncertain. Read the saved session and compare the retained report before retrying.',
  RECEIPT_WRITE_FAILED:'Local receipt could not be saved. Read server state before retrying; handoff is unconfirmed.',
  SERVER_UNAVAILABLE:'ReviewMaster is unavailable. Preserve the local artifact and check trusted server configuration.',
  INCOMPATIBLE_SERVER:'ReviewMaster lacks required atomic agent publication preconditions.',
  NOT_FOUND:'Requested baseline, session, submission or artifact was not found.',
  VALIDATION_FAILED:'Input, baseline, schema, evidence or filesystem validation failed.'
};
export function errorResult(error) {
  const raw=error?.code,code=typeof raw==='string'&&/^[A-Z0-9_]{1,80}$/.test(raw)?raw:'INTERNAL_ERROR';
  return {contractVersion:CONTRACT_VERSION,ok:false,error:{code,message:messages[code]??'Operation failed. Inspect trusted configuration and current session before retrying.',...(error?.details?.operationStatus?{operationStatus:error.details.operationStatus}:{}),...(error?.details?.serverConfirmed!==undefined?{serverConfirmed:!!error.details.serverConfirmed}:{})}};
}
