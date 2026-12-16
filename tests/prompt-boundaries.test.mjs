import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const clientUrl=new URL('../src/host/client.ts',import.meta.url);
let serial=0;
test('shared prompt rejects every identity mismatch before effects and validates uncertain replies',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-prompt-boundary-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const directory=join(root,'persona');await mkdir(directory);const identity={sessionId:'original',clientId:'client'};const person={directory,sessionId:'original',httpPort:1};const save=v=>writeFile(join(directory,'host-client.json'),JSON.stringify(v));await save(identity);
 const calls=[];let result={response:'reply',stopReason:'end_turn'};t.mock.module(clientUrl.href,{namedExports:{call:async(...args)=>{calls.push(args);return result;}}});
 let health={session:'original'};t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>health}));
 const {prompt,ask,health:inspect}=await import('../src/team/prompt.ts?boundary='+serial++);
 for(const [p,i,expected] of [[person,identity,''],[{...person,sessionId:'different'},identity,'original'],[person,{...identity,sessionId:'different'},'original'],[person,{...identity,clientId:''},'original']]){await save(i);await assert.rejects(prompt(p,[{type:'text',text:'x'}],'request',expected),/session changed or is stopped/);}
 assert.equal(calls.length,0);await save(identity);
 for(const invalid of [null,{}, {response:2,stopReason:'end_turn'},{response:'x',stopReason:4}]){result=invalid;await assert.rejects(prompt(person,[],'request','original'),/Invalid host response; execution uncertain, inspect before retrying/);}
 result={response:'reply',stopReason:'end_turn'};const reply=await ask(person,'hello');assert.equal(reply.error,null);assert.equal(reply.response,'reply');assert.equal(reply.stopReason,'end_turn');assert.equal(reply.sessionId,'original');
 const params=calls.at(-1)[2];assert.deepEqual(params,{...identity,requestId:reply.requestId,prompt:[{type:'text',text:'hello'}]});assert.equal(calls.at(-1)[3],260000);
 health=null;await assert.rejects(ask(person,'failed'),/session changed/);const lines=(await readFile(join(directory,'reports.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert.equal(lines.length,2);assert.equal(lines[0].error,null);assert.equal(lines[1].response,'');assert.match(lines[1].error,/session changed/);
 t.mock.method(globalThis,'fetch',async()=>({ok:false,json:async()=>({session:'original'})}));assert.equal(await inspect(person),null);t.mock.method(globalThis,'fetch',async()=>{throw Error('offline');});assert.equal(await inspect(person),null);
});

test('adapter health uses the bounded abort signal and treats an aborted probe as unavailable',async t=>{
 const controller=new AbortController(),deadlines=[];let requested;
 t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return controller.signal;});
 t.mock.method(globalThis,'fetch',async(url,options)=>{requested={url,options};return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));});
 const {health}=await import('../src/team/prompt.ts?health-deadline');const checking=health({httpPort:18800});
 assert.deepEqual(deadlines,[10000]);assert.equal(requested.url,'http://127.0.0.1:18800/health');assert.strictEqual(requested.options.signal,controller.signal);
 controller.abort(Error('probe deadline'));assert.equal(await checking,null);
});

test('direct team loading refuses a cleanup fence without reading or changing team state',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-load-fence-')),database=join(root,'db'),project=join(root,'project');t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(project,'.dsh-team'),{recursive:true});const file=join(project,'.dsh-team/team.json'),manifest={id:'fixture',personas:{}};await writeFile(file,JSON.stringify(manifest));
 t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:{ROOT:root,DATABASE:database,projectPath:p=>p}});
 const {Store}=await import('../src/reporting/store.ts'),db=new Store(database);t.after(()=>db.close());
 const {load}=await import('../src/team/prompt.ts?direct-fence');assert.deepEqual((await load(project)).manifest,manifest);
 db.db.prepare('INSERT INTO cleanup_fences VALUES(?,?)').run(project,'approved-plan');await assert.rejects(load(project),/cleanup/);assert.equal(await readFile(file,'utf8'),JSON.stringify(manifest));
});
