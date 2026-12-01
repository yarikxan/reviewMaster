import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTool, decide } from './policy.mjs';
const edit = {hook_event_name:'PreToolUse',tool_name:'apply_patch'};
const stop = {hook_event_name:'Stop'};
const defaults = {required:true,mode:'enforce',identityScope:'turn'};
test('read-only/exempt and disabled tasks never block',()=>{
  assert.equal(decide({...defaults,event:edit,required:false}).action,'allow');
  assert.equal(decide({...defaults,event:stop,mode:'off'}).action,'allow');
});
test('only recognized edit tool triggers baseline gate',()=>{
  assert.equal(classifyTool({tool_name:'mcp__reviewmaster__create_baseline'}),'other');
  assert.equal(classifyTool({tool_name:'shell_command'}),'other');
  assert.equal(decide({...defaults,event:edit,baseline:false}).action,'deny');
  assert.equal(decide({...defaults,event:edit,baseline:true,resume:false}).action,'deny');
  assert.equal(decide({...defaults,event:edit,baseline:true,resume:true}).action,'allow');
});
test('missing exact turn identity and warning mode never enforce',()=>{
  assert.equal(decide({...defaults,event:edit,identityScope:'session-worktree'}).action,'warn');
  assert.equal(decide({...defaults,event:stop,mode:'warn'}).action,'warn');
});
test('Stop checks publication and limits corrective cycles',()=>{
  assert.equal(decide({...defaults,event:stop,publication:true}).action,'allow');
  assert.equal(decide({...defaults,event:stop,publication:false}).action,'retry');
  assert.equal(decide({...defaults,event:stop,attempts:2}).action,'warn');
  assert.equal(decide({...defaults,event:{...stop,stop_hook_active:true}}).action,'warn');
});
