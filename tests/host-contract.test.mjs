import assert from 'node:assert/strict';
import {test as nodeTest} from 'node:test';
import {fixture as makeFixture,tick} from './host-fixture.mjs';
import {ActorHost} from '../src/host/sessions.ts';
for (const HostSessions of [ActorHost]) {
const test=(name,...args)=>nodeTest(HostSessions.name+': '+name,...args);
const fixture=(timeout)=>makeFixture(HostSessions,timeout);

test('reply follows exact session and request turn, excluding desktop and peer output',async()=>{
 const f=fixture();await f.attach();const owner=f.agents.get('mira');const p=f.prompt();await tick();
 f.claim('mira','human',5);f.complete('mira','human',5);f.claim('ivo','r1',1);f.complete('ivo','peer');
 f.claim();f.complete('mira','wrong turn',2);f.complete();
 assert.deepEqual(await p,{response:'answer',stopReason:'end_turn'});assert.equal(f.agents.get('mira'),owner);
 assert.equal(f.host.status()[0].pending,0);assert.equal(f.events.listenerCount('session/event'),0);
});
test('same request is admitted once and conflicting reuse is rejected',async()=>{
 const f=fixture();await f.attach();const p=f.prompt();assert.equal(f.prompt(),p);
 assert.throws(()=>f.prompt('mira','r1','different'),/reused/);await tick();assert.equal(f.calls.length,1);f.claim();f.complete();await p;
 assert.equal(f.prompt(),p);
});
test('automation waits sequentially per persona, independently across personas',async()=>{
 const f=fixture();await f.attach();await f.attach('ivo');
 const a=f.prompt(),b=f.prompt('mira','r2'),c=f.prompt('ivo','r3');await tick();assert.equal(f.calls.length,2);
 f.claim();f.complete();await a;await tick();assert.equal(f.calls.length,3);
 f.claim('mira','r2',2);f.complete('mira','second',2);f.claim('ivo','r3');f.complete('ivo','peer');
 assert.equal((await b).response,'second');assert.equal((await c).response,'peer');
});
test('detach removes only tools and preserves desktop owner',async()=>{
 const f=fixture();await f.attach();const a=f.agents.get('mira');assert.deepEqual(await f.host.detach({sessionId:'mira',clientId:'mira-client'}),{detached:true});
 assert.deepEqual(f.disposed,[['mira','peer']]);assert.equal(f.agents.get('mira'),a);assert.deepEqual(f.host.status(),[]);
});
for(const field of ['status','nextTurn','nextStep']) test('busy desktop prevents tool attachment '+field,async()=>{
 const f=fixture();const a=f.agents.get('mira');if(field==='status')a.status='running';else a.inbox[field]=[{}];
 await assert.rejects(f.attach(),/active or queued/);assert.equal(f.host.sessions.size,0);
});
test('pending automation prevents tool detach',async()=>{
 const f=fixture();await f.attach();const p=f.prompt();await assert.rejects(f.host.detach({sessionId:'mira',clientId:'mira-client'}),/active or queued/);
 await tick();f.claim();f.complete();await p;assert.equal(f.disposed.length,0);
});
test('another adapter and a changed desktop agent cannot acquire attachment',async()=>{
 const f=fixture();assert.deepEqual(await f.attach(),{sessionId:'mira'});assert.deepEqual(await f.attach(),{sessionId:'mira'});
 await assert.rejects(f.host.attach({sessionId:'mira',clientId:'other',cwd:process.cwd(),mcpServers:[]}),/already/);
 assert.throws(()=>f.host.prompt({sessionId:'mira',clientId:'other'}),/own/);
 f.agents.set('mira',{});assert.throws(()=>f.prompt(),/changed/);
});
test('workspace mismatch and invalid attachment fail before agent composition',async()=>{
 const f=fixture();await assert.rejects(f.host.attach({sessionId:'mira',clientId:'x',cwd:'/',mcpServers:[]}),/workspace/);
 await assert.rejects(f.host.attach({sessionId:'mira'}),/Invalid/);
});
test('partial MCP setup rolls back tools, never desktop agent',async()=>{
 const f=fixture();let calls=0;f.host.mount=async()=>{if(calls++)throw Error('mcp failure');return {dispose:async()=>f.disposed.push('first')};};
 await assert.rejects(f.host.attach({sessionId:'mira',clientId:'x',cwd:process.cwd(),mcpServers:[{},{}]}),/mcp failure/);
 assert.deepEqual(f.disposed,['first']);assert.equal(f.host.attaching.size,0);assert.equal(f.host.sessions.size,0);assert(f.agents.get('mira'));
});
for(const kind of ['error','interrupted','max-tokens']) test('propagate terminal state '+kind,async()=>{
 const f=fixture();await f.attach();const p=f.prompt();const assertion=kind==='error'?assert.rejects(p,/failed/):p;await tick();f.claim();f.complete('mira','result',1,kind);
 const result=await assertion;if(kind!=='error')assert.equal(result.stopReason,kind==='interrupted'?'cancelled':'max_tokens');
});
test('timeout releases listeners without cancelling desktop work',async()=>{
 const f=fixture(10);await f.attach();await assert.rejects(f.prompt(),/timed out/);assert.equal(f.events.listenerCount('session/event'),0);assert.equal(f.events.listenerCount('agent/inbox/claimed'),0);
});
test('admission failures clean up listeners',async()=>{
 const f=fixture();await f.attach();f.ctx.sessionController.prompt=async()=>{throw Error('admission');};await assert.rejects(f.prompt(),/admission/);assert.equal(f.events.listenerCount('session/event'),0);
});
test('invalid or blank prompt never enters host queue',async()=>{
 const f=fixture();await f.attach();for(const prompt of [[],[{type:'image'}],[{type:'text',text:' '}],[{type:'text',text:4}]])assert.throws(()=>f.host.prompt({sessionId:'mira',clientId:'mira-client',requestId:'x',prompt}),/nonempty/);
 assert.equal(f.calls.length,0);
});

test('attachment validates identifiers, tool list, resolved errors, and spec changes',async()=>{
 const f=fixture();const base={sessionId:'mira',clientId:'mira-client',cwd:process.cwd(),mcpServers:[]};
 for(const bad of [{sessionId:''},{clientId:''},{mcpServers:null}])await assert.rejects(f.host.attach({...base,...bad}),/Invalid attachment/);
 f.ctx.sessionController.resolveAgent=async()=>({error:Error('unavailable')});await assert.rejects(f.attach(),/unavailable/);
 f.ctx.sessionController.resolveAgent=async()=>({agent:f.agents.get('mira')});await f.attach();
 await assert.rejects(f.host.attach(base),/already/);
 f.agents.set('mira',{});await assert.rejects(f.attach(),/changed/);
});
test('concurrent attachment cannot mount tools twice',async()=>{
 const f=fixture();const gate=Promise.withResolvers();f.host.mount=async()=>{await gate.promise;return {dispose:async()=>{}};};
 const a=f.attach();await tick();await assert.rejects(f.attach(),/already/);gate.resolve();await a;
});
for(const field of ['status','nextTurn','nextStep']) test('detach refuses desktop work '+field,async()=>{
 const f=fixture();await f.attach();const a=f.agents.get('mira');if(field==='status')a.status='running';else a.inbox[field]=[{}];
 await assert.rejects(f.host.detach({sessionId:'mira',clientId:'mira-client'}),/active or queued/);assert.deepEqual(f.disposed,[]);
});
test('tool scopes dispose in reverse order',async()=>{
 const f=fixture();await f.host.attach({sessionId:'mira',clientId:'mira-client',cwd:process.cwd(),mcpServers:[{name:'first'},{name:'last'}]});
 await f.host.detach({sessionId:'mira',clientId:'mira-client'});assert.deepEqual(f.disposed,[['mira','last'],['mira','first']]);
});
test('malformed request identifiers and mixed unsupported blocks are rejected',async()=>{
 const f=fixture();await f.attach();const base={sessionId:'mira',clientId:'mira-client',requestId:'r',prompt:[{type:'text',text:'yes'}]};
 for(const bad of [{requestId:''},{requestId:12},{prompt:null},{prompt:{}},{prompt:[{type:'text',text:'yes'},{type:'image',text:'x'}]}])assert.throws(()=>f.host.prompt({...base,...bad}),/nonempty/);
 const p=f.host.prompt({...base,prompt:[{type:'text',text:''},{type:'text',text:'yes'}]});await tick();f.claim('mira','r');f.complete();await p;
});
test('claimed request is not replaced by a subsequent unrelated claim',async()=>{
 const f=fixture();await f.attach();const p=f.prompt();await tick();
 f.emit('mira','session/title',{});f.events.emit('agent/inbox/claimed',{agent:f.agents.get('mira'),message:{},turn:33});
 f.claim();f.claim('mira','human',2);f.claim('ivo','r1',3);f.complete('ivo','wrong peer',1);
 f.emit('mira','assistant/message',{turn:1,message:{content:[{type:'text',text:'first '}]}});f.complete('mira','second');
 assert.equal((await p).response,'first second');assert.equal(f.events.listenerCount('agent/inbox/claimed'),0);
});
test('an unaccepted admission is an error, not a successful empty report',async()=>{
 const f=fixture();await f.attach();f.ctx.sessionController.prompt=async()=>({accepted:false});await assert.rejects(f.prompt(),/did not accept/);
});
test('recent completed replies are retained and old completed replies evicted',async()=>{
 const f=fixture();await f.attach();for(let i=0;i<999;i++)f.host.tasks.set('old'+i,{done:true,promise:Promise.resolve()});
 const a=f.prompt();await tick();f.claim();f.complete();await a;await tick();assert(f.host.tasks.has('r1'));assert.equal(f.host.tasks.size,1000);
 const b=f.prompt('mira','r2');await tick();f.claim('mira','r2',2);f.complete('mira','next',2);await b;await tick();
 assert(f.host.tasks.has('r2'));assert(!f.host.tasks.has('old0'));assert.equal(f.host.tasks.size,1000);
});

 test('inline images use the host encoded-image vocabulary in original order',async()=>{
 const f=fixture();await f.attach();let saved;
 f.ctx.attachments={saveImages:async images=>{saved=images;return [{hash:'native-ref'}];}};
 const image={type:'image',mimeType:'image/png',data:'aGk='};
 const p=f.host.prompt({sessionId:'mira',clientId:'mira-client',requestId:'image',prompt:[{type:'text',text:'look'},image]});
 await tick();assert.equal(saved,undefined);
 assert.deepEqual(f.calls[0].content,[{type:'text',text:'look'},{type:'image',mediaType:'image/png',data:'aGk='}]);
 f.claim('mira','image');f.complete();await p;
 for(const bad of [{...image,data:'%%% '},{...image,mimeType:'text/html'},{...image,data:'aGk'},{...image,data:''}])assert.throws(()=>f.host.prompt({sessionId:'mira',clientId:'mira-client',requestId:'bad',prompt:[bad]}),/nonempty/);
 });

test('model options use session selection and reject unknown models and clients',async()=>{
 const f=fixture();await f.attach();const selections=[];
 f.ctx.sessionController.modelCatalog=async()=>({default:{provider:'p',model:'a'},groups:[{id:'p',models:[{id:'a',name:'A'},{id:'b',name:'B'}]}]});
 f.ctx.sessionController.projections=async(params,signal)=>{assert.deepEqual(params,{sessionId:'mira'});assert(signal instanceof AbortSignal);return {values:{modelSelection:{next:{provider:'p',model:'b'}}}};};
 f.ctx.sessionController.selectModel=async p=>selections.push(p);
 const options={configOptions:[{id:'model',name:'Model',category:'model',type:'select',currentValue:'p/b',options:[{value:'p/a',name:'A'},{value:'p/b',name:'B'}]}]};
 assert.deepEqual(await f.host.models({sessionId:'mira',clientId:'mira-client'}),options);
 await f.host.setModel({sessionId:'mira',clientId:'mira-client',modelId:'p/a'});
 assert.deepEqual(selections,[{sessionId:'mira',provider:'p',model:'a'}]);
 await assert.rejects(f.host.setModel({sessionId:'mira',clientId:'mira-client',modelId:'missing'}),/Unknown model/);
 await assert.rejects(f.host.models({sessionId:'mira',clientId:'wrong'}),/own/);
});

test('cancel running request only while it owns current turn',async()=>{
 const f=fixture();await f.attach();const cancelled=[];
 f.ctx.sessionController.cancel=p=>{cancelled.push(p);f.complete('mira','',1,'completed');return {accepted:true};};
 const p=f.prompt();await tick();f.claim();
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),{cancelled:true});
 assert.deepEqual(await p,{response:'',stopReason:'cancelled'});assert.deepEqual(cancelled,[{sessionId:'mira'}]);
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),{cancelled:false});
});
test('cancel waiting request leaves human turn intact',async()=>{
 const f=fixture();await f.attach();const p=f.prompt();await tick();
 f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];f.claim('mira','human',9);
 f.ctx.sessionController.cancel=()=>{throw Error('must not cancel human');};
 const removed=[];f.ctx.sessionController.updateQueue=async x=>removed.push(x);
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),{cancelled:true});
 assert.deepEqual(removed,[{sessionId:'mira',itemId:'q',action:{kind:'remove'}}]);assert.deepEqual(await p,{response:'',stopReason:'cancelled'});
});
test('cancel serial pending request before admission, refusing wrong identity',async()=>{
 const f=fixture();await f.attach();const a=f.prompt(),b=f.prompt('mira','r2');await tick();
 await assert.rejects(f.host.cancel({sessionId:'mira',clientId:'wrong',requestId:'r2'}),/own/);
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r2'}),{cancelled:true});f.claim();f.complete();await a;
 assert.deepEqual(await b,{response:'',stopReason:'cancelled'});assert.equal(f.calls.length,1);
});

test('model catalog fallback handles missing projections and preserves slash model IDs',async()=>{
 const f=fixture();await f.attach();let selected;
 f.ctx.sessionController.modelCatalog=async()=>({default:{provider:'p',model:'a/b'},groups:[{id:'p',models:[{id:'a/b',name:'Nested'}]}]});
 f.ctx.sessionController.selectModel=async p=>{selected=p;};
 for(const projection of [null,{}, {values:{}},{values:{modelSelection:{next:null}}}]){
  f.ctx.sessionController.projections=async()=>projection;
  assert.equal((await f.host.models({sessionId:'mira',clientId:'mira-client'})).configOptions[0].currentValue,'p/a/b');
 }
 await f.host.setModel({sessionId:'mira',clientId:'mira-client',modelId:'p/a/b'});
 assert.deepEqual(selected,{sessionId:'mira',provider:'p',model:'a/b'});
});
test('cancellation rejects ambiguous admission and never cancels another session or human',async()=>{
 const f=fixture();await f.attach();await f.attach('ivo');
 const args={sessionId:'mira',clientId:'mira-client',requestId:'unknown'};
 assert.deepEqual(await f.host.cancel(args),{cancelled:false});
 const p=f.prompt();await tick();
 assert.deepEqual(await f.host.cancel({sessionId:'ivo',clientId:'ivo-client',requestId:'r1'}),{cancelled:false});
 await assert.rejects(f.host.cancel({...args,requestId:'r1'}),/being admitted/);
 f.claim('mira','human');await assert.rejects(f.host.cancel({...args,requestId:'r1'}),/no longer owns/);
 f.claim();f.ctx.sessionController.cancel=()=>{throw Error('native cancel failed');};
 await assert.rejects(f.host.cancel({...args,requestId:'r1'}),/native cancel failed/);
 f.complete();assert.equal((await p).stopReason,'end_turn');
 assert.equal(f.host.sessions.get('mira').currentRequest,undefined);
});
test('cancel exact next-step item while ignoring unrelated queued messages',async()=>{
 const f=fixture();await f.attach();const p=f.prompt();await tick();
 f.agents.get('mira').inbox.nextTurn=[{id:'human'}];f.agents.get('mira').inbox.nextStep=[{id:'target',source:{rpcId:'r1'}}];
 let removed;f.ctx.sessionController.updateQueue=async x=>{removed=x;};
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),{cancelled:true});
 assert.equal(removed.itemId,'target');assert.deepEqual(await p,{response:'',stopReason:'cancelled'});
});
for(const mimeType of ['image/jpeg','image/webp','image/gif']) test('image-only prompt admits '+mimeType,async()=>{
 const f=fixture();await f.attach();const p=f.host.prompt({sessionId:'mira',clientId:'mira-client',requestId:'img',prompt:[{type:'image',mimeType,data:'aGk='}]});
 await tick();assert.deepEqual(f.calls[0].content,[{type:'image',mediaType:mimeType,data:'aGk='}]);f.claim('mira','img');f.complete();await p;
});

}

nodeTest('encoded image transport accepts its size boundary and refuses larger payloads before admission',async t=>{
 const f=makeFixture(ActorHost);await f.attach();t.after(()=>f.host.close());
 const request=data=>({sessionId:'mira',clientId:'mira-client',requestId:'size-check',prompt:[{type:'image',mimeType:'image/png',data}]});
 assert.doesNotThrow(()=>f.host.validate(request(Buffer.alloc(20*1024*1024).toString('base64'))));
 assert.throws(()=>f.host.validate(request(Buffer.alloc(20*1024*1024+3).toString('base64'))),/nonempty text\/image/);assert.equal(f.calls.length,0);
});

nodeTest('Harness 0.3 checks the title header before attachment and reads the model controller',async()=>{
 const f=makeFixture(ActorHost);
 delete f.ctx.sessionController.inspect;
 let cwd='/';
 const services={
  sessionQuery:{readTitleSnapshot:async id=>{assert.equal(id,'mira');return {session:{cwd}};}},
  modelController:{catalog:async()=>({default:{provider:'p',model:'m'},groups:[{id:'p',models:[{id:'m',name:'Model'}]}]})}
 };
 f.ctx.get=name=>services[name];
 await assert.rejects(f.attach(),/workspace mismatch/);
 cwd=process.cwd();
 await f.attach();
 f.ctx.sessionController.projections=async()=>null;
 const result=await f.host.models({sessionId:'mira',clientId:'mira-client'});
 assert.equal(result.configOptions[0].currentValue,'p/m');
 await f.host.close();
});
