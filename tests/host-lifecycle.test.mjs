import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {mergeConfigs} from 'posipaki';
import {ActorHost} from '../src/host/sessions.ts';
import {fixture,tick} from './host-fixture.mjs';
for(const Host of [ActorHost]){
 test(Host.name+': close drains queued requests, waits for desktop idle and preserves all desktop agents',async()=>{
  const f=fixture(Host),idle=Promise.withResolvers();await f.attach();await f.attach('ivo');
  const clone={status:'idle',inbox:{nextTurn:[],nextStep:[]},session:{id:'mira-clone'}};f.agents.set('mira-clone',clone);
  const owners=[...f.agents];let cancelled=0;f.ctx.sessionController.cancel=()=>cancelled++;
  f.agents.get('mira').whenIdle=()=>idle.promise;
  const a=f.prompt(),b=f.prompt('mira','r2'),c=f.prompt('ivo','r3');await tick();
  let ended=false;const closing=f.host.close().then(()=>ended=true);
  assert.throws(()=>f.prompt('ivo','new'),/closing/);await assert.rejects(f.attach(),/closing/);
  f.claim();f.complete();await a;await tick();assert.equal(f.calls.length,3);
  f.claim('mira','r2',2);f.complete('mira','second',2);f.claim('ivo','r3');f.complete('ivo','peer');await Promise.all([b,c]);await tick();
  assert.equal(ended,false);assert.deepEqual(f.disposed,[]);idle.resolve();await closing;
  assert.deepEqual([...f.agents],owners);assert.equal(cancelled,0);assert.equal(f.events.listenerCount('session/event'),0);assert.equal(f.events.listenerCount('agent/inbox/claimed'),0);assert.equal(f.host.sessions.size,0);
  assert.deepEqual(f.disposed,[['mira','peer'],['ivo','peer']]);await f.host.close();
 });
 test(Host.name+': early turn events wait for admission acknowledgement',async()=>{
  const f=fixture(Host),admission=Promise.withResolvers();await f.attach();f.ctx.sessionController.prompt=()=>admission.promise;
  const p=f.prompt();let settled=false;void p.then(()=>settled=true);await tick();f.claim();f.complete('mira','early');await tick();assert.equal(settled,false);
  admission.resolve({accepted:true});assert.deepEqual(await p,{response:'early',stopReason:'end_turn'});await f.host.close();
 });
 test(Host.name+': queued cancellation stays responsive while admission is held',async()=>{
  const f=fixture(Host),admission=Promise.withResolvers();await f.attach();f.ctx.sessionController.prompt=()=>admission.promise;
  const p=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];f.ctx.sessionController.updateQueue=async()=>{};
  assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),{cancelled:true});
  let settled=false;void p.then(()=>settled=true);await tick();assert.equal(settled,false);f.agents.get('mira').inbox.nextTurn=[];
  admission.resolve({accepted:true});assert.equal((await p).stopReason,'cancelled');await f.host.close();
 });
 test(Host.name+': a turn can finish while queue removal is still pending without losing its cancellation acknowledgement',async()=>{
  const f=fixture(Host),removed=Promise.withResolvers();await f.attach();f.ctx.sessionController.updateQueue=()=>removed.promise;
  const p=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
  const cancelling=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});await tick();f.claim();f.complete('mira','already finished');
  assert.equal((await p).response,'already finished');removed.resolve();assert.deepEqual(await cancelling,{cancelled:true});
  f.agents.get('mira').inbox.nextTurn=[];await f.host.close();
 });
 for(const accepted of [true,false])test(Host.name+': deadline during held admission, accepted='+accepted,async()=>{
  const f=fixture(Host,10),admission=Promise.withResolvers();await f.attach();f.ctx.sessionController.prompt=()=>admission.promise;
  const p=f.prompt();let settled=false;void p.catch(()=>settled=true);await delay(25);assert.equal(settled,false);
  const failure=assert.rejects(p,accepted?/timed out/:/did not accept/);admission.resolve({accepted});await failure;
  assert.equal(f.events.listenerCount('session/event'),0);assert.equal(f.events.listenerCount('agent/inbox/claimed'),0);await f.host.close();
 });
 test(Host.name+': close refuses in-flight attachment rather than losing its eventual mount',async()=>{
  const f=fixture(Host),gate=Promise.withResolvers();f.host.mount=async()=>{await gate.promise;return {dispose:async()=>f.disposed.push('mount')};};
  const attaching=f.attach();await tick();await assert.rejects(f.host.close(),/Attachment in progress/);assert.equal(f.host.closing,false);
  gate.resolve();await attaching;await f.host.close();assert.deepEqual(f.disposed,['mount']);
 });
 test(Host.name+': queue removal failure propagates and leaves request usable',async()=>{
  const f=fixture(Host);await f.attach();f.ctx.sessionController.updateQueue=async()=>{throw Error('cannot remove');};
  const p=f.prompt();await tick();f.agents.get('mira').inbox.nextStep=[{id:'q',source:{rpcId:'r1'}}];
  await assert.rejects(f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),/cannot remove/);
  assert.equal(f.host.controllers.get('mira').state.cancellations.size,0,'acknowledged cancellations must be released while the request is still running');
  f.agents.get('mira').inbox.nextStep=[];f.claim();f.complete();assert.equal((await p).stopReason,'end_turn');await f.host.close();
 });
}
test('actors: unexpected request exit rejects outstanding work and releases listeners without cancelling DSH',async()=>{
 let crash;const observe=config=>mergeConfigs(config,{afterStart(){if(this.name==='mira:r1')crash=()=>this.exit('injected');}});
 const f=fixture(ActorHost,1000,[observe]);await f.attach();let cancelled=0;f.ctx.sessionController.cancel=()=>cancelled++;
 const a=f.prompt(),b=f.prompt('mira','r2');const aa=assert.rejects(a,/exited/),bb=assert.rejects(b,/exited/);await tick();crash();await Promise.all([aa,bb]);await tick();assert.equal(f.host.controllers.size,0,'failed session must retire without requiring close');
 await assert.rejects(f.host.close(),/exited/);assert.equal(f.calls.length,1);assert.equal(cancelled,0);assert.equal(f.events.listenerCount('session/event'),0);assert.equal(f.events.listenerCount('agent/inbox/claimed'),0);
});
for(const Host of [ActorHost])test(Host.name+': non-Error rejections remain failures at admission and cancellation',async()=>{
 const f=fixture(Host);await f.attach();f.ctx.sessionController.prompt=async()=>{throw undefined;};
 await f.prompt().then(()=>assert.fail('admission rejection became success'),e=>assert.equal(e,undefined));
 f.ctx.sessionController.prompt=async()=>({accepted:true});const p=f.prompt('mira','r2');await tick();f.claim('mira','r2');
 f.ctx.sessionController.cancel=()=>{throw null;};
 await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r2'}).then(()=>assert.fail('cancel rejection became success'),e=>assert.equal(e,null));
 f.complete();assert.equal((await p).stopReason,'end_turn');await f.host.close();
});
for(const Host of [ActorHost]){
 test(Host.name+': draining waits for requests even when desktop idle resolves immediately; timers are released',async()=>{
  const f=fixture(Host,60000);await f.host.attach({sessionId:'mira',clientId:'mira-client',cwd:process.cwd(),mcpServers:[{name:'first'},{name:'last'}]});
  const timers=()=>process.getActiveResourcesInfo().filter(x=>x==='Timeout').length,baseline=timers();
  f.agents.get('mira').whenIdle=async()=>{};const p=f.prompt();await tick();let ended=false;
  const closing=f.host.close().then(()=>ended=true);await tick();assert.equal(ended,false);assert.deepEqual(f.disposed,[]);
  f.claim();f.complete();await p;await closing;await tick();assert.equal(timers(),baseline);assert.deepEqual(f.disposed,[['mira','last'],['mira','first']]);
 });
 test(Host.name+': unclaimed events cannot complete a request and later human ownership is retained',async()=>{
  const f=fixture(Host);await f.attach();const p=f.prompt();let done=false;void p.then(()=>done=true);await tick();
  f.emit('mira','turn/end',{reason:{kind:'completed'}});await tick();assert.equal(done,false);
  f.claim();f.emit('mira','session/title',undefined);f.claim('mira','human',9);f.complete('mira','ours');
  assert.equal((await p).response,'ours');await f.host.close();
 });
 test(Host.name+': attachment result and provider errors remain intact; malformed blocks never enter queue',async()=>{
  const f=fixture(Host);const original=f.ctx.sessionController.resolveAgent,error=Error('lookup failed');
  f.ctx.sessionController.resolveAgent=async()=>({error,agent:f.agents.get('mira')});await assert.rejects(f.attach(),e=>e===error);
  f.ctx.sessionController.resolveAgent=async()=>({});await assert.rejects(f.attach(),/Session unavailable/);
  f.ctx.sessionController.resolveAgent=original;assert.deepEqual(await f.attach(),{sessionId:'mira'});
  for(const bad of [null,{type:'audio',mimeType:'image/png',data:'aGk='}])assert.throws(()=>f.host.prompt({sessionId:'mira',clientId:'mira-client',requestId:'bad',prompt:[bad]}),/nonempty/);
  await f.host.close();
 });
}
test('actors: native stop drains requests after detach/reattach; a later unexpected controller exit is visible',async()=>{
 let stop;const observe=config=>mergeConfigs(config,{beforeStart(){if(this.name==='mira')stop=()=>this.self.stop();}});
 const f=fixture(ActorHost,1000,[observe]);await f.attach();await f.host.detach({sessionId:'mira',clientId:'mira-client'});assert.equal(f.host.controllers.size,0);
 await f.attach();const a=f.prompt(),b=f.prompt('mira','r2');await tick();const stopping=stop();
 f.claim();f.complete();await a;await tick();f.claim('mira','r2',2);f.complete('mira','second',2);await b;assert.equal(await stopping,true);await tick();
 assert.equal(f.host.closing,true);assert.equal(f.host.controllers.size,0);await assert.rejects(f.host.close(),/Session actor exited unexpectedly/);
});
for(const Host of [ActorHost])test(Host.name+': a peer claim never grants permission to cancel the desktop turn',async()=>{
 const f=fixture(Host);await f.attach();let cancellations=0;f.ctx.sessionController.cancel=()=>cancellations++;
 const p=f.prompt();await tick();f.claim('ivo','r1');
 await assert.rejects(f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),/being admitted|no longer owns/);assert.equal(cancellations,0);
 f.claim();f.complete();await p;await f.host.close();
});
test('actors: request loss fails its own persona while an admitted peer completes',async()=>{
 let crash;const observe=config=>mergeConfigs(config,{afterStart(){if(this.name==='mira:r1')crash=()=>this.exit('injected');}});
 const f=fixture(ActorHost,1000,[observe]);await f.attach();await f.attach('ivo');
 const a=f.prompt(),b=f.prompt('ivo','peer');const failed=assert.rejects(a,/exited/);let peerSettled=false;void b.then(()=>peerSettled=true,()=>peerSettled=true);
 await tick();crash();await failed;await tick();assert.equal(peerSettled,false);assert.throws(()=>f.prompt('ivo','new'),/closing/);
 f.claim('ivo','peer');f.complete('ivo','preserved');assert.equal((await b).response,'preserved');await assert.rejects(f.host.close(),/exited/);
});
test('actors: admission child exiting without its result is surfaced without retry',async()=>{
 const drop=config=>mergeConfigs(config,{onEmit(msg){if(this.name==='mira:r1:admission'&&msg.type==='OP')msg.type='LOST';}});
 const f=fixture(ActorHost,1000,[drop]);await f.attach();await assert.rejects(f.prompt(),/DSH operation actor exited without a result/);assert.equal(f.calls.length,1);await f.host.close();
});
test('actors: request owns state, cancellation uses messages, and close waits for a late acknowledgement',async()=>{
 const processes=new Map(),messages=[];
 const inspect=config=>mergeConfigs(config,{afterStart(){processes.set(this.name,this.self);},onMessage(msg){messages.push([this.name,msg.type]);}});
 const f=fixture(ActorHost,1000,[inspect]),removed=Promise.withResolvers();await f.attach();
 f.ctx.sessionController.updateQueue=()=>removed.promise;
 const p=f.prompt();await tick();const child=processes.get('mira:r1');
 assert.equal(child.state.started,true);assert.equal('started' in f.host.tasks.get('r1'),false);assert.equal('cancelled' in f.host.tasks.get('r1'),false);
 assert.deepEqual(Object.keys(child.$reflection),[]);
 f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancelling=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});await tick();
 f.claim();f.complete();assert.equal((await p).response,'answer');
 assert.equal(child.state.sent,true);assert.equal(child.state.operations.size,1);
 let closed=false;const closing=f.host.close().then(()=>closed=true);await tick();assert.equal(closed,false);assert.deepEqual(f.disposed,[]);
 removed.resolve();assert.deepEqual(await cancelling,{cancelled:true});f.agents.get('mira').inbox.nextTurn=[];await closing;
 assert.ok(messages.some(([name,type])=>name==='mira:r1'&&type==='CANCEL'));assert.equal(processes.get('mira').state.cancellations.size,0);assert.equal(f.host.replies.size,0);assert.equal(f.events.listenerCount('session/event'),0);
});
for(const Host of [ActorHost])test(Host.name+': immediate human claim prevents running cancellation',async()=>{
 const f=fixture(Host);await f.attach();let cancels=0;f.ctx.sessionController.cancel=()=>cancels++;
 const p=f.prompt();await tick();f.claim();f.claim('mira','human',9);
 await assert.rejects(f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),/no longer owns/);assert.equal(cancels,0);
 f.complete();assert.equal((await p).response,'answer');await f.host.close();
});
for(const Host of [ActorHost])test(Host.name+': close drains a cancellation acknowledgement after the prompt has completed',async()=>{
 const f=fixture(Host),gate=Promise.withResolvers();await f.attach();f.ctx.sessionController.updateQueue=()=>gate.promise;
 const p=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancel=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});await tick();f.claim();f.complete();await p;
 let ended=false;const closing=f.host.close().then(()=>ended=true);await tick();
 try{assert.equal(ended,false);assert.deepEqual(f.disposed,[]);}finally{gate.resolve();await cancel;await closing;}
});
test('actors: native ownership changing before CANCEL is applied cannot cancel a human turn',async()=>{
 let f;const takeover=config=>mergeConfigs(config,{onMessage(msg){if(this.name==='mira:r1'&&msg.type==='CANCEL')f.claim('mira','human',9);}});
 f=fixture(ActorHost,1000,[takeover]);await f.attach();let cancels=0;f.ctx.sessionController.cancel=()=>cancels++;
 const p=f.prompt();await tick();f.claim();await tick();
 await assert.rejects(f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),/no longer owns/);assert.equal(cancels,0);
 f.complete();await p;await f.host.close();
});
test('actors: next request starts before previous cancellation acknowledgement, without keeping old listeners',async()=>{
 const f=fixture(ActorHost),gate=Promise.withResolvers();await f.attach();f.ctx.sessionController.updateQueue=()=>gate.promise;
 const first=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancelled=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});await tick();const second=f.prompt('mira','r2');await tick();f.claim();f.complete();await first;await tick();
 assert.equal(f.calls.length,2);assert.equal(f.events.listenerCount('session/event'),1);assert.equal(f.events.listenerCount('agent/inbox/claimed'),1);
 f.agents.get('mira').inbox.nextTurn=[];f.claim('mira','r2',2);f.complete('mira','second',2);assert.equal((await second).response,'second');
 gate.resolve();assert.deepEqual(await cancelled,{cancelled:true});await f.host.close();
});
test('actors: request loss rejects outstanding cancellation acknowledgement',async()=>{
 let crash;const capture=config=>mergeConfigs(config,{afterStart(){if(this.name==='mira:r1')crash=()=>this.exit('injected');}});
 const f=fixture(ActorHost,1000,[capture]),gate=Promise.withResolvers();await f.attach();f.ctx.sessionController.updateQueue=()=>gate.promise;
 const p=f.prompt();const failed=assert.rejects(p,/exited/);await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancelled=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});const rejected=assert.rejects(cancelled,/exited/);await tick();crash();gate.resolve();await Promise.all([failed,rejected]);assert.equal(f.host.replies.size,0);
 f.agents.get('mira').inbox.nextTurn=[];await assert.rejects(f.host.close(),/exited/);
});
test('actors: request loss does not reject a peer cancellation acknowledgement',async()=>{
 let crash;const capture=config=>mergeConfigs(config,{afterStart(){if(this.name==='mira:r1')crash=()=>this.exit('injected');}});
 const f=fixture(ActorHost,1000,[capture]),gates={mira:Promise.withResolvers(),ivo:Promise.withResolvers()};await f.attach();await f.attach('ivo');
 f.ctx.sessionController.updateQueue=({sessionId})=>gates[sessionId].promise;
 const a=f.prompt(),b=f.prompt('ivo','r2');const failed=assert.rejects(a,/exited/);await tick();
 for(const [id,rid] of [['mira','r1'],['ivo','r2']])f.agents.get(id).inbox.nextTurn=[{id:'q',source:{rpcId:rid}}];
 const ca=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),cb=f.host.cancel({sessionId:'ivo',clientId:'ivo-client',requestId:'r2'});
 const rejected=assert.rejects(ca,/exited/);let peerDone=false;void cb.then(()=>peerDone=true,()=>peerDone=true);await tick();crash();gates.mira.resolve();await Promise.all([failed,rejected]);await tick();assert.equal(peerDone,false);
 gates.ivo.resolve();assert.deepEqual(await cb,{cancelled:true});assert.equal((await b).stopReason,'cancelled');for(const agent of f.agents.values())agent.inbox.nextTurn=[];await assert.rejects(f.host.close(),/exited/);
});
for(const Host of [ActorHost])test(Host.name+': cancelling a waiting request never advances past the active request',async()=>{
 const f=fixture(Host);await f.attach();const first=f.prompt(),second=f.prompt('mira','r2'),third=f.prompt('mira','r3');await tick();
 assert.deepEqual(await f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r2'}),{cancelled:true});await tick();assert.equal(f.calls.length,1);
 f.claim();f.complete();await first;assert.equal((await second).stopReason,'cancelled');await tick();assert.equal(f.calls.length,2);assert.equal(f.calls[1].requestId,'r3');
 f.claim('mira','r3',3);f.complete('mira','third',3);assert.equal((await third).response,'third');await f.host.close();
});
test('actors: a long-lived host releases detached session bookkeeping across distinct session IDs',async()=>{
 const f=fixture(ActorHost);for(let i=0;i<100;i++){const id='temporary-'+i;f.agents.set(id,{...f.agents.get('mira'),session:{id}});await f.attach(id);await f.host.detach({sessionId:id,clientId:id+'-client'});}
 await tick();assert.equal(f.host.controllers.size,0);assert.equal(f.host.expected.size,0);assert.equal(f.host.sessions.size,0);assert.equal(f.disposed.length,100);await f.host.close();
});

test('completed peer replies cannot evict or duplicate an unfinished request',async t=>{
  const f=fixture(ActorHost,10000);await f.attach();await f.attach('ivo');
  t.after(async()=>{f.complete('mira','cleanup');await tick();for(const actor of f.host.controllers.values())actor.forceStop({cascade:true});});
  const held=f.prompt('mira','held');await tick();f.claim('mira','held');
  for(let i=0;i<1001;i++) {
    const id='peer-'+i,p=f.prompt('ivo',id);await tick();f.claim('ivo',id,i+1);f.complete('ivo','done',i+1);await p;
  }
  assert.equal(f.host.tasks.size,1000,'completed replies must still be evicted while a peer remains pending');
  assert.strictEqual(f.host.tasks.get('held')?.promise,held,'unfinished request must remain in the deduplication cache');
  assert.strictEqual(f.prompt('mira','held'),held,'same unfinished request must retain its original result promise');
  assert.equal(f.calls.filter(p=>p.sessionId==='mira').length,1,'native request must not be repeated');
  f.complete('mira','held result');await held;await f.host.close();
});

test('cancellation racing a completed child result always receives an acknowledgement without cancelling DSH',async t=>{
 let f,cancellation;const messages=[];
 const race=config=>mergeConfigs(config,{onMessage(msg){messages.push([this.name,msg.type]);},onEmit(msg){if(this.name==='mira:r1'&&msg.type==='RESULT')cancellation=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});}});
 f=fixture(ActorHost,1000,[race]);t.after(()=>{for(const actor of f.host.controllers.values())actor.forceStop({cascade:true});});await f.attach();let nativeCancels=0;f.ctx.sessionController.cancel=()=>nativeCancels++;
 const p=f.prompt();await tick();f.claim();f.complete();assert.equal((await p).response,'answer');await tick();assert(cancellation);
 const result=await Promise.race([cancellation,delay(200).then(()=>({missing:true}))]);assert.deepEqual(result,{cancelled:false},JSON.stringify(messages));assert.equal(nativeCancels,0);assert.equal(f.host.replies.size,0);await f.host.close();
});

test('request loss after its result rejects a still-pending cancellation acknowledgement',async()=>{
 let crash;const capture=config=>mergeConfigs(config,{afterStart(){if(this.name==='mira:r1')crash=()=>this.exit('injected');}});
 const f=fixture(ActorHost,1000,[capture]),gate=Promise.withResolvers();await f.attach();f.ctx.sessionController.updateQueue=()=>gate.promise;
 const prompt=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancellation=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});
 const outcome=cancellation.then(value=>({value}),error=>({error}));await tick();f.claim();f.complete();assert.equal((await prompt).response,'answer');
 crash();gate.resolve();f.agents.get('mira').inbox.nextTurn=[];await tick();
 const result=await Promise.race([outcome,delay(200).then(()=>({missing:true}))]);
 assert.match(String(result.error),/Request actor exited before cancellation acknowledgement/);assert.equal(f.host.replies.size,0);assert.equal(f.host.controllers.get('mira').state.cancellations.size,0);await f.host.close();
});

test('cancellation queued behind the result is answered by the controller while the child is retiring',async t=>{
 let f,cancellation;const retirement=Promise.withResolvers();
 const order=config=>mergeConfigs(config,{async onMessage(msg){
  if(this.name==='mira'&&msg.type==='RESULT')cancellation=f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'});
  if(this.name==='mira:r1'&&msg.type==='RETIRE')await retirement.promise;
 }});
 f=fixture(ActorHost,1000,[order]);t.after(()=>{retirement.resolve();for(const actor of f.host.controllers.values())actor.forceStop({cascade:true});});await f.attach();let cancels=0;f.ctx.sessionController.cancel=()=>cancels++;
 const prompt=f.prompt();await tick();f.claim();f.complete();assert.equal((await prompt).response,'answer');
 const result=await Promise.race([cancellation,delay(200).then(()=>({missing:true}))]);assert.deepEqual(result,{cancelled:false});assert.equal(cancels,0);assert.equal(f.host.replies.size,0);
 retirement.resolve();await f.host.close();
});

test('production constructor defaults support attachment, completion and idle actor shutdown',async()=>{
 class DefaultHost extends ActorHost {constructor(ctx,mount){super(ctx,mount);}}
 const f=fixture(DefaultHost);await f.attach();const prompt=f.prompt();await tick();f.claim();f.complete();assert.equal((await prompt).response,'answer');await tick();
 assert.equal(await f.host.controllers.get('mira').stop(),true);await tick();assert.equal(f.host.controllers.size,0);await assert.rejects(f.host.close(),/Session actor exited unexpectedly/);
});

test('a failed cancellation acknowledgement arriving after completion still allows drain to finish',async t=>{
 const f=fixture(ActorHost),gate=Promise.withResolvers();t.after(()=>{gate.resolve();for(const actor of f.host.controllers.values())actor.forceStop({cascade:true});});await f.attach();f.ctx.sessionController.updateQueue=()=>gate.promise;
 const prompt=f.prompt();await tick();f.agents.get('mira').inbox.nextTurn=[{id:'q',source:{rpcId:'r1'}}];
 const cancelled=assert.rejects(f.host.cancel({sessionId:'mira',clientId:'mira-client',requestId:'r1'}),/removal failed/);await tick();f.claim();f.complete();await prompt;
 f.agents.get('mira').inbox.nextTurn=[];let closed=false;const closing=f.host.close().then(()=>closed=true);await tick();assert.equal(closed,false);
 gate.reject(Error('removal failed'));await cancelled;await closing;assert.equal(f.host.replies.size,0);assert.equal(f.events.listenerCount('session/event'),0);
});
