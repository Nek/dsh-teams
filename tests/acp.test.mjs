import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';

for(const withInbox of [true,false])test('official ACP wire protocol forwards peer and reminder tools and preserves session identity; inbox='+withInbox,{timeout:5000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'host-acp-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const calls=[];let fail=false;let held;let hold=false;
 const server=createServer(async(req,res)=>{
   assert.equal(req.headers.authorization,'Bearer secret');assert.equal(req.headers['content-type'],'application/json');let body='';for await(const c of req)body+=c;
   const p=JSON.parse(body);calls.push([req.url,p]);res.setHeader('content-type','application/json');
   if(fail){res.statusCode=400;res.end(JSON.stringify({error:'host unavailable'}));return;}
   if(req.url==='/prompt' && hold){held=res;return;}
   if(req.url==='/cancel'){held.end(JSON.stringify({response:'',stopReason:'cancelled'}));}
   res.end(JSON.stringify(req.url==='/prompt'?{response:'Ivo says hello',stopReason:'end_turn'}:['/models','/model'].includes(req.url)?{configOptions:[]}:{sessionId:'ivo'}));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 await writeFile(join(dir,'runtime.json'),JSON.stringify({url:`http://127.0.0.1:${server.address().port}`,token:'secret'}));
 await writeFile(join(dir,'identity.json'),JSON.stringify({clientId:'stable-client',sessionId:'ivo',...withInbox?{reportServer:{name:'codex-inbox',command:'/node',args:[],env:[]}}:{}}));
 const child=spawn(process.execPath,['src/host/acp.ts',join(dir,'runtime.json'),join(dir,'identity.json')]);t.after(()=>child.kill());
 let next=0;const pending=new Map();const updates=[];
 createInterface({input:child.stdout}).on('line',line=>{const r=JSON.parse(line);if(r.id)pending.get(r.id)(r);else updates.push(r);});
 const rpc=(method,params)=>new Promise(resolve=>{const id=++next;pending.set(id,resolve);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 const initialized=await rpc('initialize',{protocolVersion:1,clientCapabilities:{}});
 assert.deepEqual(initialized.result.agentCapabilities.sessionCapabilities,{resume:{}});
 assert.equal(initialized.result.protocolVersion,1);assert.deepEqual(initialized.result.authMethods,[]);
 assert.deepEqual(initialized.result.agentCapabilities.promptCapabilities,{image:true,audio:false,embeddedContext:false});assert.deepEqual(initialized.result.agentCapabilities.mcpCapabilities,{http:false});
 const wrong=await rpc('session/resume',{sessionId:'another',cwd:dir,mcpServers:[]});assert.match(JSON.stringify(wrong.error),/Session identity mismatch/);assert.equal(calls.length,0);
 const peer={name:'a2a-network',command:'/node',args:[],env:[]};
 assert.deepEqual((await rpc('session/resume',{sessionId:'ivo',cwd:dir,mcpServers:[peer,{name:'agent-reminders',command:'/node',args:[],env:[]},{name:'unapproved',command:'/node',args:[],env:[]}]})).result,{configOptions:[]});
 assert.deepEqual(calls[0],['/attach',{sessionId:'ivo',cwd:dir,mcpServers:[peer,{name:'agent-reminders',command:'/node',args:[],env:[]},...withInbox?[{name:'codex-inbox',command:'/node',args:[],env:[]}]:[]],clientId:'stable-client'}]);
 assert.deepEqual(calls[1],['/models',{sessionId:'ivo',clientId:'stable-client'}]);
 const result=await rpc('session/prompt',{sessionId:'ivo',prompt:[{type:'text',text:'hello'}]});assert.deepEqual(result.result,{stopReason:'end_turn'});
 assert.equal(calls[2][1].sessionId,'ivo');assert.equal(calls[2][1].clientId,'stable-client');assert.match(calls[2][1].requestId,/^[0-9a-f-]{36}$/);
 assert((await rpc('session/prompt',{sessionId:'another',prompt:[{type:'text',text:'wrong'}]})).error);assert.equal(calls.length,3);
 assert.deepEqual((await rpc('session/set_config_option',{sessionId:'ivo',configId:'model',value:'p/m'})).result,{configOptions:[]});
 assert.deepEqual(calls.at(-1),['/model',{sessionId:'ivo',modelId:'p/m',clientId:'stable-client'}]);
 assert.match(JSON.stringify((await rpc('session/set_config_option',{sessionId:'ivo',configId:'unknown',value:'x'})).error),/Unknown config option/);
 assert((await rpc('session/set_config_option',{sessionId:'other',configId:'model',value:'x'})).error);
 assert.deepEqual((await rpc('session/set_model',{sessionId:'ivo',modelId:'p/m'})).result,{});assert.deepEqual(calls.at(-1),['/model',{sessionId:'ivo',modelId:'p/m',clientId:'stable-client'}]);
 const beforeInvalid=calls.length;for(const value of [null,1,'string',{}, {sessionId:3,modelId:'p/m'},{sessionId:'ivo'},{sessionId:'ivo',modelId:7}])assert.match(JSON.stringify((await rpc('session/set_model',value)).error),/Invalid model request/);assert.equal(calls.length,beforeInvalid);
 assert((await rpc('session/set_model',{sessionId:'other',modelId:'p/m'})).error);
 hold=true;const waiting=rpc('session/prompt',{sessionId:'ivo',prompt:[{type:'text',text:'wait'}]});
 while(!held)await new Promise(r=>setTimeout(r,5));
 assert.match(JSON.stringify((await rpc('session/prompt',{sessionId:'ivo',prompt:[{type:'text',text:'duplicate'}]})).error),/A prompt is already active/);
 const beforeWrongCancel=calls.length;child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:'another'}})+'\n');await new Promise(r=>setTimeout(r,15));assert.equal(calls.length,beforeWrongCancel);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:'ivo'}})+'\n');
 assert.deepEqual((await waiting).result,{stopReason:'cancelled'});hold=false;
 assert.equal(calls.at(-1)[0],'/cancel');assert.equal(calls.at(-1)[1].requestId,calls.at(-2)[1].requestId);
 const beforeIdleCancel=calls.length;child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:'ivo'}})+'\n');await new Promise(r=>setTimeout(r,15));assert.equal(calls.length,beforeIdleCancel);
 fail=true;assert((await rpc('session/prompt',{sessionId:'ivo',prompt:[{type:'text',text:'fail'}]})).error);
 assert.equal(updates.length,2);
 assert.deepEqual(updates[0].params,{sessionId:'ivo',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Ivo says hello'}}});
 const exited=once(child,'exit');child.stdin.end();assert.deepEqual(await exited,[0,null]);
});
