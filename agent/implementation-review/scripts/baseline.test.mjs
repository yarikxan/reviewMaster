import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const cli=fileURLToPath(new URL('./review.mjs',import.meta.url));
const run=promisify(execFile);
const requirement={id:'R-001',title:'Behavior',description:'Original behavior',source:{kind:'user_request',originalText:'Original behavior'},acceptanceCriteria:['Observable behavior']};
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'review-baseline-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const repo=path.join(dir,'repo'),data=path.join(dir,'data');await fs.mkdir(repo);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
  git('init');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
  const file=path.join(repo,'source.js');await fs.writeFile(file,'original\n');git('add','.');git('commit','-m','base');const head=git('rev-parse','HEAD');
  await fs.writeFile(file,'staged\n');git('add','source.js');await fs.writeFile(file,'dirty\n');await fs.writeFile(path.join(repo,'new.js'),'untracked\n');
  const env={...process.env,AGENT_REVIEW_DATA_DIR:data};for(const k of Object.keys(env))if(k!=='AGENT_REVIEW_DATA_DIR'&&(k.startsWith('AGENT_REVIEW_')||k.startsWith('REVIEWMASTER_')))delete env[k];
  const call=(args,extra={})=>run(process.execPath,[cli,...args],{env:{...env,...extra},maxBuffer:12*1024*1024});
  const draft={schemaVersion:1,sessionId:'fixture',captureMode:'pre_implementation',task:{title:'Task',originalText:'Original behavior'},requirements:[structuredClone(requirement)],constraints:[],assumptions:[],openQuestions:[]};
  const input=path.join(dir,'input.json'),change=path.join(dir,'change.json'),report=path.join(dir,'report.json'),output=path.join(dir,'prepared.json');
  const baseFile=path.join(data,'baselines','baseline-fixture','baseline.json');
  const write=(p,o)=>fs.writeFile(p,JSON.stringify(o));
  const create=async()=>{await write(input,draft);return JSON.parse((await call(['baseline-create',input,'--repo',repo])).stdout);};
  const get=async()=>JSON.parse((await call(['baseline-get','fixture','--repo',repo])).stdout);
  const append=async(c,version=0)=>{await write(change,c);return call(['baseline-append','fixture',change,'--repo',repo,'--expected-baseline',String(version)]);};
  const row=({acceptanceCriteria,...r})=>({...r,implementation:{status:'missing',summary:'Not implemented',references:[]}});
  const reportDraft={schemaVersion:1,sessionId:'fixture',revision:1,title:'Task',git:{baseCommit:head},requirements:[row(requirement)]};
  const prepare=async()=>{await write(report,reportDraft);return call(['prepare',report,'--repo',repo,'--out',output]);};
  return {dir,repo,data,head,draft,input,baseFile,create,get,append,call,write,change,reportDraft,prepare,row,output};
}
const additional={...requirement,id:'R-002',title:'Edge case',source:{kind:'agent_discovered'}};
const addition={kind:'add_requirement',requirement:additional,reason:'Necessary for R-001'};
const authorization={kind:'user_request',originalText:'Change the original requirement'};
test('capture actual Git state before edits, recover immutable snapshot after edits and reject overwrite',async t=>{
  const f=await fixture(t);const saved=await f.create();assert.equal(saved.baselineVersion,0);const bytes=await fs.readFile(f.baseFile);const b=await f.get();
  assert.equal(b.git.initialHead,f.head);assert.equal(b.git.baseCommit,f.head);assert.equal(b.git.workingTreeDirty,true);
  assert.deepEqual(b.git.initialChanges,[{status:'MM',file:'source.js'},{status:'??',file:'new.js'}]);assert.match(b.git.stagedDiffSha256,/^[a-f0-9]{64}$/);
  await fs.writeFile(path.join(f.repo,'source.js'),'later\n');assert.deepEqual((await f.get()).git,b.git);
  await assert.rejects(f.create(),/EEXIST/);assert.deepEqual(await fs.readFile(f.baseFile),bytes);
});
test('append discovery and authorized change/disposition preserve original bytes and ID',async t=>{
  const f=await fixture(t);await f.create();const bytes=await fs.readFile(f.baseFile);
  await f.append(addition);await assert.rejects(f.append(addition,0),/version conflict/);await assert.rejects(f.append(addition,1),/Duplicate/);
  const changed={...requirement,description:'Revised behavior',source:authorization};
  await assert.rejects(f.append({kind:'change_requirement',requirementId:'R-001',requirement:changed,reason:'Scope',authorization:{kind:'agent_discovered',originalText:'agent wants this'}},1),/human authorization/);
  await f.append({kind:'change_requirement',requirementId:'R-001',requirement:changed,reason:'Explicit change',authorization},1);
  await f.append({kind:'set_disposition',requirementId:'R-002',disposition:'deferred',reason:'User deferred',authorization},2);
  const b=await f.get();assert.equal(b.baselineVersion,3);assert.deepEqual(b.requirements,[requirement]);assert.deepEqual(b.effectiveRequirements,[changed,additional]);assert.equal(b.dispositions['R-002'].status,'deferred');assert.deepEqual(await fs.readFile(f.baseFile),bytes);
});
test('concurrent appends from same version cannot overwrite each other',async t=>{
  const f=await fixture(t);await f.create();await f.write(f.change,addition);const args=['baseline-append','fixture',f.change,'--repo',f.repo,'--expected-baseline','0'];const results=await Promise.allSettled([f.call(args),f.call(args)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal((await f.get()).baselineVersion,1);
});
test('report preparation rejects missing, rewritten, extra requirements or changed comparison base',async t=>{
  const f=await fixture(t);await f.create();await f.append(addition);
  await assert.rejects(f.prepare(),/omits baseline requirement: R-002/);
  f.reportDraft.requirements.push(f.row(additional));f.reportDraft.requirements[0].description='Weaker';await assert.rejects(f.prepare(),/changes baseline requirement R-001: description/);
  f.reportDraft.requirements[0]=f.row(requirement);f.reportDraft.requirements.push(f.row({...additional,id:'R-003'}));await assert.rejects(f.prepare(),/not recorded/);f.reportDraft.requirements.pop();
  delete f.reportDraft.git.baseCommit;await assert.rejects(f.prepare(),/comparison base differs/);f.reportDraft.git.baseCommit=f.head;
  await f.prepare();await f.call(['verify',f.output,'--repo',f.repo]);
  await f.append({kind:'add_requirement',reason:'new',requirement:{...additional,id:'R-003'}},1);
  await assert.rejects(f.call(['verify',f.output,'--repo',f.repo]),/omits baseline requirement: R-003/);
});
test('retrospective capture requires disclosure and never guesses original base',async t=>{
  const f=await fixture(t);f.draft.captureMode='retrospective';await assert.rejects(f.create(),/requires captureNote/);f.draft.captureNote='Original user story recovered after edits';await f.create();const b=await f.get();assert.equal(b.captureMode,'retrospective');assert.equal(b.git.baseCommit,null);assert.equal(b.git.initialHead,f.head);
});
test('reject invalid IDs, in-repo storage and cross-repository recovery',async t=>{
  const f=await fixture(t);f.draft.sessionId='../fixture';await assert.rejects(f.create(),/Invalid baseline sessionId/);f.draft.sessionId='fixture';await f.write(f.input,f.draft);
  await assert.rejects(f.call(['baseline-create',f.input,'--repo',f.repo],{AGENT_REVIEW_DATA_DIR:path.join(f.repo,'private')}),/outside reviewed repository/);await f.create();
  const other=path.join(f.dir,'other');await fs.mkdir(other);execFileSync('git',['-C',other,'init'],{stdio:'ignore'});await assert.rejects(f.call(['baseline-get','fixture','--repo',other]),/repository\/session mismatch/);
});
test('incomplete baseline directory blocks legacy compatibility fallback',async t=>{
  const f=await fixture(t);await f.create();await fs.unlink(f.baseFile);await assert.rejects(f.prepare(),/Baseline storage incomplete/);
});
