import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { TOOLS, machineContract } from '../mcp/schemas.mjs';
import { fixture, appDir } from './fixtures/mcp-fixture.mjs';
import { checkReceipt, createAgentService, fingerprint } from '../agent-service/index.mjs';
import { receiptScope, readReceipts, writeReceipt } from '../agent/implementation-review/scripts/receipts.mjs';
import { ReviewBridge } from '../bridge/bridge.mjs';

test('real stdio client initializes, discovers exact semantic tools/schemas, validates errors and exits cleanly',async t=>{
  const f=await fixture(t),c=await f.connect();
  const {tools}=await c.client.listTools();assert.deepEqual(tools.map(t=>t.name).sort(),TOOLS.map(t=>t.name).sort());assert.equal(tools.length,13);
  assert.deepEqual(JSON.parse(await fs.readFile(new URL('../schemas/mcp-tools.json',import.meta.url))),machineContract());
  for(const tool of tools){const expected=TOOLS.find(t=>t.name===tool.name);assert.deepEqual(tool.inputSchema,expected.inputSchema);assert.deepEqual(tool.outputSchema,expected.outputSchema);}
  assert.equal((await c.call('health')).status,'ready');assert.equal((await c.call('ensure_server')).status,'ready');assert.deepEqual((await c.call('list_sessions')).sessions,[]);
  const bad=await c.client.callTool({name:'get_session',arguments:{sessionId:'fixture',runId:randomUUID()}});assert.equal(bad.isError,true);
  const missing=await c.client.callTool({name:'get_session',arguments:{sessionId:'absent'}});assert.equal(missing.isError,true);assert.equal(missing.structuredContent.error.code,'NOT_FOUND');
  const ajv=new Ajv({strict:false});addFormats(ajv);for(const tool of tools){ajv.compile(tool.inputSchema);ajv.compile(tool.outputSchema);}
  await assert.rejects(c.client.callTool({name:'execute',arguments:{command:'whoami'}}));
  await c.client.close();assert.equal(c.stderr(),'');
  // Bare EOF and SIGTERM must close without protocol noise or a persistent daemon.
  for(const signal of [null,'SIGTERM']){
    const p=spawn(process.execPath,[path.join(appDir,'mcp','index.mjs')],{env:f.env,windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);const close=once(p,'close');
    if(signal){await new Promise(r=>setTimeout(r,200));p.kill(signal);}else p.stdin.end();
    await close;assert.equal(stdout,'');assert.equal(stderr,'');
  }
});

test('modern MCP protocol also serves the same contract',async t=>{const f=await fixture(t),c=await f.connect({},true);assert.equal((await c.call('health')).apiVersion,1);assert.equal((await c.client.listTools()).tools.length,13);});

test('MCP → service → REST → storage: baseline, exact evidence, publication, immutable review, managed resume, Bridge finalization',async t=>{
  const f=await fixture(t),c=await f.connect(),{reportPath,publication}=await f.initial(c);
  assert.equal(publication.confirmed,true);assert.equal(publication.workflowState,'awaiting_review');
  const saved=JSON.parse(await fs.readFile(reportPath));assert.equal(saved.requirements[0].implementation.references[0].snippet,'before');assert.equal(saved.requirements[0].implementation.references[1].snippet,'after');assert.equal(saved.requirements[0].context.references[0].snippet,'context');
  assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env,snapshot:await f.storage.workflow.snapshot('fixture')})).valid,true);
  const metadata=await c.call('get_session',{sessionId:'fixture'});assert.equal(Object.hasOwn(metadata,'report'),false);
  const full=await c.call('get_session',{sessionId:'fixture',view:'snapshot'});assert.deepEqual(JSON.parse(await fs.readFile(full.artifact.path)),await f.storage.workflow.snapshot('fixture'));
  const idem=await c.call('publish_report',{reportPath});assert.equal(idem.idempotent,true);
  await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:1,expectedFeedbackVersion:0,requirementId:'R-001',text:'Please refine behavior.'});
  const submissionId=randomUUID();await f.storage.workflow.submit('fixture',{decision:'request_changes',submissionId,expectedReportRevision:1,expectedFeedbackVersion:1});
  assert.equal((await c.call('resume_context',{sessionId:'fixture',submissionId})).expectedNextRevision,2);
  await assert.rejects(c.call('mark_verifying',{sessionId:'fixture'}));
  const reg={id:'mcp-fixture',enabled:false,maxIterations:5};await f.storage.workflow.register('fixture',reg);const job=await f.storage.workflow.claim('fixture',reg,true),runId=job.workflow.lastRun.runId;
  const managedEnv={REVIEWMASTER_SESSION_ID:'fixture',REVIEWMASTER_SUBMISSION_ID:submissionId,REVIEWMASTER_RUN_ID:runId};const m=await f.connect(managedEnv);
  const resume=await m.call('resume_context',{sessionId:'fixture',submissionId});assert.equal(resume.alreadyPublished,false);
  assert.equal((await m.call('get_submission',{sessionId:'fixture',submissionId,includeSnapshot:true})).feedbackVersion,1);
  await assert.rejects(m.call('resume_context',{sessionId:'fixture',submissionId:randomUUID()}));await assert.rejects(m.call('get_session',{sessionId:'other'}));
  await assert.rejects(m.call('create_baseline',{draftPath:path.join(f.artifacts,'baseline.json')}));
  await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:1,expectedFeedbackVersion:1,requirementId:'R-001',text:'For next review only.'});
  await fs.writeFile(path.join(f.repo,'main.txt'),'refined\n');assert.equal((await m.call('mark_verifying',{sessionId:'fixture'})).state,'verifying');
  const next=structuredClone(f.report);next.revision=2;const nextPath=path.join(f.artifacts,'next.json');await m.call('prepare_report',{draftPath:await f.write('next-draft.json',next),reportPath:nextPath});await m.call('verify_report',{reportPath:nextPath});
  const published=await m.call('publish_report',{reportPath:nextPath,expectedFeedbackVersion:1});assert.equal(published.workflowState,'verifying');assert.equal(published.liveFeedbackNewerThanSubmission,true);
  assert.equal((await m.call('resume_context',{sessionId:'fixture',submissionId})).alreadyPublished,true);
  assert.equal((await f.storage.workflow.finish('fixture',runId,{code:'OK'})).state,'awaiting_review');
  await assert.rejects(m.call('resume_context',{sessionId:'fixture',submissionId}));
  assert.equal((await f.storage.workflow.submission('fixture',submissionId)).feedback.comments.length,1);
  await fs.writeFile(path.join(f.repo,'untracked.txt'),'later edit');assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:{...f.env,...managedEnv}})).valid,false);
  assert.equal(c.stderr()+m.stderr(),'');
});

test('MCP path policy denies traversal, external inputs/outputs, arbitrary repositories, identities and junction escapes',async t=>{
  const f=await fixture(t),c=await f.connect({REVIEWMASTER_SESSION_ID:'fixture'}),outside=path.join(f.dir,'outside.json');await fs.writeFile(outside,JSON.stringify(f.baseline));
  for(const args of [{draftPath:outside},{draftPath:path.join(f.artifacts,'..','outside.json')},{draftPath:await f.write('wrong.json',{...f.baseline,sessionId:'other'})},{draftPath:await f.write('valid.json',f.baseline),workspace:f.dir}]){
    await assert.rejects(c.call('create_baseline',args));
  }
  const link=path.join(f.artifacts,'escape');await fs.symlink(f.dir,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(c.call('create_baseline',{draftPath:path.join(link,'outside.json')}));
  const huge=path.join(f.artifacts,'huge.json');await fs.writeFile(huge,' '.repeat(5*1024*1024+1));await assert.rejects(c.call('create_baseline',{draftPath:huge}));
  const r=await c.client.callTool({name:'create_baseline',arguments:{draftPath:outside}});assert.equal(JSON.stringify(r).includes(f.token),false);assert.equal(JSON.stringify(r).includes('outside.json'),false);
  await c.call('create_baseline',{draftPath:path.join(f.artifacts,'valid.json')});
  await fs.writeFile(path.join(f.repo,'.gitignore'),'private.txt\n');await fs.writeFile(path.join(f.repo,'private.txt'),'private data\n');const ignored=structuredClone(f.report);ignored.requirements[0].implementation.references=[{file:'private.txt',side:'after',startLine:1,endLine:1}];
  await assert.rejects(c.call('prepare_report',{draftPath:await f.write('ignored.json',ignored),reportPath:path.join(f.artifacts,'ignored-out.json')}));
  assert.equal(c.stderr(),'');
});

test('concurrent publications conflict, identical replay is safe, restart preserves receipts and manual repair remains supported',async t=>{
  const f=await fixture(t),c=await f.connect(),first=await f.initial(c),original=JSON.parse(await fs.readFile(first.reportPath));
  const a={...original,revision:2,title:'Version A'},b={...original,revision:2,title:'Version B'};
  const results=await Promise.allSettled([c.call('publish_report',{reportPath:await f.write('a.json',a),expectedFeedbackVersion:0}),c.call('publish_report',{reportPath:await f.write('b.json',b),expectedFeedbackVersion:0})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal((await f.storage.read('fixture')).report.revision,2);
  await c.client.close();const restarted=await f.connect();const stored=(await f.storage.read('fixture')).report;
  assert.equal((await restarted.call('publish_report',{reportPath:await f.write('replay.json',stored),expectedFeedbackVersion:0})).idempotent,true);
  await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:2,expectedFeedbackVersion:0,requirementId:'R-001',text:'Manual clarification'});const submissionId=randomUUID();await f.storage.workflow.submit('fixture',{decision:'request_changes',submissionId,expectedReportRevision:2,expectedFeedbackVersion:1});
  const next={...stored,revision:3};const result=await restarted.call('publish_report',{reportPath:await f.write('manual.json',next),submissionId,expectedFeedbackVersion:1});assert.equal(result.workflowState,'awaiting_review');
});

test('fingerprint covers staged, unstaged, untracked, branch and non-cited file contents',async t=>{
  const f=await fixture(t),a=await fingerprint(f.repo);await fs.writeFile(path.join(f.repo,'main.txt'),'new\n');const b=await fingerprint(f.repo);assert.notEqual(a.fingerprint,b.fingerprint);f.git('add','main.txt');const c=await fingerprint(f.repo);assert.notEqual(b.fingerprint,c.fingerprint);
  await fs.writeFile(path.join(f.repo,'untracked.txt'),'one');const d=await fingerprint(f.repo);await fs.writeFile(path.join(f.repo,'untracked.txt'),'two');assert.notEqual(d.fingerprint,(await fingerprint(f.repo)).fingerprint);
  const e=await fingerprint(f.repo);f.git('switch','-c','other');assert.notEqual(e.fingerprint,(await fingerprint(f.repo)).fingerprint);
  f.git('update-index','--add','--cacheinfo','120000',f.git('rev-parse','HEAD:main.txt'),'index-link');await assert.rejects(fingerprint(f.repo),/Unsupported symlink/);
});

test('concurrent receipt writes are atomic, pending/failed operations cannot masquerade as success',async t=>{
  const f=await fixture(t),scope=await receiptScope({repo:f.repo,sessionId:'fixture',env:f.env});
  await Promise.all(Array.from({length:12},(_,i)=>writeReceipt(scope,{operation:'verify',operationId:String(i),operationStatus:'pending'})));
  const records=await readReceipts(scope);assert.deepEqual(records.map(r=>r.sequence),Array.from({length:12},(_,i)=>i+1));assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env,operation:'verify'})).valid,false);
});

test('one globally installed MCP process permits only exactly allowlisted repositories and isolates their baselines/receipts',async t=>{
  const f=await fixture(t),other=path.join(f.dir,'other');await fs.mkdir(other);execFileSync('git',['-C',other,'init'],{windowsHide:true,stdio:'ignore'});
  const c=await f.connect({REVIEWMASTER_WORKSPACE:'',REVIEWMASTER_WORKSPACES:JSON.stringify([f.repo,other])});
  const firstPath=await f.write('baseline-one.json',f.baseline),secondPath=await f.write('baseline-two.json',{...f.baseline,sessionId:'second'});
  await assert.rejects(c.call('create_baseline',{draftPath:firstPath}));
  const results=await Promise.all([c.call('create_baseline',{draftPath:firstPath,workspace:f.repo}),c.call('create_baseline',{draftPath:secondPath,workspace:other})]);
  assert.notEqual(path.dirname(results[0].receiptPath),path.dirname(results[1].receiptPath));
  await assert.rejects(c.call('get_baseline',{sessionId:'fixture',workspace:other}));
  assert.equal((await c.call('get_baseline',{sessionId:'second',workspace:other})).baselineVersion,0);
});

test('MCP baseline appends retain immutable originals and use optimistic concurrency',async t=>{
  const f=await fixture(t),c=await f.connect();const original=await c.call('create_baseline',{draftPath:await f.write('baseline.json',f.baseline)}),bytes=await fs.readFile(original.baselinePath);
  const change={kind:'add_requirement',reason:'Additional user obligation',requirement:{...f.baseline.requirements[0],id:'R-002'}};
  const one=await f.write('change-one.json',change),two=await f.write('change-two.json',{...change,requirement:{...change.requirement,id:'R-003'}});
  const results=await Promise.allSettled([c.call('append_baseline',{sessionId:'fixture',changePath:one,expectedBaselineVersion:0}),c.call('append_baseline',{sessionId:'fixture',changePath:two,expectedBaselineVersion:0})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const b=await c.call('get_baseline',{sessionId:'fixture',includeSnapshot:true});assert.equal(b.baselineVersion,1);assert.equal(b.requirementCount,2);assert.deepEqual(await fs.readFile(original.baselinePath),bytes);assert.equal(JSON.parse(await fs.readFile(b.artifact.path)).requirementChanges.length,1);
  assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env,operation:'baseline'})).valid,true);
});

test('large reports and exact snapshots stay in private files without truncating requirements',async t=>{
  const f=await fixture(t),c=await f.connect();const rows=Array.from({length:100},(_,i)=>({...f.baseline.requirements[0],id:'R-'+String(i+1).padStart(3,'0')}));
  const baseline={...f.baseline,requirements:rows};await c.call('create_baseline',{draftPath:await f.write('baseline.json',baseline)});
  const report={...f.report,requirements:rows.map(({acceptanceCriteria,...r})=>({...r,implementation:{status:'implemented',summary:'Measured explanation. '.repeat(60),references:[]}}))};
  const reportPath=path.join(f.artifacts,'large.json');await c.call('prepare_report',{draftPath:await f.write('large-draft.json',report),reportPath});await c.call('publish_report',{reportPath});
  const result=await c.call('get_session',{sessionId:'fixture',view:'snapshot'});assert.equal(result.requirementCount,100);assert.ok(result.artifact.bytes>65536);assert.ok(JSON.stringify(result).length<4096);assert.equal(JSON.parse(await fs.readFile(result.artifact.path)).report.requirements.length,100);
});

test('real Bridge controller checks MCP receipt after executor completion and rejects HTTP-only publication',async t=>{
  for(const integration of ['mcp','direct-http']){
    const f=await fixture(t),c=await f.connect();await f.initial(c);await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:1,expectedFeedbackVersion:0,requirementId:'R-001',text:'Refine'});const submissionId=randomUUID();await f.storage.workflow.submit('fixture',{decision:'request_changes',submissionId,expectedReportRevision:1,expectedFeedbackVersion:1});
    const reg={id:'fixture',sessionId:'fixture',threadId:randomUUID(),workspace:f.repo,enabled:false,maxIterations:3};
    const bridge=await new ReviewBridge({storage:f.storage,config:{controlDir:path.join(f.dir,'control'),integrationMode:'mcp',registrations:[reg]},executor:{execute:async job=>{
      const runId=job.workflow.lastRun.runId;
      if(integration==='direct-http'){await f.storage.publishReport('fixture',{...(await f.storage.read('fixture')).report,revision:2},{submissionId,runId});return {code:'OK'};}
      const m=await f.connect({REVIEWMASTER_SESSION_ID:'fixture',REVIEWMASTER_SUBMISSION_ID:submissionId,REVIEWMASTER_RUN_ID:runId,REVIEWMASTER_TASK_ID:'fixture',REVIEWMASTER_THREAD_ID:reg.threadId,REVIEWMASTER_TURN_ID:''});await m.call('resume_context',{sessionId:'fixture',submissionId});await m.call('mark_verifying',{sessionId:'fixture'});
      const reportPath=path.join(f.artifacts,'bridge-next.json');await m.call('prepare_report',{draftPath:await f.write('bridge-draft.json',{...f.report,revision:2}),reportPath});await m.call('publish_report',{reportPath,expectedFeedbackVersion:1});assert.equal((await f.storage.workflow.snapshot('fixture')).workflow.state,'verifying');return {code:'OK'};
    }}}).open();
    try {await bridge.register();const result=await bridge.tick({sessionId:'fixture',submissionId});assert.equal(result.workflow.state,integration==='mcp'?'awaiting_review':'failed');assert.equal(result.workflow.lastRun.code,integration==='mcp'?'OK':'MCP_HANDOFF_UNCONFIRMED');}
    finally {await bridge.close();}
  }
});
