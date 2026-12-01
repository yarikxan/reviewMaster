import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { isDeepStrictEqual, promisify } from 'node:util';
import { isIP } from 'node:net';
import { createBaseline, getBaseline, appendBaseline, checkReportBaseline } from './baseline.mjs';


import { fingerprint, assertFingerprint, documentDigest } from './fingerprint.mjs';
import { receiptScope, writeReceipt as persistReceipt, operationId } from './receipts.mjs';
import { readPrivateFile, writePrivateFile } from './files.mjs';
export class AgentServiceError extends Error {
  constructor(code,message,details={}) { super(message);this.name='AgentServiceError';this.code=code;this.details=details; }
}
export function classifyError(e) {
  if(e instanceof AgentServiceError)return e;
  const m=String(e.message||'Operation failed');
  const isHttp=Number.isInteger(e.status)&&e.status>=100&&e.status<=599;
  const code=isHttp?e.code||'HTTP_ERROR':e.code==='EEXIST'?'CONFLICT':e.code==='ENOENT'?'NOT_FOUND':/conflict|changed|differs/i.test(m)?'CONFLICT':/context|authorized|active|cancel|submission|run/i.test(m)?'CONTEXT_REJECTED':/fetch|network|ECONNREFUSED/i.test(m)?'SERVER_UNAVAILABLE':'VALIDATION_FAILED';
  const error=new AgentServiceError(code,m);if(isHttp)error.status=e.status;return error;
}
export function createAgentService({env:environment=process.env,fetchRequest=globalThis.fetch,warn=()=>{},requireBaseline=false,writeReceipt=persistReceipt}={}) {
  const env={...environment},baselineOptions={dataDir:env.AGENT_REVIEW_DATA_DIR,warn,requireBaseline};
const MAX = 5 * 1024 * 1024;
const MAX_SOURCE = 16 * 1024 * 1024;
const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const requirementPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const hashPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const safeInt = (n, min=1) => Number.isSafeInteger(n) && n >= min;
const die = message => { throw new Error(message); };
const own = (o,k) => Object.hasOwn(o,k);
const obj = o => !!o && typeof o === 'object' && !Array.isArray(o);
const len = s => [...s].length;
function sessionId(s) { if (typeof s !== 'string' || !idPattern.test(s)) die('Invalid sessionId'); return s; }
function safePath(s) {
  if (typeof s !== 'string' || len(s) > 1024 || /[\\:\x00-\x1f\x7f-\x9f]/u.test(s) || s.split('/').some(p=>!p || p==='.' || p==='..')) die('Unsafe repository-relative file label');
  return s;
}
function text(b) { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b); }
async function readJson(file) {
  if ((await fs.stat(file)).size > MAX) die('JSON input exceeds 5 MiB');
  const data = await readPrivateFile(file,MAX);
  if (data.length > MAX) die('JSON input exceeds 5 MiB');
  try { return JSON.parse(text(data)); } catch { die('Invalid UTF-8 JSON input'); }
}
function bodyOf(report) {
  const body = JSON.stringify(report);
  if (Buffer.byteLength(body,'utf8') > MAX) die('Report exceeds 5 MiB UTF-8');
  return body;
}
function git(repo, args) {
  return execFileSync('git', [...(args[0]==='check-ignore'?[]:['--literal-pathspecs']),'-c','core.fsmonitor=false','-C',repo,...args], { maxBuffer: MAX_SOURCE, stdio:['ignore','pipe','pipe'], windowsHide: true });
}
async function afterFile(repo, file, read) {
  let p = repo;
  for (const [i,segment] of file.split('/').entries()) {
    p = path.join(p,segment);
    const st = await fs.lstat(p);
    if (st.isSymbolicLink()) die(`Symlink/junction in reference: ${file}`);
    if (i===file.split('/').length-1) {
      if (!st.isFile()) die(`Not a regular source file: ${file}`);
      if (read && st.size > MAX_SOURCE) die(`Source too large for snippet: ${file}`);
    } else if (!st.isDirectory()) die(`Invalid source directory: ${file}`);
  }
  const resolved = await fs.realpath(p);
  const rel = path.relative(repo,resolved);
  if (rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) die('Reference escapes repository');
  if (!read) return;
  const b = await readPrivateFile(resolved,MAX_SOURCE);
  if (b.length > MAX_SOURCE) die(`Source too large for snippet: ${file}`);
  return b;
}
function beforeFile(repo, base, file, read) {
  if (typeof base !== 'string' || !hashPattern.test(base)) die('before reference requires a resolved full git.baseCommit');
  const actual = git(repo,['rev-parse','--verify',`${base}^{commit}`]).toString().trim();
  if (actual !== base) die('git.baseCommit must identify a commit');
  const entry = text(git(repo,['ls-tree','-z',base,'--',file]));
  const tab = entry.indexOf('\t');
  if (tab<0 || !/^100(?:644|755) blob [0-9a-f]+$/.test(entry.slice(0,tab)) || entry.slice(tab+1)!==`${file}\0`) die(`No regular file at base commit: ${file}`);
  return read ? git(repo,['show',`${base}:${file}`]) : undefined;
}
function extract(buffer, start, end, file) {
  if (!safeInt(start) || !safeInt(end) || end < start) die(`Invalid inclusive range: ${file}`);
  const source = text(buffer).replace(/\r\n/g,'\n');
  if (source.includes('\0')) die(`Binary source: ${file}`);
  const lines=source.split('\n');
  if (lines.at(-1)==='') lines.pop();
  if (end > lines.length) die(`Range outside source: ${file}`);
  // When the last selected line is blank, append a terminator to preserve its line count.
  let snippet=lines.slice(start-1,end).join('\n');
  if (lines[end-1]==='') snippet+='\n';
  if (!snippet.length || len(snippet)>30000) die(`Empty or oversized snippet: ${file}`);
  return snippet;
}
async function verifyOrFill(report, repoArg, fill) {
  if (!obj(report) || report.schemaVersion!==1 || !safeInt(report.revision) || !Array.isArray(report.requirements) || report.requirements.length<1 || report.requirements.length>200) die('Invalid Report v1 root/requirements/revision');
  sessionId(report.sessionId);
  const repo = await fs.realpath(repoArg);
  let evidenceBytes=Buffer.byteLength(bodyOf(report));
  const ids=new Set();
  for (const r of report.requirements) {
    if (!obj(r) || typeof r.id!=='string' || !requirementPattern.test(r.id) || ids.has(r.id)) die('Invalid or duplicate requirement ID');
    ids.add(r.id);
    if (!obj(r.implementation) || !Array.isArray(r.implementation.references) || r.implementation.references.length>30) die(`Invalid implementation/references for ${r.id}`);
    if (own(r,'context')) {
      const c=r.context;
      if (!obj(c) || typeof c.summary!=='string' || !/\S/u.test(c.summary) || len(c.summary)>20000 ||
          !Array.isArray(c.references) || c.references.length>30) die(`Invalid context/summary/references for ${r.id}`);
      for (const ref of c.references) {
        if (!obj(ref)) die('Invalid context reference');
        if (own(ref,'side')) die('Context reference must not have side');
      }
    }
    for (const ref of [...r.implementation.references, ...(r.context?.references??[]).map(ref=>({...ref,side:'after',contextRef:ref}))]) {
      if (!obj(ref) || !['before','after'].includes(ref.side)) die('Invalid reference side');
      const file=safePath(ref.file);
      if(ref.side==='after') {
        let ignored=false;
        try {git(repo,['check-ignore','-q','--',file]);ignored=true;}catch(e){if(e.status!==1)throw e;}
        if(ignored)die('Ignored evidence source is outside fingerprint scope');
      }
      const range=own(ref,'startLine') || own(ref,'endLine') || own(ref,'snippet');
      if (range && (!own(ref,'startLine') || !own(ref,'endLine') || (!fill && !own(ref,'snippet')))) die(`Incomplete snippet/range: ${file}`);
      const b=ref.side==='after' ? await afterFile(repo,file,range) : beforeFile(repo,report.git?.baseCommit,file,range);
      if (!range) continue;
      const exact=extract(b,ref.startLine,ref.endLine,file);
      if (fill) {
        const target=ref.contextRef??ref;
        evidenceBytes+=Buffer.byteLength(JSON.stringify(exact))-(own(target,'snippet')?Buffer.byteLength(JSON.stringify(target.snippet)):-11);
        if(evidenceBytes>MAX)die('Report exceeds 5 MiB UTF-8');
        (ref.contextRef??ref).snippet=exact;
      }
      else if (ref.snippet!==exact) die(`Source changed or snippet differs: ${file}:${ref.startLine}-${ref.endLine}`);
    }
  }
  if (fill) report.publishedAt=new Date().toISOString();
  if (typeof report.publishedAt!=='string' || !Number.isFinite(Date.parse(report.publishedAt)) || !/(?:Z|[+-]\d\d:\d\d)$/i.test(report.publishedAt)) die('Invalid publishedAt with timezone');
  bodyOf(report);
}
async function validateSchema(report, appDir) {
  if (!appDir) {
    warn('Warning: actual app schema not configured; only core/evidence checks performed. Server validation required.\n');
    return;
  }
  const root=await fs.realpath(appDir);
  const schema=await readJson(path.join(root,'schemas','report.schema.json'));
  const require=createRequire(path.join(root,'package.json'));
  const Ajv2020=require('ajv/dist/2020').default;
  const addFormats=require('ajv-formats').default;
  const ajv=new Ajv2020({strict:true,allErrors:true,coerceTypes:false,useDefaults:false,removeAdditional:false});
  addFormats(ajv);
  const validate=ajv.compile(schema);
  if (!validate(report)) {
    // Print paths and keywords, never the input values.
    die('Report schema validation failed: '+validate.errors.slice(0,12).map(e=>`${e.instancePath||'/'} (${e.keyword})`).join('; '));
  }
}
function apiOrigin() {
  const raw=env.REVIEWMASTER_URL || env.AGENT_REVIEW_URL || `http://127.0.0.1:${env.AGENT_REVIEW_PORT || '8765'}`;
  const u=new URL(raw);
  if (u.protocol!=='http:' || u.username || u.password || u.pathname!=='/' || u.search || u.hash) die('Use a trusted local HTTP origin, without credentials/path/query');
  if (u.hostname==='localhost') u.hostname='127.0.0.1';
  const h=u.hostname;
  const loop=h==='127.0.0.1'||h==='[::1]';
  const [a,b]=h.split('.').map(Number);
  const private4=isIP(h)===4 && (a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168));
  if (!loop&&!private4) die('Refusing non-local/non-private HTTP origin');
  const token=env.AGENT_REVIEW_TOKEN;
  if (!loop && !token) die('Configured bearer token required for LAN origin');
  if (token && !/^[\x21-\x7e]{32,}$/.test(token)) die('Configured token must have at least 32 printable ASCII characters without spaces');
  return {origin:u.origin,token};
}
class HttpError extends Error { constructor(status,code){super(`HTTP ${status}${code?` (${code})`:''}`);this.status=status;this.code=code;} }
async function api(config, method, route, body, extraHeaders={}) {
  const headers={Accept:'application/json',...extraHeaders};
  if (config.token) headers.Authorization=`Bearer ${config.token}`;
  if (body!==undefined) headers['Content-Type']='application/json';
  const response=await fetchRequest(config.origin+route,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(15000)});
  let data;
  try { const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>11*1024*1024)die('Server response exceeds limit');chunks.push(chunk);} data=JSON.parse(text(Buffer.concat(chunks))); } catch { if(response.ok) die('Expected JSON response'); }
  if (!response.ok) {
    const c=data?.error?.code;
    throw new HttpError(response.status,typeof c==='string' && /^[A-Z0-9_-]{1,80}$/.test(c)?c:'');
  }
  return {status:response.status,data,preconditions:response.headers.get('x-reviewmaster-agent-preconditions')};
}
function checkSnapshot(data,id) {
  if (data?.report?.sessionId!==id || data?.feedback?.sessionId!==id || data.report.schemaVersion!==1 || data.feedback.schemaVersion!==1 || !safeInt(data.report.revision) || !safeInt(data.feedback.version,0)) die('Unexpected server snapshot; do not publish');
  if (data.workflow && (data.workflow.sessionId!==id || data.workflow.schemaVersion!==1 || data.workflow.reportRevision!==data.report.revision)) die('Unexpected workflow snapshot');
  return data;
}
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value) { if(typeof value!=='string'||!uuidPattern.test(value)) die('Invalid submission/run UUID'); return value.toLowerCase(); }
function context(id, explicit) {
  const envSession=env.REVIEWMASTER_SESSION_ID;
  if(envSession && sessionId(envSession)!==id) die('ReviewMaster session does not match executor context');
  const envSubmission=env.REVIEWMASTER_SUBMISSION_ID;
  if(explicit && envSubmission && uuid(explicit)!==uuid(envSubmission)) die('Submission conflicts with executor context');
  const submissionId=explicit||envSubmission ? uuid(explicit||envSubmission) : undefined;
  const runId=env.REVIEWMASTER_RUN_ID ? uuid(env.REVIEWMASTER_RUN_ID) : undefined;
  if(runId && (!submissionId||!envSession)) die('Incomplete managed run context');
  if(env.REVIEWMASTER_SNAPSHOT_PATH && !submissionId) die('Snapshot context requires submission ID');
  return {submissionId,runId};
}
function runMatches(w,c) { return w?.submissionId===c.submissionId && w?.lastRun?.runId===c.runId && w?.lastRun?.outcome==='running' && ['reworking','verifying'].includes(w.state) && !w.cancelRequested; }
function publicationMatches(w,c,revision) { return w?.publication?.submissionId===c.submissionId && w?.publication?.runId===c.runId && w?.publication?.revision===revision; }
async function readSubmission(config,id,submissionId) {
  const s=(await api(config,'GET',`/api/sessions/${id}/submissions/${submissionId}`)).data;
  if(s?.schemaVersion!==1||s.sessionId!==id||s.submissionId!==submissionId||!['request_changes','approve'].includes(s.decision)||!safeInt(s.reportRevision)||!safeInt(s.feedbackVersion,0)) die('Unexpected immutable submission');
  checkSnapshot(s,id);
  if(s.report.revision!==s.reportRevision||s.feedback.version!==s.feedbackVersion) die('Inconsistent immutable submission');
  return s;
}
async function health(config) {
  const response=await api(config,'GET','/api/health'),h=response.data;
  if(h?.service!=='reviewmaster'||h.status!=='ready'||h.apiVersion!==1) die('Incompatible ReviewMaster health response');
  if(requireBaseline && response.preconditions!=='1') throw new AgentServiceError('INCOMPATIBLE_SERVER','Server lacks atomic agent publication preconditions.');
  return h;
}
async function ensure(config,appDir) {
  try { return await health(config); }
  catch(e) { if(e?.cause?.code!=='ECONNREFUSED') throw e; }
  if(!appDir) die('ReviewMaster unavailable; configure AGENT_REVIEW_APP_DIR to use its ensure-server script');
  const u=new URL(config.origin); if(!['127.0.0.1','[::1]'].includes(u.hostname)) die('Automatic startup requires loopback origin'); const host=env.AGENT_REVIEW_HOST||'127.0.0.1';
  const actualHost=host==='0.0.0.0'||host==='localhost'?'127.0.0.1':host==='::'?'[::1]':host.includes(':')?`[${host}]`:host;
  if(u.hostname!==actualHost || Number(u.port||80)!==Number(env.AGENT_REVIEW_PORT||8765)) die('Client origin and local server bind/port differ; refusing automatic startup');
  const root=await fs.realpath(appDir);
  try { await promisify(execFile)(process.execPath,[path.join(root,'scripts','ensure-server.mjs')],{cwd:root,env,timeout:120000,windowsHide:true,maxBuffer:65536}); }
  catch { die('ReviewMaster ensure-server failed; inspect local server.log and configuration'); }
  return health(config);
}
function viewerLink(config,id) {
  const raw=env.REVIEWMASTER_VIEWER_URL;
  if(!raw) return `${config.origin}/?session=${id}`;
  const u=new URL(raw),h=u.hostname,[a,b]=h.split('.').map(Number);
  if(u.protocol!=='http:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(h==='127.0.0.1'||h==='[::1]'||isIP(h)===4&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168))) die('Invalid configured viewer origin');
  return `${u.origin}/?session=${id}`;
}
async function execute({command,arg,second,options={},operationFingerprint,operationBaselineDigest,document}) {
  if (command==='health'||command==='ensure-server') {
    const config=apiOrigin(); return (command==='health'?await health(config):await ensure(config,options['--app-dir']||env.AGENT_REVIEW_APP_DIR)); return;
  }
  if (command==='submission') { const id=sessionId(arg),c=context(id,second); return (await readSubmission(apiOrigin(),id,c.submissionId)); return; }
  if (command==='resume-context') {
    const id=sessionId(arg),c=context(id,second),config=apiOrigin();
    const current=checkSnapshot((await api(config,'GET',`/api/sessions/${id}`)).data,id);
    const submission=await readSubmission(config,id,c.submissionId),w=current.workflow;
    if(submission.decision!=='request_changes') die('Only request_changes authorizes remediation');
    if(c.runId && runMatches(w,c) && publicationMatches(w,c,current.report.revision) && current.report.revision===submission.reportRevision+1) {
      return ({alreadyPublished:true,sessionId:id,revision:current.report.revision,workflowState:w.state}); return;
    }
    if(!isDeepStrictEqual(current.report,submission.report)) die('Submitted report is no longer current; do not edit code');
    if(c.runId ? (!runMatches(w,c)||w.publication) : (!w||w.state!=='queued'||w.submissionId!==c.submissionId||w.registration?.autoContinue||w.lastRun?.outcome==='running'||w.cancelRequested)) die('Submission is not authorized for this executor; do not edit code');
    return ({alreadyPublished:false,submission,workflow:w,expectedNextRevision:submission.reportRevision+1});return;
  }
  if (command==='verifying') {
    const id=sessionId(arg), c=context(id), config=apiOrigin();
    if(!c.runId) die('verifying requires active managed run context');
    const current=checkSnapshot((await api(config,'GET',`/api/sessions/${id}`)).data,id);
    if(!runMatches(current.workflow,c)||current.workflow.publication) die('Run is not active or already published');
    const result=(await api(config,'POST',`/api/sessions/${id}/agent-status`,JSON.stringify({phase:'verifying',...c}))).data;
    if(!runMatches(result.workflow,c)||result.workflow.state!=='verifying') die('Verification transition not confirmed');
    return ({state:'verifying',sessionId:id});return;
  }
  if (command==='list') { return ((await api(apiOrigin(),'GET','/api/sessions')).data); return; }
  if (command==='get') { const id=sessionId(arg); context(id); return (checkSnapshot((await api(apiOrigin(),'GET',`/api/sessions/${id}`)).data,id)); return; }
  if (!options['--repo']) die('--repo is required');
  if (command==='baseline-create') { return (await createBaseline(document??arg,options['--repo'],baselineOptions)); return; }
  if (command==='baseline-get') { return (await getBaseline(arg,options['--repo'],baselineOptions)); return; }
  if (command==='baseline-append') { return (await appendBaseline(arg,document??second,options['--repo'],options['--expected-baseline'],baselineOptions)); return; }
  const report=document??await readJson(arg);
  const c=context(report.sessionId,options['--submission']);
  await verifyOrFill(report,options['--repo'],command==='prepare');
  await checkReportBaseline(report,options['--repo'],baselineOptions);
  await validateSchema(report,options['--app-dir'] || env.AGENT_REVIEW_APP_DIR);
  if (command==='prepare') {
    if (!options['--out']) die('--out is required');
    const output=path.resolve(options['--out']);
    const bytes=JSON.stringify(report,null,2)+'\n';
    if (Buffer.byteLength(bytes)>MAX) die('Formatted output exceeds 5 MiB; reduce evidence');
    await writePrivateFile(output,bytes);
    return ({prepared:output,sessionId:report.sessionId,revision:report.revision}); return;
  }
  if (command==='verify') { return ({verifiedEvidence:true,sessionId:report.sessionId,revision:report.revision}); return; }
  const config=apiOrigin(), route=`/api/sessions/${report.sessionId}`;
  if(requireBaseline) await health(config);
  let current;
  try { current=checkSnapshot((await api(config,'GET',route)).data,report.sessionId); }
  catch(e) { if (!(e instanceof HttpError) || e.status!==404) throw e; }
  const expected=options['--expected-feedback'];
  if (expected!==undefined && (!/^\d+$/.test(expected)||!safeInt(Number(expected),0))) die('Invalid expected feedback version');
  const viewerUrl=viewerLink(config,report.sessionId);
  let submission;
  if(c.submissionId) {
    if(!current?.workflow) die('Submission requires current workflow contract');
    submission=await readSubmission(config,report.sessionId,c.submissionId);
    if(submission.decision!=='request_changes'||report.revision!==submission.reportRevision+1) die('Submission does not authorize this report revision');
    if(expected===undefined||Number(expected)!==submission.feedbackVersion) die('Expected feedback version must match immutable submission');
  }
  const w=current?.workflow;
  if (current) {
    if (isDeepStrictEqual(current.report,report)) {
      if(c.runId && (!runMatches(w,c)||!publicationMatches(w,c,report.revision))) die('Identical report lacks matching run publication');
      if(c.submissionId && !c.runId && (w.submissionId!==c.submissionId||w.state!=='awaiting_review'||w.lastRun?.outcome==='running')) die('Manual submission confirmation is uncertain; inspect workflow');
      return ({confirmed:true,idempotent:true,sessionId:report.sessionId,revision:report.revision,feedbackVersion:current.feedback.version,analyzedFeedbackVersion:submission?.feedbackVersion,liveFeedbackNewerThanSubmission:submission?current.feedback.version>submission.feedbackVersion:undefined,workflowState:w?.state,submissionId:c.submissionId,runId:c.runId,viewerUrl}); return;
    }
    if (report.revision!==current.report.revision+1) die('Revision conflict: reread current report/feedback, do not blind-retry');
    if(c.runId) {
      if(!runMatches(w,c)||w.publication||!isDeepStrictEqual(current.report,submission.report)) die('Managed run is no longer authorized for this report');
    } else if(c.submissionId) {
      if(w.state!=='queued'||w.submissionId!==c.submissionId||w.registration?.autoContinue||w.lastRun?.outcome==='running'||w.cancelRequested||!isDeepStrictEqual(current.report,submission.report)) die('Manual submission requires queued, non-automatic and inactive workflow');
    } else {
      if(w && (w.state!=='awaiting_review' && w.state!=='completed' || w.lastRun?.outcome==='running' || w.cancelRequested)) die('Workflow requires explicit submission or local recovery');
      if (expected===undefined) die('Existing session update requires --expected-feedback from analyzed snapshot');
      if (Number(expected)!==current.feedback.version) die('Feedback changed: reread and reconcile before publication');
    }
  } else if (report.revision!==1 || expected!==undefined || c.submissionId) die('New session requires revision 1 and no expected feedback version or submission');
  const headers={};
  if(expected!==undefined) headers['X-Review-Expected-Feedback-Version']=String(Number(expected));
  if(c.submissionId) headers['X-Review-Submission-Id']=c.submissionId;
  if(c.runId) headers['X-Review-Run-Id']=c.runId;
  // Recheck evidence immediately before PUT; server is the final contract/revision authority.
  await verifyOrFill(report,options['--repo'],false);
  await checkReportBaseline(report,options['--repo'],baselineOptions);
  await assertFingerprint(options['--repo'],operationFingerprint);
  if(operationBaselineDigest!==undefined&&documentDigest(await getBaseline(report.sessionId,options['--repo'],baselineOptions))!==operationBaselineDigest)die('Baseline changed before publication');
  let result, stored;
  try {
    result=await api(config,'PUT',`${route}/report`,bodyOf(report),headers);
    if (![200,201].includes(result.status)||result.data?.sessionId!==report.sessionId||result.data?.revision!==report.revision) die('Unexpected publication acknowledgment');
    stored=checkSnapshot((await api(config,'GET',route)).data,report.sessionId);
    if (!isDeepStrictEqual(stored.report,report)) die('Current stored report differs from submitted report');
    if(c.runId && (!runMatches(stored.workflow,c)||!publicationMatches(stored.workflow,c,report.revision))) die('Stored report lacks matching run publication');
    if(c.submissionId && !c.runId && (stored.workflow?.state!=='awaiting_review'||stored.workflow?.submissionId!==c.submissionId)) die('Manual submission confirmation is uncertain');
  } catch(e) {
    if (e instanceof HttpError && [400,401,403,404,405,409,413,415].includes(e.status) && !result) throw e;
    throw new AgentServiceError('PUBLICATION_UNCERTAIN', `Publication outcome uncertain (${e instanceof HttpError?e.message:'network or confirmation failure'}). GET session and compare before retry; draft retained.`, {operationStatus:'uncertain'});
  }
  return ({confirmed:true,sessionId:report.sessionId,revision:report.revision,feedbackVersion:stored.feedback.version,feedbackChangedSincePreflight:!!current&&stored.feedback.version!==current.feedback.version,analyzedFeedbackVersion:submission?.feedbackVersion,liveFeedbackNewerThanSubmission:submission?stored.feedback.version>submission.feedbackVersion:undefined,workflowState:stored.workflow?.state,submissionId:c.submissionId,runId:c.runId,viewerUrl});
}
  async function operate(args) {
    const options=args.options??{}, repo=options['--repo'];
    if(!repo || !['baseline-create','baseline-append','prepare','verify','publish'].includes(args.command)) {
      try { return await execute({...args,options}); } catch(e) { throw classifyError(e); }
    }
    let scope, opId, started=false, result, baseline, captured;
    try {
      const doc=await readJson(args.command==='baseline-append'?args.second:args.arg);
      const id=args.command==='baseline-append'?args.arg:doc.sessionId;
      if(args.command==='baseline-create'&&(typeof id!=='string'||!idPattern.test(id)))die('Invalid baseline sessionId');
      context(id,options['--submission']);
      scope=await receiptScope({repo,sessionId:id,env});opId=operationId();
      captured=await fingerprint(repo);
      await writeReceipt(scope,{operation:args.command,operationId:opId,operationStatus:'pending'});started=true;
      let verifiedBaselineDigest;
      if(['prepare','verify','publish'].includes(args.command)) {
        try { verifiedBaselineDigest=documentDigest(await getBaseline(id,repo,baselineOptions)); }
        catch(e) { if(requireBaseline||e.code!=='ENOENT')throw e; }
      }
      result=await execute({...args,options,document:doc,operationFingerprint:captured.fingerprint,operationBaselineDigest:verifiedBaselineDigest});
      await assertFingerprint(repo,captured.fingerprint);
      try { baseline=await getBaseline(id,repo,baselineOptions); } catch(e) { if(requireBaseline||e.code!=='ENOENT')throw e; }
      if(verifiedBaselineDigest!==undefined&&documentDigest(baseline)!==verifiedBaselineDigest)die('Baseline changed during verification/publication');
      const verifiedReport=doc;
      if(args.command==='prepare'&&documentDigest(await readJson(result.prepared))!==documentDigest(doc))die('Prepared report changed during write');
      const fields={operation:args.command,operationId:opId,operationStatus:'succeeded',baselineVersion:baseline?.baselineVersion??null,baselineDigest:baseline?documentDigest(baseline):null,verifiedFingerprint:captured.fingerprint,...(['prepare','verify','publish'].includes(args.command)?{reportDigest:documentDigest(verifiedReport)}:{})};
      if(args.command==='publish') Object.assign(fields,{publishedRevision:result.revision,publishedFingerprint:captured.fingerprint,reportDigest:documentDigest(doc),serverConfirmed:true,submissionId:result.submissionId??null,runId:result.runId??null});
      let receipt;
      try { receipt=await writeReceipt(scope,fields); }
      catch { throw new AgentServiceError('RECEIPT_WRITE_FAILED','Operation receipt could not be saved.',{operationStatus:'uncertain',serverConfirmed:!!result?.confirmed}); }
      await assertFingerprint(repo,captured.fingerprint);
      return {...result,receiptPath:receipt.path,operationStatus:'succeeded',fingerprint:captured.fingerprint};
    } catch(error) {
      const e=classifyError(error);
      const status=e.code==='RECEIPT_WRITE_FAILED'||e.code==='PUBLICATION_UNCERTAIN'||result&&['publish','baseline-create','baseline-append','prepare'].includes(args.command)?'uncertain':'failed';
      if(started) {
        try { await writeReceipt(scope,{operation:args.command,operationId:opId,operationStatus:status,errorCode:e.code,serverConfirmed:!!result?.confirmed}); }
        catch { throw new AgentServiceError('RECEIPT_WRITE_FAILED','Operation receipt could not be saved; inspect server state before retrying.',{operationStatus:'uncertain',serverConfirmed:!!result?.confirmed}); }
      }
      e.details={...e.details,operationStatus:status,...(result?.confirmed?{serverConfirmed:true}:{})};throw e;
    }
  }
  const methods={
    health:()=>operate({command:'health'}),
    ensureServer:({appDir}={})=>operate({command:'ensure-server',options:{'--app-dir':appDir}}),
    listSessions:()=>operate({command:'list'}),
    getSession:({sessionId})=>operate({command:'get',arg:sessionId}),
    getSubmission:({sessionId,submissionId})=>operate({command:'submission',arg:sessionId,second:submissionId}),
    resumeContext:({sessionId,submissionId})=>operate({command:'resume-context',arg:sessionId,second:submissionId}),
    markVerifying:({sessionId})=>operate({command:'verifying',arg:sessionId}),
    createBaseline:({draftPath,repo})=>operate({command:'baseline-create',arg:draftPath,options:{'--repo':repo}}),
    getBaseline:({sessionId,repo})=>operate({command:'baseline-get',arg:sessionId,options:{'--repo':repo}}),
    appendBaseline:({sessionId,changePath,repo,expectedBaselineVersion})=>operate({command:'baseline-append',arg:sessionId,second:changePath,options:{'--repo':repo,'--expected-baseline':String(expectedBaselineVersion)}}),
    prepareReport:({draftPath,reportPath,repo,appDir})=>operate({command:'prepare',arg:draftPath,options:{'--repo':repo,'--out':reportPath,'--app-dir':appDir}}),
    verifyReport:({reportPath,repo,appDir})=>operate({command:'verify',arg:reportPath,options:{'--repo':repo,'--app-dir':appDir}}),
    publishReport:({reportPath,repo,appDir,expectedFeedbackVersion,submissionId})=>operate({command:'publish',arg:reportPath,options:{'--repo':repo,'--app-dir':appDir,'--expected-feedback':expectedFeedbackVersion===undefined?undefined:String(expectedFeedbackVersion),'--submission':submissionId}}),
    runCliOperation:operate
  };
  return Object.freeze(methods);
}
