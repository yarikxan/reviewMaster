// Local, append-only requirements baseline. Not part of ReviewMaster Report v1.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { readPrivateFile } from './files.mjs';
import { noLinks } from './fingerprint.mjs';

const MAX=5*1024*1024, MAX_GIT=16*1024*1024;
const idPattern=/^[a-z0-9][a-z0-9_-]{0,63}$/;
const reqPattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const hashPattern=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sourceKinds=['user_story','user_request','agent_discovered','mr_review','human_review'];
const fail=m=>{throw new Error(m);};
const object=o=>!!o&&typeof o==='object'&&!Array.isArray(o);
const own=(o,k)=>Object.hasOwn(o,k);
function shape(o,required,optional=[]){
  if(!object(o)||required.some(k=>!own(o,k))||Object.keys(o).some(k=>![...required,...optional].includes(k))) fail('Invalid baseline object fields');
}
function str(s,max=20000,empty=false){if(typeof s!=='string'||(!empty&&!/\S/u.test(s))||[...s].length>max)fail('Invalid baseline text');}
function strings(a){if(!Array.isArray(a)||a.length>200)fail('Invalid baseline text array');for(const s of a)str(s);}
function id(s){if(typeof s!=='string'||!idPattern.test(s))fail('Invalid baseline sessionId');return s;}
function source(s){shape(s,['kind'],['reference','originalText']);if(!sourceKinds.includes(s.kind))fail('Invalid baseline source kind');if(own(s,'reference'))str(s.reference,2000,true);if(own(s,'originalText'))str(s.originalText,20000,true);}
function requirement(r){shape(r,['id','title','description','source','acceptanceCriteria']);if(typeof r.id!=='string'||!reqPattern.test(r.id))fail('Invalid baseline requirement ID');str(r.title,200);str(r.description);source(r.source);strings(r.acceptanceCriteria);if(!r.acceptanceCriteria.length)fail('Baseline requirement needs acceptance criteria');}
function validateDraft(b){
  shape(b,['schemaVersion','sessionId','captureMode','task','requirements','constraints','assumptions','openQuestions'],['baseCommit','captureNote']);
  if(b.schemaVersion!==1||!['pre_implementation','retrospective'].includes(b.captureMode))fail('Invalid baseline version or captureMode');
  id(b.sessionId);shape(b.task,['title','originalText']);str(b.task.title,200);str(b.task.originalText);
  if(own(b,'baseCommit')&&(typeof b.baseCommit!=='string'||!hashPattern.test(b.baseCommit)))fail('Baseline baseCommit must be a full resolved hash');
  if(b.captureMode==='retrospective'&&!own(b,'captureNote'))fail('Retrospective baseline requires captureNote');
  if(own(b,'captureNote'))str(b.captureNote);
  if(!Array.isArray(b.requirements)||b.requirements.length<1||b.requirements.length>200)fail('Invalid baseline requirements count');
  const ids=new Set();for(const r of b.requirements){requirement(r);if(ids.has(r.id))fail('Duplicate baseline requirement ID');ids.add(r.id);}
  for(const k of ['constraints','assumptions','openQuestions'])strings(b[k]);
}
function git(repo,...args){return execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-C',repo,...args],{stdio:['ignore','pipe','pipe'],maxBuffer:MAX_GIT,windowsHide:true});}
async function repoRoot(repo){const root=git(repo,'rev-parse','--show-toplevel').toString().trim();return fs.realpath(root);}
function maybeGit(repo,...args){try{return git(repo,...args).toString().trim();}catch(e){if(e.status===1||e.status===128)return null;throw e;}}
function gitState(repo,base,mode){
  const head=maybeGit(repo,'rev-parse','--verify','HEAD');const branch=maybeGit(repo,'symbolic-ref','--quiet','--short','HEAD');
  if(base&&git(repo,'rev-parse','--verify',`${base}^{commit}`).toString().trim()!==base)fail('Baseline baseCommit is not a resolved commit');
  const raw=git(repo,'status','--porcelain=v1','-z','--untracked-files=all','--no-renames');
  const records=new TextDecoder('utf-8',{fatal:true}).decode(raw).split('\0').filter(Boolean);
  const changes=records.map(s=>({status:s.slice(0,2),file:s.slice(3)}));
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const common=['--no-ext-diff','--no-textconv','--binary','--no-renames'];
  return {branch,initialHead:head,baseCommit:base??(mode==='pre_implementation'?head:null),workingTreeDirty:!!records.length,initialChanges:changes,stagedDiffSha256:digest(git(repo,'diff','--cached',...common)),unstagedDiffSha256:digest(git(repo,'diff',...common))};
}
function inside(root,target){const rel=path.relative(root,target);return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}
async function directory(p,create){
  if(create)await fs.mkdir(p,{recursive:true,mode:0o700});
  const st=await fs.lstat(p);if(!st.isDirectory()||st.isSymbolicLink())fail('Unsafe baseline directory');return fs.realpath(p);
}
async function locate(repo,session,create=false,options={}){
  const root=await repoRoot(repo);
  const data=path.resolve(options.dataDir||process.env.AGENT_REVIEW_DATA_DIR||path.join(os.homedir(),'.agent-review'));
  if(inside(root,data))fail('Baseline data directory must be outside reviewed repository');
  // Resolve the nearest existing ancestor before creating anything; reject symlink escape into repo.
  let ancestor=data;while(true){try{await fs.lstat(ancestor);break;}catch(e){if(e.code!=='ENOENT')throw e;const parent=path.dirname(ancestor);if(parent===ancestor)throw e;ancestor=parent;}}
  await noLinks(ancestor);
  const projected=path.resolve(await fs.realpath(ancestor),path.relative(ancestor,data));
  if(inside(root,projected))fail('Baseline data directory resolves inside reviewed repository');
  const base=await directory(data,create);
  const baselines=await directory(path.join(base,'baselines'),create);
  const dir=await directory(path.join(baselines,`baseline-${id(session)}`),create);
  if(inside(root,dir)||!inside(base,dir))fail('Unsafe baseline storage location');
  return {root,dir};
}
async function read(p){const st=await fs.lstat(p);if(!st.isFile()||st.isSymbolicLink()||st.size>MAX)fail('Invalid baseline file');const bytes=await readPrivateFile(p,MAX);return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
function serialize(o){const s=JSON.stringify(o,null,2)+'\n';if(Buffer.byteLength(s)>MAX)fail('Baseline exceeds 5 MiB');return s;}
// Publish a fully written file without replacing an existing target. A concurrent writer loses with EEXIST.
export async function writeOnce(p,o){
  await noLinks(path.dirname(p));
  const bytes=serialize(o), tmp=path.join(path.dirname(p),`.tmp-${randomUUID()}`);
  try{const h=await fs.open(tmp,'wx',0o600);try{await h.writeFile(bytes,'utf8');await h.sync();}finally{await h.close();}await fs.link(tmp,p);}finally{await fs.rm(tmp,{force:true});}
}
function effective(b,events){
  const map=new Map(b.requirements.map(r=>[r.id,r])),dispositions={};
  for(const e of events){
    const {change:c}=e;
    if(c.kind==='add_requirement'){if(map.has(c.requirement.id))fail('Duplicate baseline requirement ID');map.set(c.requirement.id,c.requirement);}
    else{if(!map.has(c.requirementId))fail('Unknown baseline requirement ID');if(c.kind==='change_requirement'){map.set(c.requirementId,c.requirement);delete dispositions[c.requirementId];}else Object.defineProperty(dispositions,c.requirementId,{value:{status:c.disposition,reason:c.reason},enumerable:true,configurable:true,writable:true});}
  }
  if(map.size>200)fail('Baseline exceeds 200 requirements');
  return {effectiveRequirements:[...map.values()],dispositions};
}
function validateChange(c){
  if(c?.kind==='add_requirement'){
    shape(c,['kind','requirement','reason']);requirement(c.requirement);str(c.reason);return;
  }
  if(c?.kind==='change_requirement'){
    shape(c,['kind','requirementId','requirement','reason','authorization']);requirement(c.requirement);if(c.requirement.id!==c.requirementId)fail('Requirement ID must remain stable');
  }else if(c?.kind==='set_disposition'){
    shape(c,['kind','requirementId','disposition','reason','authorization']);if(!['deferred','superseded','active'].includes(c.disposition))fail('Invalid baseline disposition');
  }else fail('Invalid baseline change kind');
  if(typeof c.requirementId!=='string'||!reqPattern.test(c.requirementId))fail('Invalid baseline requirement ID');
  str(c.reason);source(c.authorization);if(!['user_request','user_story','mr_review','human_review'].includes(c.authorization.kind)||!c.authorization.originalText?.trim())fail('Baseline scope change requires explicit human authorization text');
}
async function load(loc,session){
  const b=await read(path.join(loc.dir,'baseline.json'));
  const {repositoryRoot,capturedAt,git:g,...draft}=b;validateDraft(draft);
  if(b.sessionId!==session||repositoryRoot!==loc.root||!Number.isFinite(Date.parse(capturedAt))||!object(g))fail('Baseline repository/session mismatch or invalid metadata');
  const names=(await fs.readdir(loc.dir)).filter(n=>/^change-\d+\.json$/.test(n)).sort();
  if(names.length>1000)fail('Too many baseline changes');
  const events=[];
  for(const name of names){const seq=events.length+1;if(name!==changeName(seq))fail('Invalid baseline change sequence');const e=await read(path.join(loc.dir,name));shape(e,['sequence','recordedAt','change']);if(e.sequence!==seq||!Number.isFinite(Date.parse(e.recordedAt)))fail('Invalid baseline change metadata');validateChange(e.change);events.push(e);}
  const result={...b,baselineVersion:events.length,requirementChanges:events,...effective(b,events)};serialize(result);return result;
}
const changeName=n=>`change-${String(n).padStart(6,'0')}.json`;
export async function createBaseline(input,repo,options={}){
  const b=typeof input==='string'?await read(input):structuredClone(input);validateDraft(b);const loc=await locate(repo,b.sessionId,true,options);
  const stored={...b,repositoryRoot:loc.root,capturedAt:new Date().toISOString(),git:gitState(loc.root,b.baseCommit,b.captureMode)};
  await writeOnce(path.join(loc.dir,'baseline.json'),stored);
  return {baselinePath:path.join(loc.dir,'baseline.json'),sessionId:b.sessionId,captureMode:b.captureMode,baselineVersion:0};
}
export async function getBaseline(session,repo,options={}){return load(await locate(repo,session,false,options),session);}
export async function appendBaseline(session,input,repo,expected,options={}){
  if(!/^\d+$/.test(expected??'')||!Number.isSafeInteger(Number(expected)))fail('--expected-baseline is required');
  const loc=await locate(repo,session,false,options), b=await load(loc,session);
  if(b.baselineVersion!==Number(expected))fail('Baseline version conflict: reread before appending');
  const change=typeof input==='string'?await read(input):structuredClone(input);validateChange(change);
  const event={sequence:b.baselineVersion+1,recordedAt:new Date().toISOString(),change};
  if(event.sequence>1000)fail('Too many baseline changes');
  const events=[...b.requirementChanges,event];serialize({...b,baselineVersion:event.sequence,requirementChanges:events,...effective(b,events)});
  await writeOnce(path.join(loc.dir,changeName(event.sequence)),event);
  return {sessionId:session,baselineVersion:event.sequence};
}
export async function checkReportBaseline(report,repo,options={}){
  let b;
  try{b=await getBaseline(report.sessionId,repo,options);}catch(e){if(e.code==='ENOENT'){
    // A missing root/session is legacy compatibility; a missing baseline in an existing session directory is corruption.
    try{await locate(repo,report.sessionId,false,options);}catch(err){if(err.code==='ENOENT'){if(options.requireBaseline)fail('Persisted baseline is required');(options.warn??(s=>process.stderr.write(s)))('Warning: no persisted baseline; reconstruct retrospectively before publishing with this skill.\n');return;}throw err;}
    fail('Baseline storage incomplete; do not bypass it');
  }throw e;}
  const rows=new Map(report.requirements.map(r=>[r.id,r]));
  for(const r of b.effectiveRequirements){const actual=rows.get(r.id);if(!actual)fail(`Report omits baseline requirement: ${r.id}`);for(const k of ['title','description','source'])if(!isDeepStrictEqual(actual[k],r[k]))fail(`Report changes baseline requirement ${r.id}: ${k}; record an authorized amendment first`);rows.delete(r.id);}
  if(rows.size)fail('Report contains requirements not recorded in baseline; append them first');
  if(b.git.baseCommit&&report.git?.baseCommit!==b.git.baseCommit)fail('Report comparison base differs from recorded baseline');
}
