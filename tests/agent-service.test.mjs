import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fixture } from './fixtures/mcp-fixture.mjs';
import { createAgentService, checkReceipt, receiptScope, readReceipts } from '../agent-service/index.mjs';
import { writeReceipt } from '../agent/implementation-review/scripts/receipts.mjs';

test('ordinary feedback precondition is enforced under server lock after client preflight; legacy REST stays compatible',async t=>{
  const f=await fixture(t),c=await f.connect(),{reportPath}=await f.initial(c),next={...JSON.parse(await fs.readFile(reportPath)),revision:2};
  const input=await f.write('next.json',next);let puts=0;
  const service=createAgentService({env:f.env,requireBaseline:true,fetchRequest:async(url,options)=>{
    if(options.method==='PUT') {puts++;await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:1,expectedFeedbackVersion:0,requirementId:'R-001',text:'Concurrent human review'});}
    return fetch(url,options);
  }});
  await assert.rejects(service.publishReport({reportPath:input,repo:f.repo,expectedFeedbackVersion:0}),e=>e.code==='FEEDBACK_CONFLICT');
  assert.equal(puts,1);assert.equal((await f.storage.read('fixture')).report.revision,1);
  const res=await fetch(f.env.REVIEWMASTER_URL+'/api/sessions/fixture/report',{method:'PUT',headers:{Authorization:`Bearer ${f.token}`,'Content-Type':'application/json','X-Review-Expected-Feedback-Version':'-1'},body:JSON.stringify(next)});assert.equal(res.status,400);
  assert.equal((await f.storage.publishReport('fixture',next)).revision,2);
  assert.equal((await f.storage.publishReport('fixture',next,{expectedFeedbackVersion:0})).revision,2);
});

test('lost response records uncertainty; exact retry reconciles without another PUT and persists across service restart',async t=>{
  const f=await fixture(t),c=await f.connect();await c.call('create_baseline',{draftPath:await f.write('baseline.json',f.baseline)});const reportPath=path.join(f.artifacts,'report.json');await c.call('prepare_report',{draftPath:await f.write('draft.json',f.report),reportPath});
  let puts=0;const service=createAgentService({env:f.env,requireBaseline:true,fetchRequest:async(url,options)=>{const response=await fetch(url,options);if(options.method==='PUT'){puts++;throw Error('response lost');}return response;}});
  await assert.rejects(service.publishReport({reportPath,repo:f.repo}),e=>e.code==='PUBLICATION_UNCERTAIN'&&e.details.operationStatus==='uncertain');
  assert.equal((await f.storage.read('fixture')).report.revision,1);assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env})).valid,false);
  const recovered=await createAgentService({env:f.env,requireBaseline:true}).publishReport({reportPath,repo:f.repo});assert.equal(recovered.idempotent,true);assert.equal(puts,1);
  assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env,snapshot:await f.storage.workflow.snapshot('fixture')})).valid,true);
});

test('Git mutation during publication or receipt writing leaves serverConfirmed distinct from successful handoff',async t=>{
  for(const phase of ['put','receipt']){
    const f=await fixture(t),c=await f.connect();await c.call('create_baseline',{draftPath:await f.write('baseline.json',f.baseline)});const reportPath=path.join(f.artifacts,'report.json');await c.call('prepare_report',{draftPath:await f.write('draft.json',f.report),reportPath});
    const mutate=()=>fs.writeFile(path.join(f.repo,'uncited.txt'),'concurrent edit');
    const service=createAgentService({env:f.env,requireBaseline:true,fetchRequest:async(url,options)=>{const response=await fetch(url,options);if(phase==='put'&&options.method==='PUT')await mutate();return response;},writeReceipt:async(scope,fields)=>{const value=await writeReceipt(scope,fields);if(phase==='receipt'&&fields.operation==='publish'&&fields.operationStatus==='succeeded')await mutate();return value;}});
    await assert.rejects(service.publishReport({reportPath,repo:f.repo}),e=>e.details.operationStatus==='uncertain'&&e.details.serverConfirmed===true);
    assert.equal((await f.storage.read('fixture')).report.revision,1);assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env})).valid,false);
  }
});

test('receipt failure after server confirmation never returns success',async t=>{
  const f=await fixture(t),c=await f.connect();await c.call('create_baseline',{draftPath:await f.write('baseline.json',f.baseline)});const reportPath=path.join(f.artifacts,'report.json');await c.call('prepare_report',{draftPath:await f.write('draft.json',f.report),reportPath});
  const service=createAgentService({env:f.env,requireBaseline:true,writeReceipt:async(scope,fields)=>{if(fields.operation==='publish'&&fields.operationStatus!=='pending')throw Error('disk failure: private contents must not escape');return writeReceipt(scope,fields);}});
  await assert.rejects(service.publishReport({reportPath,repo:f.repo}),e=>e.code==='RECEIPT_WRITE_FAILED'&&e.details.serverConfirmed===true);
  const records=await readReceipts(await receiptScope({repo:f.repo,sessionId:'fixture',env:f.env}));assert.equal(records.at(-1).operationStatus,'pending');
  assert.equal((await f.storage.read('fixture')).report.revision,1);assert.equal((await checkReceipt({repo:f.repo,sessionId:'fixture',env:f.env})).valid,false);
});

test('managed cancellation between preflight and PUT/status is rejected inside the server critical section',async t=>{
  const f=await fixture(t),c=await f.connect(),{reportPath}=await f.initial(c);
  await f.storage.mutateFeedback('fixture','comment',{expectedReportRevision:1,expectedFeedbackVersion:0,requirementId:'R-001',text:'Repair'});const submissionId=randomUUID();await f.storage.workflow.submit('fixture',{decision:'request_changes',submissionId,expectedReportRevision:1,expectedFeedbackVersion:1});const reg={id:'fixture',enabled:false,maxIterations:3};await f.storage.workflow.register('fixture',reg);const job=await f.storage.workflow.claim('fixture',reg,true),runId=job.workflow.lastRun.runId;
  const report={...JSON.parse(await fs.readFile(reportPath)),revision:2};const env={...f.env,REVIEWMASTER_SESSION_ID:'fixture',REVIEWMASTER_SUBMISSION_ID:submissionId,REVIEWMASTER_RUN_ID:runId};
  const service=createAgentService({env,requireBaseline:true,fetchRequest:async(url,options)=>{
    if(options.method==='PUT'){const {workflow}=await f.storage.workflow.snapshot('fixture');await f.storage.workflow.action('fixture',{action:'cancel',expectedWorkflowVersion:workflow.version});}
    return fetch(url,options);
  }});
  await assert.rejects(service.publishReport({reportPath:await f.write('next.json',report),repo:f.repo,expectedFeedbackVersion:1}),e=>e.code==='RUN_CANCELLED');
  await assert.rejects(f.storage.workflow.status('fixture',{phase:'verifying',runId,submissionId}),e=>e.code==='RUN_CONFLICT');
  assert.equal((await f.storage.read('fixture')).report.revision,1);
});

test('offline server and unavailable LAN never start a second local instance',async t=>{
  const f=await fixture(t);let calls=0;
  const service=createAgentService({env:{...f.env,REVIEWMASTER_URL:'http://192.168.10.2:8765'},fetchRequest:async()=>{calls++;throw Object.assign(Error('fetch failed'),{cause:{code:'ECONNREFUSED'}});}});
  await assert.rejects(service.ensureServer({appDir:f.env.AGENT_REVIEW_APP_DIR}),/loopback/);assert.equal(calls,1);
});

test('evidence expansion is bounded before a large prepared document can be written',async t=>{
  const f=await fixture(t);await fs.writeFile(path.join(f.repo,'large.txt'),'x'.repeat(30000)+'\n');
  const report={...f.report,requirements:Array.from({length:6},(_,i)=>({...f.report.requirements[0],id:'R-'+i,implementation:{status:'implemented',summary:'Bounded evidence',references:Array.from({length:30},()=>({file:'large.txt',side:'after',startLine:1,endLine:1}))}}))};
  const output=path.join(f.artifacts,'oversized-output.json');const service=createAgentService({env:f.env});
  await assert.rejects(service.prepareReport({draftPath:await f.write('oversized-draft.json',report),reportPath:output,repo:f.repo}),/exceeds 5 MiB/);
  await assert.rejects(fs.stat(output),{code:'ENOENT'});
});
