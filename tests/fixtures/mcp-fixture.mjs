import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Storage } from '../../server/storage.mjs';
import { createReviewServer, closeReviewServer } from '../../server/api.mjs';

export const appDir=fileURLToPath(new URL('../../',import.meta.url));
export async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(tmpdir(),'reviewmaster-mcp-'));
  const repo=path.join(dir,'repo'),artifacts=path.join(dir,'artifacts'),data=path.join(dir,'data');
  await fs.mkdir(repo);await fs.mkdir(artifacts);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{windowsHide:true,stdio:['ignore','pipe','pipe']}).toString().trim();
  git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','core.autocrlf','false');
  await fs.writeFile(path.join(repo,'main.txt'),'before\n');await fs.writeFile(path.join(repo,'support.txt'),'context\n');git('add','.');git('commit','-m','base');const base=git('rev-parse','HEAD');
  const storage=await new Storage(data).init(),token='mcp-test-secret-'.padEnd(40,'x');
  const server=createReviewServer({storage,token,logger:{error(){}}});server.listen(0,'127.0.0.1');await once(server,'listening');
  const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('AGENT_REVIEW_')||key.startsWith('REVIEWMASTER_'))delete env[key];
  Object.assign(env,{REVIEWMASTER_WORKSPACE:repo,REVIEWMASTER_ARTIFACT_DIR:artifacts,AGENT_REVIEW_DATA_DIR:data,AGENT_REVIEW_TOKEN:token,REVIEWMASTER_URL:`http://127.0.0.1:${server.address().port}`,AGENT_REVIEW_APP_DIR:appDir,REVIEWMASTER_TASK_ID:'fixture-task'});
  const clients=[];
  const connect=async(extra={},modern=false)=>{
    const transport=new StdioClientTransport({command:process.execPath,args:[path.join(appDir,'mcp','index.mjs')],env:{...env,...extra},stderr:'pipe'});
    let stderr='';transport.stderr?.on('data',b=>{stderr+=b;});
    const client=new Client({name:'reviewmaster-contract-test',version:'1.0.0'},modern?{versionNegotiation:{mode:{pin:'2026-07-28'}}}:{});
    await client.connect(transport);clients.push(client);
    return {client,transport,stderr:()=>stderr,call:async(name,args={})=>{
      const result=await client.callTool({name,arguments:args});
      if(result.isError)throw Object.assign(Error(JSON.stringify(result)),{result});
      return result.structuredContent.result;
    }};
  };
  t.after(async()=>{for(const client of clients)await client.close();await closeReviewServer(server,storage);await fs.rm(dir,{recursive:true,force:true});});
  const requirement={id:'R-001',title:'Behavior',description:'Use updated behavior',source:{kind:'user_request',originalText:'Use updated behavior'}};
  const baseline={schemaVersion:1,sessionId:'fixture',captureMode:'pre_implementation',task:{title:'Fixture',originalText:'Use updated behavior'},requirements:[{...requirement,acceptanceCriteria:['Actual implementation has expected behavior']}],constraints:[],assumptions:[],openQuestions:[]};
  const report={schemaVersion:1,sessionId:'fixture',revision:1,title:'Fixture',git:{baseCommit:base},requirements:[{...requirement,implementation:{status:'implemented',summary:'Updated behavior',references:[{file:'main.txt',side:'before',startLine:1,endLine:1},{file:'main.txt',side:'after',startLine:1,endLine:1}]},context:{summary:'Existing context',references:[{file:'support.txt',startLine:1,endLine:1}]}}]};
  const write=async(name,value)=>{const file=path.join(artifacts,name);await fs.writeFile(file,JSON.stringify(value));return file;};
  const initial=async c=>{
    await c.call('create_baseline',{draftPath:await write('baseline.json',baseline)});
    await fs.writeFile(path.join(repo,'main.txt'),'after\n');
    const reportPath=path.join(artifacts,'report.json');
    await c.call('prepare_report',{draftPath:await write('draft.json',report),reportPath});
    await c.call('verify_report',{reportPath});
    return {reportPath,publication:await c.call('publish_report',{reportPath})};
  };
  return {dir,repo,artifacts,data,storage,server,env,token,git,write,baseline,report,connect,initial};
}
