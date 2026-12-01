#!/usr/bin/env node
import { createAgentService } from './service.mjs';
const own=(o,k)=>Object.hasOwn(o,k);
const die=message=>{throw new Error(message);};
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

const service=createAgentService({warn:s=>process.stderr.write(s)});
Promise.resolve().then(()=>service.runCliOperation(parseArgs(process.argv.slice(2)))).then(o=>console.log(JSON.stringify(o,null,2))).catch(e=>{ const secret=process.env.AGENT_REVIEW_TOKEN; const msg=String(e.message||'Operation failed');console.error(secret?msg.split(secret).join('[redacted]'):msg);process.exitCode=1; });
