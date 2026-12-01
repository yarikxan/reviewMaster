#!/usr/bin/env node
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { TOOLS, CONTRACT_VERSION } from './schemas.mjs';
import { createToolHandlers, errorResult } from './tools.mjs';

try {
  const { invoke }=await createToolHandlers();
  const pending=new Set();let stopping=false;
  const validator=new AjvJsonSchemaValidator();
  const handle=serveStdio(()=>{
    const server=new McpServer({name:'reviewmaster',version:String(CONTRACT_VERSION)+'.0.0'});
    for(const tool of TOOLS) server.registerTool(tool.name,{
      description:tool.description,
      inputSchema:fromJsonSchema(tool.inputSchema,validator),
      outputSchema:fromJsonSchema(tool.outputSchema,validator),
      annotations:{readOnlyHint:tool.sideEffects==='None',destructiveHint:false,idempotentHint:['health','ensure_server','list_sessions','get_session','get_baseline','verify_report','publish_report','get_submission','resume_context','mark_verifying'].includes(tool.name),openWorldHint:false}
    },async args=>{
      const work=Promise.resolve().then(async()=>{
        if(stopping)throw Error('Stopping');
        return {contractVersion:CONTRACT_VERSION,ok:true,result:await invoke(tool.name,args)};
      }).catch(errorResult);
      pending.add(work);
      try { const result=await work;return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result,...(!result.ok?{isError:true}:{})}; }
      finally {pending.delete(work);}
    });
    return server;
  },{onerror:()=>process.stderr.write('ReviewMaster MCP protocol error.\n')});
  const stop=async()=>{if(stopping)return;stopping=true;await Promise.allSettled([...pending]);await handle.close();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
} catch {
  process.stderr.write('ReviewMaster MCP startup failed. Check trusted workspace, artifacts and installation configuration.\n');
  process.exitCode=1;
}
