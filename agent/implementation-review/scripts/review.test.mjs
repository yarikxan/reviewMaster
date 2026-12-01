import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const run=promisify(execFile);
const cli=fileURLToPath(new URL('./review.mjs',import.meta.url));
const env={...process.env};
for(const key of Object.keys(env)) if(key.startsWith('AGENT_REVIEW_')||key.startsWith('REVIEWMASTER_')) delete env[key];
const absentData=path.join(os.tmpdir(),`review-test-absent-${process.pid}-${Date.now()}`);
const call=(args,extra={})=>run(process.execPath,[cli,...args],{env:{...env,AGENT_REVIEW_DATA_DIR:absentData,...extra},maxBuffer:12*1024*1024});
async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'review-skill-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const repo=path.join(dir,'repo');await fs.mkdir(repo);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
  git('init');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
  await fs.writeFile(path.join(repo,'old.js'),'const old = true;\n');
  await fs.writeFile(path.join(repo,'stable.js'),'export const stable = 1;\r\n\r\n');
  git('add','.');git('commit','-m','base');
  const base=git('rev-parse','HEAD');await fs.unlink(path.join(repo,'old.js'));
  await fs.writeFile(path.join(repo,'new.js'),'const value = 42;\r\n\r\n  use(value);\r\n');
  const draft={schemaVersion:1,sessionId:'fixture',revision:1,title:'Fixture',git:{baseCommit:base,workingTreeDirty:true},requirements:[{id:'R-001',title:'Behavior',description:'Use value',source:{kind:'user_story'},implementation:{status:'implemented',summary:'Uses value',references:[{file:'new.js',side:'after',startLine:1,endLine:2},{file:'old.js',side:'before',startLine:1,endLine:1}]}}]};
  const input=path.join(dir,'draft.json'),output=path.join(dir,'report.json');
  const write=()=>fs.writeFile(input,JSON.stringify(draft));
  const prepare=async()=>{await write();return call(['prepare',input,'--repo',repo,'--out',output]);};
  const read=async()=>JSON.parse(await fs.readFile(output,'utf8'));
  return {dir,repo,draft,input,output,write,prepare,read};
}

test('prepare extracts actual dirty CRLF and deleted baseline source, including blank line; verify detects changes',async t=>{
  const f=await fixture(t);await f.prepare();const r=await f.read();
  assert.equal(r.requirements[0].implementation.references[0].snippet,'const value = 42;\n\n');
  assert.equal(r.requirements[0].implementation.references[1].snippet,'const old = true;');
  assert.match(r.publishedAt,/Z$/);await call(['verify',f.output,'--repo',f.repo]);
  await fs.writeFile(path.join(f.repo,'new.js'),'changed\n\n');
  await assert.rejects(call(['verify',f.output,'--repo',f.repo]),/Source changed or snippet differs/);
});
test('prepare rejects out-of-range and unsafe paths',async t=>{
  const f=await fixture(t), ref=f.draft.requirements[0].implementation.references[0];
  ref.endLine=999;await assert.rejects(f.prepare(),/Range outside source/);
  ref.endLine=2;ref.file='../draft.json';await assert.rejects(f.prepare(),/Unsafe repository-relative/);
});
test('reject symlink reference',async t=>{
  const f=await fixture(t);try{await fs.symlink(f.input,path.join(f.repo,'link.js'));}catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('symlink not available');return;}throw e;}
  f.draft.requirements[0].implementation.references[0].file='link.js';
  await assert.rejects(f.prepare(),/Symlink\/junction/);
});
test('reject duplicate IDs and invalid base commit',async t=>{
  const f=await fixture(t);f.draft.requirements.push(structuredClone(f.draft.requirements[0]));
  await assert.rejects(f.prepare(),/duplicate requirement ID/);f.draft.requirements.pop();f.draft.git.baseCommit='HEAD';
  await assert.rejects(f.prepare(),/resolved full git.baseCommit/);
});
test('prepare does not overwrite existing output; file-only ref and exact source are preserved',async t=>{
  const f=await fixture(t);f.draft.requirements[0].implementation.references.push({file:'new.js',side:'after'});
  await f.prepare();const r=await f.read();assert.equal(Object.hasOwn(r.requirements[0].implementation.references[2],'snippet'),false);
  await assert.rejects(f.prepare(),/EEXIST/);
});
test('prepare and verify exact context without side; file-only references and CRLF',async t=>{
  const f=await fixture(t);
  f.draft.requirements[0].context={summary:'Existing utility',references:[
    {file:'stable.js',symbol:'stable',startLine:1,endLine:2},{file:'stable.js'}
  ]};
  await f.prepare();
  const r=await f.read(),refs=r.requirements[0].context.references;
  assert.equal(refs[0].snippet,'export const stable = 1;\n\n');
  assert.equal(Object.hasOwn(refs[0],'side'),false);
  assert.deepEqual(refs[1],{file:'stable.js'});
  await call(['verify',f.output,'--repo',f.repo]);
  await fs.writeFile(path.join(f.repo,'stable.js'),'changed\n\n');
  await assert.rejects(call(['verify',f.output,'--repo',f.repo]),/Source changed or snippet differs/);
});
test('invalid context references are rejected without app schema',async t=>{
  const f=await fixture(t),r=f.draft.requirements[0];
  for(const context of [null,{summary:' ',references:[]},{summary:'Existing'},{summary:'Existing',references:Array.from({length:31},()=>({file:'stable.js'}))}]){
    r.context=context;
    await assert.rejects(f.prepare(),/Invalid context\/summary\/references/);
  }
  r.context={summary:'Existing',references:[{file:'stable.js',side:'after'}]};
  await assert.rejects(f.prepare(),/Context reference must not have side/);
  r.context.references=[{file:'../draft.json'}];
  await assert.rejects(f.prepare(),/Unsafe repository-relative/);
  r.context.references=[{file:'stable.js',startLine:1}];
  await assert.rejects(f.prepare(),/Incomplete snippet\/range/);
  r.context.references=[{file:'stable.js',startLine:1,endLine:99}];
  await assert.rejects(f.prepare(),/Range outside source/);
  r.context.references=[{file:'old.js'}];
  await assert.rejects(f.prepare(),/ENOENT/);
});
test('text-only context and legacy reports without context are valid',async t=>{
  const f=await fixture(t);
  f.draft.requirements[0].context={summary:'Existing design',references:[]};
  await f.prepare();
  const r=await f.read();
  assert.deepEqual(r.requirements[0].context,f.draft.requirements[0].context);
  await call(['verify',f.output,'--repo',f.repo]);
  delete r.requirements[0].context;
  await fs.writeFile(f.output,JSON.stringify(r));
  await call(['verify',f.output,'--repo',f.repo]);
});
async function mock(t,{current=null,version=0,mode='ok'}={}) {
  const token='test-token-'+'x'.repeat(32),calls=[];
  const feedback={schemaVersion:1,sessionId:'fixture',version,reviews:[],comments:[]};
  const server=http.createServer(async(req,res)=>{
    calls.push([req.method,req.url]);
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    if(req.headers.authorization!==`Bearer ${token}`)return reply(401,{error:{code:'UNAUTHORIZED'}});
    if(req.method==='GET'&&req.url==='/api/sessions/fixture')return current?reply(200,{report:current,feedback}):reply(404,{error:{code:'NOT_FOUND'}});
    if(req.method==='PUT'&&req.url==='/api/sessions/fixture/report'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      if(mode==='conflict')return reply(409,{error:{code:'VERSION_CONFLICT'}});
      const next=JSON.parse(Buffer.concat(chunks).toString());const status=current?200:201;current=next;
      if(mode==='lost')return res.destroy();
      return reply(status,{sessionId:current.sessionId,revision:current.revision});
    }
    return reply(405,{error:{code:'METHOD_NOT_ALLOWED'}});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {calls,env:{AGENT_REVIEW_URL:`http://127.0.0.1:${server.address().port}`,AGENT_REVIEW_TOKEN:token},feedback};
}
const publish=(f,m,...args)=>call(['publish',f.output,'--repo',f.repo,...args],m.env);
test('publication confirms actual server snapshot and identical retry performs no mutation',async t=>{
  const f=await fixture(t);await f.prepare();const m=await mock(t);
  const first=JSON.parse((await publish(f,m)).stdout);assert.equal(first.confirmed,true);
  const second=JSON.parse((await publish(f,m)).stdout);assert.equal(second.idempotent,true);
  assert.deepEqual(m.calls.map(c=>c[0]),['GET','PUT','GET','GET']);
});
test('publish checks context before network requests and preserves valid context',async t=>{
  const f=await fixture(t);
  f.draft.requirements[0].context={summary:'Existing utility',references:[{file:'stable.js',startLine:1,endLine:1}]};
  await f.prepare();const m=await mock(t);
  await fs.writeFile(path.join(f.repo,'stable.js'),'changed\n');
  await assert.rejects(publish(f,m),/Source changed or snippet differs/);
  assert.equal(m.calls.length,0);
  await fs.writeFile(path.join(f.repo,'stable.js'),'export const stable = 1;\r\n\r\n');
  assert.equal(JSON.parse((await publish(f,m)).stdout).confirmed,true);
  assert.deepEqual(JSON.parse((await call(['get','fixture'],m.env)).stdout).report,await f.read());
});
test('update requires matching feedback version; server conflict stops after one PUT',async t=>{
  const f=await fixture(t);await f.prepare();const prior=await f.read();
  await fs.writeFile(f.output,JSON.stringify({...prior,revision:2}));
  const m=await mock(t,{current:prior,version:4,mode:'conflict'});
  await assert.rejects(publish(f,m,'--expected-feedback','3'),/Feedback changed/);
  assert.equal(m.calls.filter(c=>c[0]==='PUT').length,0);
  await assert.rejects(publish(f,m,'--expected-feedback','4'),/HTTP 409/);
  assert.equal(m.calls.filter(c=>c[0]==='PUT').length,1);
});
test('lost PUT response is uncertain; a later GET confirms stored report without resending',async t=>{
  const f=await fixture(t);await f.prepare();const m=await mock(t,{mode:'lost'});
  await assert.rejects(publish(f,m),/Publication outcome uncertain/);
  const snapshot=JSON.parse((await call(['get','fixture'],m.env)).stdout);
  assert.deepEqual(snapshot.report,await f.read());assert.equal(m.calls.filter(c=>c[0]==='PUT').length,1);
});
test('reject remote origin, without contacting it',async()=>{
  await assert.rejects(call(['list'],{AGENT_REVIEW_URL:'http://example.invalid:8765'}),/Refusing non-local/);
});
test('successful update uses current revision and leaves mock feedback unchanged',async t=>{
  const f=await fixture(t);await f.prepare();const prior=await f.read();
  await fs.writeFile(f.output,JSON.stringify({...prior,revision:2}));
  const m=await mock(t,{current:prior,version:7});const snapshotBefore=structuredClone(m.feedback);
  const result=JSON.parse((await publish(f,m,'--expected-feedback','7')).stdout);
  assert.equal(result.confirmed,true);assert.equal(result.revision,2);assert.equal(result.feedbackVersion,7);
  assert.deepEqual(m.feedback,snapshotBefore);assert.deepEqual(m.calls.map(c=>c[0]),['GET','PUT','GET']);
});

const subId='11111111-1111-4111-8111-111111111111';
const runId='22222222-2222-4222-8222-222222222222';
const otherId='33333333-3333-4333-8333-333333333333';
async function workflowMock(t, prior, {manual=false, decision='request_changes', mode='ok', liveVersion=9, cancel=false, health='ready'}={}) {
  const calls=[], token='mock-token-'+'x'.repeat(32);
  let current=structuredClone(prior);
  const feedback={schemaVersion:1,sessionId:'fixture',version:liveVersion,reviews:[],comments:[]};
  const submission={schemaVersion:1,sessionId:'fixture',submissionId:subId,reportRevision:prior.revision,feedbackVersion:7,decision,submittedAt:'2026-11-30T00:00:00Z',report:structuredClone(prior),feedback:{...structuredClone(feedback),version:7}};
  const workflow={schemaVersion:1,sessionId:'fixture',version:1,state:manual?'queued':'reworking',reportRevision:prior.revision,submissionId:subId,iterationId:otherId,lastRun:manual?null:{runId,outcome:'running'},registration:{autoContinue:!manual},publication:null,cancelRequested:cancel};
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):undefined;
    calls.push({method:req.method,url:req.url,headers:req.headers,body});
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
    if(req.headers.authorization!==`Bearer ${token}`)return reply(401,{error:{code:'UNAUTHORIZED'}});
    if(req.url==='/api/health')return reply(200,{service:health==='ready'?'reviewmaster':'other',status:'ready',apiVersion:1});
    if(req.method==='GET'&&req.url==='/api/sessions/fixture')return reply(200,{report:current,feedback,workflow,gate:{}});
    if(req.method==='GET'&&req.url===`/api/sessions/fixture/submissions/${subId}`)return reply(200,submission);
    if(req.method==='POST'&&req.url==='/api/sessions/fixture/agent-status'){
      if(body.runId!==runId||body.submissionId!==subId||body.phase!=='verifying')return reply(409,{error:{code:'RUN_CONFLICT'}});
      workflow.state='verifying';return reply(200,{workflow});
    }
    if(req.method==='PUT'&&req.url==='/api/sessions/fixture/report'){
      if(req.headers['x-review-submission-id']!==subId||req.headers['x-review-run-id']!==(manual?undefined:runId)||body.revision!==prior.revision+1)return reply(409,{error:{code:'RUN_CONFLICT'}});
      current=body;workflow.reportRevision=body.revision;workflow.state=manual?'awaiting_review':'verifying';
      if(!manual)workflow.publication={submissionId:subId,runId:mode==='wrong-publication'?otherId:runId,revision:body.revision};
      if(mode==='lost')return res.destroy();
      return reply(200,{sessionId:current.sessionId,revision:current.revision});
    }
    return reply(404,{error:{code:'NOT_FOUND'}});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const extra={REVIEWMASTER_URL:`http://127.0.0.1:${server.address().port}`,AGENT_REVIEW_TOKEN:token};
  if(!manual)Object.assign(extra,{REVIEWMASTER_SESSION_ID:'fixture',REVIEWMASTER_SUBMISSION_ID:subId,REVIEWMASTER_RUN_ID:runId});
  return {calls,env:extra,workflow,submission,feedback};
}
async function iterationFixture(t,opts={}){
  const f=await fixture(t);await f.prepare();const prior=await f.read();
  await fs.writeFile(f.output,JSON.stringify({...prior,revision:2}));
  return {f,m:await workflowMock(t,prior,opts)};
}
test('health and ensure reuse a compatible running service; REVIEWMASTER_URL takes precedence',async t=>{
  const {m}=await iterationFixture(t);
  const extra={...m.env,AGENT_REVIEW_URL:'http://example.invalid:8765'};
  assert.equal(JSON.parse((await call(['health'],extra)).stdout).status,'ready');
  assert.equal(JSON.parse((await call(['ensure-server','--app-dir','/nonexistent'],extra)).stdout).service,'reviewmaster');
  assert.deepEqual(m.calls.map(c=>c.url),['/api/health','/api/health']);
});
test('ensure rejects wrong identity and auth without trying a new server',async t=>{
  const {m}=await iterationFixture(t,{health:'wrong'});
  await assert.rejects(call(['ensure-server','--app-dir','/nonexistent'],m.env),/Incompatible ReviewMaster/);
  await assert.rejects(call(['ensure-server','--app-dir','/nonexistent'],{...m.env,AGENT_REVIEW_TOKEN:'z'.repeat(32)}),/HTTP 401/);
  assert.equal(m.calls.length,2);
});
test('resume-context uses immutable snapshot, notifying verifying and publishing with exact managed headers',async t=>{
  const {f,m}=await iterationFixture(t);
  const pre=JSON.parse((await call(['resume-context','fixture',subId],m.env)).stdout);
  assert.equal(pre.expectedNextRevision,2);assert.equal(pre.submission.feedback.version,7);assert.equal(m.feedback.version,9);
  assert.equal(JSON.parse((await call(['verifying','fixture'],m.env)).stdout).state,'verifying');
  const result=JSON.parse((await publish(f,m,'--expected-feedback','7')).stdout);
  assert.equal(result.confirmed,true);assert.equal(result.workflowState,'verifying');assert.equal(result.liveFeedbackNewerThanSubmission,true);
  const put=m.calls.find(c=>c.method==='PUT');assert.equal(put.headers['x-review-submission-id'],subId);assert.equal(put.headers['x-review-run-id'],runId);
  assert.equal(m.feedback.version,9);
  const again=JSON.parse((await call(['resume-context','fixture',subId],m.env)).stdout);assert.equal(again.alreadyPublished,true);
  const idem=JSON.parse((await publish(f,m,'--expected-feedback','7')).stdout);assert.equal(idem.idempotent,true);
  assert.equal(m.calls.filter(c=>c.method==='PUT').length,1);
});
test('wrong run/session/submission and wrong feedback version fail before mutation',async t=>{
  const {f,m}=await iterationFixture(t);
  await assert.rejects(call(['resume-context','fixture',subId],{...m.env,REVIEWMASTER_RUN_ID:otherId}),/not authorized/);
  await assert.rejects(call(['resume-context','fixture',otherId],m.env),/conflicts with executor/);
  await assert.rejects(call(['resume-context','wrong',subId],m.env),/session does not match/);
  await assert.rejects(call(['verifying','fixture'],{...m.env,REVIEWMASTER_RUN_ID:otherId}),/not active/);
  await assert.rejects(publish(f,m,'--expected-feedback','9'),/immutable submission/);
  assert.equal(m.calls.filter(c=>c.method!=='GET').length,0);
});
test('manual queued repair requires exact submission and does not send run header',async t=>{
  const {f,m}=await iterationFixture(t,{manual:true});
  const pre=JSON.parse((await call(['resume-context','fixture',subId],m.env)).stdout);assert.equal(pre.alreadyPublished,false);
  await assert.rejects(publish(f,m,'--expected-feedback','9'),/explicit submission/);
  await assert.rejects(call(['verifying','fixture'],m.env),/managed run context/);
  const result=JSON.parse((await publish(f,m,'--expected-feedback','7','--submission',subId)).stdout);
  assert.equal(result.workflowState,'awaiting_review');assert.equal(m.calls.find(c=>c.method==='PUT').headers['x-review-run-id'],undefined);
});
test('manual remediation refuses an automatically managed queue',async t=>{
  const {f,m}=await iterationFixture(t,{manual:true});m.workflow.registration.autoContinue=true;
  await assert.rejects(call(['resume-context','fixture',subId],m.env),/not authorized/);
  await assert.rejects(publish(f,m,'--expected-feedback','7','--submission',subId),/non-automatic/);
  assert.equal(m.calls.filter(c=>c.method==='PUT').length,0);
});
test('approve and cancellation do not authorize a repair',async t=>{
  const a=await iterationFixture(t,{decision:'approve'});await assert.rejects(call(['resume-context','fixture',subId],a.m.env),/Only request_changes/);
  await assert.rejects(publish(a.f,a.m,'--expected-feedback','7'),/does not authorize/);
  const b=await iterationFixture(t,{cancel:true});await assert.rejects(call(['resume-context','fixture',subId],b.m.env),/not authorized/);
  await assert.rejects(publish(b.f,b.m,'--expected-feedback','7'),/no longer authorized/);
  assert.equal([...a.m.calls,...b.m.calls].filter(c=>c.method==='PUT').length,0);
});
test('lost managed response is reconciled using exact publication metadata, without duplicate PUT',async t=>{
  const {f,m}=await iterationFixture(t,{mode:'lost'});
  await assert.rejects(publish(f,m,'--expected-feedback','7'),/Publication outcome uncertain/);
  const result=JSON.parse((await publish(f,m,'--expected-feedback','7')).stdout);
  assert.equal(result.idempotent,true);assert.equal(m.calls.filter(c=>c.method==='PUT').length,1);
});
test('equal stored report with wrong run publication is not accepted as confirmed',async t=>{
  const {f,m}=await iterationFixture(t,{mode:'wrong-publication'});
  await assert.rejects(publish(f,m,'--expected-feedback','7'),/Publication outcome uncertain/);
  await assert.rejects(publish(f,m,'--expected-feedback','7'),/lacks matching run publication/);
  assert.equal(m.calls.filter(c=>c.method==='PUT').length,1);
});
