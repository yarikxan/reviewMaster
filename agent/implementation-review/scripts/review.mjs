#!/usr/bin/env node
// Deterministic evidence extraction and local HTTP client for Implementation Review v1.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { isDeepStrictEqual, promisify } from 'node:util';
import { isIP } from 'node:net';
import { createBaseline, getBaseline, appendBaseline, checkReportBaseline } from './baseline.mjs';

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
  const data = await fs.readFile(file);
  if (data.length > MAX) die('JSON input exceeds 5 MiB');
  try { return JSON.parse(text(data)); } catch { die('Invalid UTF-8 JSON input'); }
}
function bodyOf(report) {
  const body = JSON.stringify(report);
  if (Buffer.byteLength(body,'utf8') > MAX) die('Report exceeds 5 MiB UTF-8');
  return body;
}
function git(repo, args) {
  return execFileSync('git', ['--literal-pathspecs','-C',repo,...args], { maxBuffer: MAX_SOURCE, stdio:['ignore','pipe','pipe'], windowsHide: true });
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
  const b = await fs.readFile(resolved);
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
  const ids=new Set();
  for (const r of report.requirements) {
    if (!obj(r) || typeof r.id!=='string' || !requirementPattern.test(r.id) || ids.has(r.id)) die('Invalid or duplicate requirement ID');
    ids.add(r.id);
    if (!obj(r.implementation) || !Array.isArray(r.implementation.references) || r.implementation.references.length>30) die(`Invalid implementation/references for ${r.id}`);
    const sections=[['implementation',r.implementation.references]];
    if (own(r,'context')) {
      const c=r.context;
      if (!obj(c) || typeof c.summary!=='string' || !/\S/u.test(c.summary) || len(c.summary)>20000 ||
          !Array.isArray(c.references) || c.references.length>30) die(`Invalid context/summary/references for ${r.id}`);
      sections.push(['context',c.references]);
    }
    for (const [section,refs] of sections) {
      for (const ref of refs) {
        if (!obj(ref)) die(`Invalid ${section} reference`);
        if (section==='context') {
          if (own(ref,'side')) die('Context reference must not have side');
        } else if (!['before','after'].includes(ref.side)) die('Invalid reference side');
        const file=safePath(ref.file);
        const range=own(ref,'startLine') || own(ref,'endLine') || own(ref,'snippet');
        if (range && (!own(ref,'startLine') || !own(ref,'endLine') || (!fill && !own(ref,'snippet')))) die(`Incomplete snippet/range: ${file}`);
        const b=section==='context' || ref.side==='after' ? await afterFile(repo,file,range) : beforeFile(repo,report.git?.baseCommit,file,range);
        if (!range) continue;
        const exact=extract(b,ref.startLine,ref.endLine,file);
        if (fill) ref.snippet=exact;
        else if (ref.snippet!==exact) die(`Source changed or snippet differs: ${file}:${ref.startLine}-${ref.endLine}`);
      }
    }
  }
  if (fill) report.publishedAt=new Date().toISOString();
  if (typeof report.publishedAt!=='string' || !Number.isFinite(Date.parse(report.publishedAt)) || !/(?:Z|[+-]\d\d:\d\d)$/i.test(report.publishedAt)) die('Invalid publishedAt with timezone');
  bodyOf(report);
}
async function validateSchema(report, appDir) {
  if (!appDir) {
    process.stderr.write('Warning: actual app schema not configured; only core/evidence checks performed. Server validation required.\n');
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
  const raw=process.env.REVIEWMASTER_URL || process.env.AGENT_REVIEW_URL || `http://127.0.0.1:${process.env.AGENT_REVIEW_PORT || '8765'}`;
  const u=new URL(raw);
  if (u.protocol!=='http:' || u.username || u.password || u.pathname!=='/' || u.search || u.hash) die('Use a trusted local HTTP origin, without credentials/path/query');
  if (u.hostname==='localhost') u.hostname='127.0.0.1';
  const h=u.hostname;
  const loop=h==='127.0.0.1'||h==='[::1]';
  const [a,b]=h.split('.').map(Number);
  const private4=isIP(h)===4 && (a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168));
  if (!loop&&!private4) die('Refusing non-local/non-private HTTP origin');
  const token=process.env.AGENT_REVIEW_TOKEN;
  if (!loop && !token) die('Configured bearer token required for LAN origin');
  if (token && !/^[\x21-\x7e]{32,}$/.test(token)) die('Configured token must have at least 32 printable ASCII characters without spaces');
  return {origin:u.origin,token};
}
class HttpError extends Error { constructor(status,code){super(`HTTP ${status}${code?` (${code})`:''}`);this.status=status;} }
async function api(config, method, route, body, extraHeaders={}) {
  const headers={Accept:'application/json',...extraHeaders};
  if (config.token) headers.Authorization=`Bearer ${config.token}`;
  if (body!==undefined) headers['Content-Type']='application/json';
  const response=await fetch(config.origin+route,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(15000)});
  let data;
  try { data=await response.json(); } catch { if(response.ok) die('Expected JSON response'); }
  if (!response.ok) {
    const c=data?.error?.code;
    throw new HttpError(response.status,typeof c==='string' && /^[A-Z0-9_-]{1,80}$/.test(c)?c:'');
  }
  return {status:response.status,data};
}
function checkSnapshot(data,id) {
  if (data?.report?.sessionId!==id || data?.feedback?.sessionId!==id || data.report.schemaVersion!==1 || data.feedback.schemaVersion!==1 || !safeInt(data.report.revision) || !safeInt(data.feedback.version,0)) die('Unexpected server snapshot; do not publish');
  if (data.workflow && (data.workflow.sessionId!==id || data.workflow.schemaVersion!==1 || data.workflow.reportRevision!==data.report.revision)) die('Unexpected workflow snapshot');
  return data;
}
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value) { if(typeof value!=='string'||!uuidPattern.test(value)) die('Invalid submission/run UUID'); return value.toLowerCase(); }
function context(id, explicit) {
  const envSession=process.env.REVIEWMASTER_SESSION_ID;
  if(envSession && sessionId(envSession)!==id) die('ReviewMaster session does not match executor context');
  const envSubmission=process.env.REVIEWMASTER_SUBMISSION_ID;
  if(explicit && envSubmission && uuid(explicit)!==uuid(envSubmission)) die('Submission conflicts with executor context');
  const submissionId=explicit||envSubmission ? uuid(explicit||envSubmission) : undefined;
  const runId=process.env.REVIEWMASTER_RUN_ID ? uuid(process.env.REVIEWMASTER_RUN_ID) : undefined;
  if(runId && (!submissionId||!envSession)) die('Incomplete managed run context');
  if(process.env.REVIEWMASTER_SNAPSHOT_PATH && !submissionId) die('Snapshot context requires submission ID');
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
  const h=(await api(config,'GET','/api/health')).data;
  if(h?.service!=='reviewmaster'||h.status!=='ready'||h.apiVersion!==1) die('Incompatible ReviewMaster health response');
  return h;
}
async function ensure(config,appDir) {
  try { return await health(config); }
  catch(e) { if(e?.cause?.code!=='ECONNREFUSED') throw e; }
  if(!appDir) die('ReviewMaster unavailable; configure AGENT_REVIEW_APP_DIR to use its ensure-server script');
  const u=new URL(config.origin), host=process.env.AGENT_REVIEW_HOST||'127.0.0.1';
  const actualHost=host==='0.0.0.0'||host==='localhost'?'127.0.0.1':host==='::'?'[::1]':host.includes(':')?`[${host}]`:host;
  if(u.hostname!==actualHost || Number(u.port||80)!==Number(process.env.AGENT_REVIEW_PORT||8765)) die('Client origin and local server bind/port differ; refusing automatic startup');
  const root=await fs.realpath(appDir);
  try { await promisify(execFile)(process.execPath,[path.join(root,'scripts','ensure-server.mjs')],{cwd:root,timeout:120000,windowsHide:true,maxBuffer:65536}); }
  catch { die('ReviewMaster ensure-server failed; inspect local server.log and configuration'); }
  return health(config);
}
function viewerLink(config,id) {
  const raw=process.env.REVIEWMASTER_VIEWER_URL;
  if(!raw) return `${config.origin}/?session=${id}`;
  const u=new URL(raw),h=u.hostname,[a,b]=h.split('.').map(Number);
  if(u.protocol!=='http:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(h==='127.0.0.1'||h==='[::1]'||isIP(h)===4&&(a===10||a===172&&b>=16&&b<=31||a===192&&b===168))) die('Invalid configured viewer origin');
  return `${u.origin}/?session=${id}`;
}
function parseArgs(args) {
  const [command,...rest]=args;
  const positional=[], options={};
  for (let i=0;i<rest.length;i++) {
    const k=rest[i];
    if (!k.startsWith('--')) { positional.push(k); continue; }
    if (!['--repo','--out','--app-dir','--expected-feedback','--expected-baseline','--submission'].includes(k) || own(options,k) || i+1===rest.length || rest[i+1].startsWith('--')) die(`Invalid option: ${k}`);
    options[k]=rest[++i];
  }
  const allowed={health:[],'ensure-server':['--app-dir'],list:[],get:[],submission:[],'resume-context':[],verifying:[],'baseline-create':['--repo'],'baseline-get':['--repo'],'baseline-append':['--repo','--expected-baseline'],prepare:['--repo','--out','--app-dir'],verify:['--repo','--app-dir'],publish:['--repo','--app-dir','--expected-feedback','--submission']};
  if (!own(allowed,command) || positional.length!==(['list','health','ensure-server'].includes(command)?0:['baseline-append','submission','resume-context'].includes(command)?2:1) || Object.keys(options).some(k=>!allowed[command].includes(k))) die('Usage: health | ensure-server [--app-dir APP] | list | get SESSION | submission SESSION UUID | resume-context SESSION UUID | verifying SESSION | baseline-create DRAFT --repo ROOT | baseline-get SESSION --repo ROOT | baseline-append SESSION CHANGE --repo ROOT --expected-baseline N | prepare DRAFT --repo ROOT --out REPORT [--app-dir APP] | verify REPORT --repo ROOT [--app-dir APP] | publish REPORT --repo ROOT [--app-dir APP] [--expected-feedback N] [--submission UUID]');
  return {command,arg:positional[0],second:positional[1],options};
}
async function main() {
  const {command,arg,second,options}=parseArgs(process.argv.slice(2));
  const print=o=>console.log(JSON.stringify(o,null,2));
  if (command==='health'||command==='ensure-server') {
    const config=apiOrigin(); print(command==='health'?await health(config):await ensure(config,options['--app-dir']||process.env.AGENT_REVIEW_APP_DIR)); return;
  }
  if (command==='submission') { const id=sessionId(arg),c=context(id,second); print(await readSubmission(apiOrigin(),id,c.submissionId)); return; }
  if (command==='resume-context') {
    const id=sessionId(arg),c=context(id,second),config=apiOrigin();
    const current=checkSnapshot((await api(config,'GET',`/api/sessions/${id}`)).data,id);
    const submission=await readSubmission(config,id,c.submissionId),w=current.workflow;
    if(submission.decision!=='request_changes') die('Only request_changes authorizes remediation');
    if(c.runId && publicationMatches(w,c,current.report.revision) && current.report.revision===submission.reportRevision+1) {
      print({alreadyPublished:true,sessionId:id,revision:current.report.revision,workflowState:w.state}); return;
    }
    if(!isDeepStrictEqual(current.report,submission.report)) die('Submitted report is no longer current; do not edit code');
    if(c.runId ? (!runMatches(w,c)||w.publication) : (!w||w.state!=='queued'||w.submissionId!==c.submissionId||w.registration?.autoContinue||w.lastRun?.outcome==='running'||w.cancelRequested)) die('Submission is not authorized for this executor; do not edit code');
    print({alreadyPublished:false,submission,workflow:w,expectedNextRevision:submission.reportRevision+1});return;
  }
  if (command==='verifying') {
    const id=sessionId(arg), c=context(id), config=apiOrigin();
    if(!c.runId) die('verifying requires active managed run context');
    const current=checkSnapshot((await api(config,'GET',`/api/sessions/${id}`)).data,id);
    if(!runMatches(current.workflow,c)||current.workflow.publication) die('Run is not active or already published');
    const result=(await api(config,'POST',`/api/sessions/${id}/agent-status`,JSON.stringify({phase:'verifying',...c}))).data;
    if(!runMatches(result.workflow,c)||result.workflow.state!=='verifying') die('Verification transition not confirmed');
    print({state:'verifying',sessionId:id});return;
  }
  if (command==='list') { print((await api(apiOrigin(),'GET','/api/sessions')).data); return; }
  if (command==='get') { const id=sessionId(arg); context(id); print(checkSnapshot((await api(apiOrigin(),'GET',`/api/sessions/${id}`)).data,id)); return; }
  if (!options['--repo']) die('--repo is required');
  if (command==='baseline-create') { print(await createBaseline(arg,options['--repo'])); return; }
  if (command==='baseline-get') { print(await getBaseline(arg,options['--repo'])); return; }
  if (command==='baseline-append') { print(await appendBaseline(arg,second,options['--repo'],options['--expected-baseline'])); return; }
  const report=await readJson(arg);
  const c=context(report.sessionId,options['--submission']);
  await verifyOrFill(report,options['--repo'],command==='prepare');
  await checkReportBaseline(report,options['--repo']);
  await validateSchema(report,options['--app-dir'] || process.env.AGENT_REVIEW_APP_DIR);
  if (command==='prepare') {
    if (!options['--out']) die('--out is required');
    const output=path.resolve(options['--out']);
    const bytes=JSON.stringify(report,null,2)+'\n';
    if (Buffer.byteLength(bytes)>MAX) die('Formatted output exceeds 5 MiB; reduce evidence');
    await fs.writeFile(output,bytes,{encoding:'utf8',flag:'wx',mode:0o600});
    print({prepared:output,sessionId:report.sessionId,revision:report.revision}); return;
  }
  if (command==='verify') { print({verifiedEvidence:true,sessionId:report.sessionId,revision:report.revision}); return; }
  const config=apiOrigin(), route=`/api/sessions/${report.sessionId}`;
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
      if(c.runId && !publicationMatches(w,c,report.revision)) die('Identical report lacks matching run publication');
      if(c.submissionId && !c.runId && (w.submissionId!==c.submissionId||w.state!=='awaiting_review'||w.lastRun?.outcome==='running')) die('Manual submission confirmation is uncertain; inspect workflow');
      print({confirmed:true,idempotent:true,sessionId:report.sessionId,revision:report.revision,feedbackVersion:current.feedback.version,analyzedFeedbackVersion:submission?.feedbackVersion,liveFeedbackNewerThanSubmission:submission?current.feedback.version>submission.feedbackVersion:undefined,workflowState:w?.state,viewerUrl}); return;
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
  if(c.submissionId) headers['X-Review-Submission-Id']=c.submissionId;
  if(c.runId) headers['X-Review-Run-Id']=c.runId;
  // Recheck evidence immediately before PUT; server is the final contract/revision authority.
  await verifyOrFill(report,options['--repo'],false);
  await checkReportBaseline(report,options['--repo']);
  let result, stored;
  try {
    result=await api(config,'PUT',`${route}/report`,bodyOf(report),headers);
    if (![200,201].includes(result.status)||result.data?.sessionId!==report.sessionId||result.data?.revision!==report.revision) die('Unexpected publication acknowledgment');
    stored=checkSnapshot((await api(config,'GET',route)).data,report.sessionId);
    if (!isDeepStrictEqual(stored.report,report)) die('Current stored report differs from submitted report');
    if(c.runId && !publicationMatches(stored.workflow,c,report.revision)) die('Stored report lacks matching run publication');
    if(c.submissionId && !c.runId && (stored.workflow?.state!=='awaiting_review'||stored.workflow?.submissionId!==c.submissionId)) die('Manual submission confirmation is uncertain');
  } catch(e) {
    if (e instanceof HttpError && [400,401,403,404,405,409,413,415].includes(e.status) && !result) throw e;
    die(`Publication outcome uncertain (${e instanceof HttpError?e.message:'network or confirmation failure'}). GET session and compare before retry; draft retained.`);
  }
  print({confirmed:true,sessionId:report.sessionId,revision:report.revision,feedbackVersion:stored.feedback.version,feedbackChangedSincePreflight:!!current&&stored.feedback.version!==current.feedback.version,analyzedFeedbackVersion:submission?.feedbackVersion,liveFeedbackNewerThanSubmission:submission?stored.feedback.version>submission.feedbackVersion:undefined,workflowState:stored.workflow?.state,submissionId:c.submissionId,runId:c.runId,viewerUrl});
}
main().catch(e=>{ const secret=process.env.AGENT_REVIEW_TOKEN; const msg=String(e.message||'Operation failed'); console.error(secret?msg.split(secret).join('[redacted]'):msg); process.exitCode=1; });
