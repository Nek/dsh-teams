import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {apply,inject,name} from '../src/host/plugin.ts';

test('desktop HTTP bridge authenticates and mounts only local session-scoped tools',{timeout:5000},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'host-http-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const events=new EventEmitter();let cleanup;const calls=[];const owner={whenIdle:async()=>calls.push(['idle']),session:{id:'m'},status:'idle',inbox:{nextTurn:[],nextStep:[]},ctx:{plugin:async(module,config)=>{calls.push(['mount',config]);return {dispose:async()=>calls.push(['dispose'])};}}};
 const ctx={on:(name,fn)=>{events.on(name,fn);return()=>events.off(name,fn);},agents:{get:()=>owner},effect:fn=>{cleanup=fn();},sessionController:{
   inspect:async()=>({meta:{cwd:directory}}),resolveAgent:async()=>({agent:owner}),
   prompt:async p=>{events.emit('agent/inbox/claimed',{agent:owner,message:{source:{rpcId:p.requestId}},turn:1});events.emit('session/event',owner.session,{type:'assistant/message',data:{turn:1,message:{content:[{type:'text',text:'HTTP reply'}]}}});events.emit('session/event',owner.session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}});return {accepted:true};},
   modelCatalog:async()=>({default:{provider:'p',model:'m'},groups:[{id:'p',models:[{id:'m',name:'Model'}]}]}),projections:async()=>null,selectModel:async p=>calls.push(['model',p]),
   create:async p=>{calls.push(['create',p]);return {sessionId:'new'};},rename:async p=>calls.push(['rename',p])}};
 const runtime=join(directory,'runtime.json');await apply(ctx,{runtime,revision:'tested',mcpModule:new URL('../fixtures/mcp-module.mjs',import.meta.url).href});t.after(()=>cleanup());
 assert.equal(name,'dsh-team-host');assert.deepEqual(inject,['sessionController','agents']);
 assert.equal((await stat(runtime)).mode&0o777,0o600);
 const {url,token}=JSON.parse(await readFile(runtime));assert(url.startsWith('http://127.0.0.1:'));assert.equal(token.length,64);
 const call=async(path,body={},authorization=`Bearer ${token}`,method='POST')=>{
  const res=await fetch(url+path,{method,headers:{authorization},...(method==='POST'?{body:JSON.stringify(body)}:{})});assert.equal(res.headers.get('content-type'),'application/json');return [res.status,await res.json()];};
 assert.deepEqual(await call('/status',{},'bad'),[403,{error:'Forbidden'}]);
 assert.equal((await call('/status',{},`Bearer ${token}`,'GET'))[0],403);
 assert.deepEqual(await call('/status'),[200,{version:1,revision:'tested',sessions:[]}]);
 assert.deepEqual(await call('/missing'),[400,{error:'Error: Unknown operation'}]);
 assert.deepEqual(await call('/attach',{sessionId:'m',clientId:'c',cwd:directory,mcpServers:[{name:'peer',command:'relative',env:[]}]}),[400,{error:'Error: Only named stdio MCP servers with absolute commands are supported'}]);
 for(const name of ['invalid!','!invalid'])assert.equal((await call('/attach',{sessionId:'m',clientId:'c',cwd:directory,mcpServers:[{name,command:'/node',env:[]}]}))[0],400);
 const peer={name:'a2a-network',command:'/node',args:['peer.js'],env:[{name:'A2A_BASE_URL',value:'http://127.0.0.1:18801'}]};
 assert.deepEqual(await call('/attach',{sessionId:'m',clientId:'c',cwd:directory,mcpServers:[peer]}),[200,{sessionId:'m'}]);
 assert.deepEqual(calls[0],['mount',{transport:'stdio',serverName:'a2a-network',command:'/node',args:['peer.js'],env:{A2A_BASE_URL:'http://127.0.0.1:18801'},cwd:directory,failOnStartupError:true}]);
 assert.deepEqual(await call('/status'),[200,{version:1,revision:'tested',sessions:[{sessionId:'m',pending:0,status:'idle'}]}]);
 assert.equal((await call('/prompt',{sessionId:'m',clientId:'wrong'}))[0],400);
 assert.deepEqual(await call('/prompt',{sessionId:'m',clientId:'c',requestId:'http-request',prompt:[{type:'text',text:'hello'}]}),[200,{response:'HTTP reply',stopReason:'end_turn'}]);
 const modelState={configOptions:[{id:'model',name:'Model',category:'model',type:'select',currentValue:'p/m',options:[{value:'p/m',name:'Model'}]}]};
 assert.deepEqual(await call('/models',{sessionId:'m',clientId:'c'}),[200,modelState]);
 assert.deepEqual(await call('/model',{sessionId:'m',clientId:'c',modelId:'p/m'}),[200,modelState]);
 assert.deepEqual(calls.pop(),['model',{sessionId:'m',provider:'p',model:'m'}]);
 assert.deepEqual(await call('/cancel',{sessionId:'m',clientId:'c',requestId:'absent'}),[200,{cancelled:false}]);
 assert.deepEqual(await call('/detach',{sessionId:'m',clientId:'c'}),[200,{detached:true}]);assert.deepEqual(calls[1],['dispose']);
 assert.deepEqual(await call('/create',{cwd:directory,title:'New persona'}),[200,{sessionId:'new'}]);
 assert.deepEqual(calls.slice(-2),[['create',{cwd:directory}],['rename',{sessionId:'new',title:'New persona'}]]);
 const boundary=JSON.stringify({pad:'x'.repeat(33554432-10)});assert.equal(Buffer.byteLength(boundary),33554432);assert.equal((await fetch(url+'/status',{method:'POST',headers:{authorization:`Bearer ${token}`},body:boundary})).status,200);
 const big=await fetch(url+'/status',{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify({pad:'x'.repeat(33554433)})});assert.equal(big.status,400);
 assert.match((await big.json()).error,/Request too large/);
 const exact=await fetch(url+'/status',{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify({pad:'x'.repeat(1048566)})});assert.equal(exact.status,200);await exact.text();
 await call('/attach',{sessionId:'m',clientId:'c',cwd:directory,mcpServers:[peer,{...peer,name:'second'}]});const count=calls.length;
 await cleanup();assert.deepEqual(calls.slice(count),[['idle'],['dispose'],['dispose']]);
 await assert.rejects(fetch(url+'/status',{method:'POST',headers:{authorization:`Bearer ${token}`},body:'{}'}));
 await assert.rejects(stat(runtime),{code:'ENOENT'});
});
test('HTTP listener binds only loopback and listen failures leave no advertised runtime',async t=>{
 const http=await import('node:http'),servers=[];let fail=false;
 t.mock.module('node:http',{namedExports:{createServer(...args){const server=http.createServer(...args);servers.push(server);if(fail)server.listen=()=>queueMicrotask(()=>server.emit('error',Error('fixture listen failure')));return server;}}});
 const {apply:install}=await import('../src/host/plugin.ts?listener-check');const directory=await mkdtemp(join(tmpdir(),'dsh-listen-'));t.after(()=>rm(directory,{recursive:true,force:true}));let cleanup;
 const ctx={sessionController:{},agents:new Map(),on:()=>()=>{},effect:fn=>{cleanup=fn();}};const runtime=join(directory,'runtime.json'),config={runtime,revision:'test',mcpModule:new URL('../fixtures/mcp-module.mjs',import.meta.url).href};
 await install(ctx,config);assert.equal(servers[0].address().address,'127.0.0.1');await cleanup();fail=true;await assert.rejects(install(ctx,config),/fixture listen failure/);await assert.rejects(stat(runtime),/ENOENT/);
});
