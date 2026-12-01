import { checkReceipt, createAgentService } from '../agent-service/index.mjs';
try {
  const [operation,sessionId,repo,mode]=process.argv.slice(2);
  if(!['baseline','verify','publish'].includes(operation)||!sessionId||!repo||mode!==undefined&&mode!=='--server')throw Error('Invalid arguments');
  const snapshot=mode==='--server'?await createAgentService().getSession({sessionId}):undefined;
  const result=await checkReceipt({operation,sessionId,repo,snapshot});
  console.log(JSON.stringify(result));if(!result.valid)process.exitCode=1;
} catch {console.log(JSON.stringify({valid:false,reason:'check_failed'}));process.exitCode=1;}
