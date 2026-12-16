import {test} from 'node:test';
import assert from 'node:assert/strict';
let serial=0;
async function capture(t){
 const state={server:null,calls:[],closed:0,worker:0,fail:false};
 class Store{bind(...a){state.calls.push(['bind',...a]);}report(...a){state.calls.push(['report',...a]);if(state.fail)throw Error('database write failed');return 'report';}getJob(){if(state.fail)throw Error('unknown job');return {id:'job'};}close(){state.closed++;}}
 t.mock.module(new URL('../src/reporting/store.ts',import.meta.url).href,{namedExports:{Store,inspectRows:()=>[]}});
 t.mock.module(new URL('../src/mcp/server.ts',import.meta.url).href,{namedExports:{createServer:(name,tools,invoke)=>({name,tools,invoke}),serve:async server=>{state.server=server;}}});
 t.mock.module(new URL('../src/worker/launch.ts',import.meta.url).href,{namedExports:{ensureWorker:async()=>state.worker++}});
 t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:{ROOT:'/fixture',DATABASE:'/fixture/db',projectPath:p=>p}});
 return state;
}
test('inbox requires launch scope and closes its store on success and failure before starting a worker',async t=>{
 const state=await capture(t),argv=process.argv;t.after(()=>{process.argv=argv;});
 for(const args of [[],['/project']]){process.argv=['node','inbox',...args];await assert.rejects(import('../src/mcp/inbox.ts?scope='+serial++),/codex-inbox requires a launch-scoped project and persona/);assert.equal(state.server,null);}
 process.argv=['node','inbox','/project','mira'];await import('../src/mcp/inbox.ts?scope='+serial++);assert.equal(state.server.name,'codex-inbox');
 assert.deepEqual(await state.server.invoke('report_progress',{message:'status',persona:'other'}),{reportId:'report',state:'pending'});assert.deepEqual(state.calls.pop(),['report','/project','mira','status','status']);assert.equal(state.closed,1);assert.equal(state.worker,1);
 assert.deepEqual(await state.server.invoke('ask_decision',{question:'choose'}),{reportId:'report',state:'awaiting-human-decision'});assert.deepEqual(state.calls.pop(),['report','/project','mira','decision','choose']);
 state.fail=true;await assert.rejects(state.server.invoke('report_progress',{message:'failed'}),/database write failed/);assert.equal(state.closed,3);assert.equal(state.worker,2);
});
test('coordinator closes each store even when a tool operation throws',async t=>{
 const state=await capture(t);t.mock.module(new URL('../src/team/service.ts',import.meta.url).href,{namedExports:{}});t.mock.module(new URL('../src/team/prompt.ts',import.meta.url).href,{namedExports:{load:async()=>({project:'/project',manifest:{personas:{mira:{sessionId:'original'}}}})}});
 t.mock.module(new URL('../src/cleanup/runtime.ts',import.meta.url).href,{namedExports:{cleanup:{}}});
 await import('../src/mcp/coordinator.ts?resources='+serial++);assert.equal(state.server.name,'dsh-teams');assert.deepEqual(await state.server.invoke('configure_reporting',{project:'/project',persona:'mira',coordinator_thread:'thread'}),{configured:true});assert.equal(state.closed,1);
 assert.deepEqual(await state.server.invoke('job_status',{job_id:'job'}),{id:'job'});assert.equal(state.closed,2);state.fail=true;await assert.rejects(state.server.invoke('job_status',{job_id:'missing'}),/unknown job/);assert.equal(state.closed,3);
});
