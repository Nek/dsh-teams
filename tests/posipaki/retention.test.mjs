import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const moduleUrl=process.env.POSIPAKI_MODULE ? pathToFileURL(process.env.POSIPAKI_MODULE).href : new URL('../../node_modules/posipaki/dist/index.js',import.meta.url).href;
const {defineActor}=await import(moduleUrl);
assert.equal(typeof global.gc,'function','Run with --expose-gc');
const tick=async()=>{for(let i=0;i<8;i++)await new Promise(setImmediate);};
async function collect(){for(let i=0;i<20;i++){await new Promise(setImmediate);global.gc();}}
// Definitions must outlive their processes: recreating definitions hides this leak.
const idle=defineActor({setup:payload=>payload,handlers:{},$reflectionMethods:{async read(){return this.state.marker;}}});
const natural=defineActor({setup:payload=>payload,handlers:{},afterStart(){this.exit();}});
const failed=defineActor({setup(payload){this.state=payload;throw Error('setup failed');},handlers:{}});
const crashed=defineActor({setup:payload=>payload,handlers:{CRASH(){this.exit();}},beforeEnd(){throw Error('cleanup hook failed');}});
async function ended(definition,how){
 const payload={marker:'released',data:new Uint8Array(8192)},weak=new WeakRef(payload);
 if(how==='failed')await assert.rejects(definition.spawn(payload),/setup failed/);
 else {
  const proc=await definition.spawn(payload);
  if(how==='stop')await proc.stop();
  if(how==='force')proc.forceStop();
  const waiting=proc.wait();
  if(how==='crash'){proc.send({type:'CRASH'});await assert.rejects(waiting,/cleanup hook failed/);}
  else await waiting;
 }
 return weak;
}
for(const [name,definition,how] of [['natural',natural,'natural'],['graceful stop',idle,'stop'],['forced stop',idle,'force'],['setup failure',failed,'failed'],['cleanup hook failure',crashed,'crash']]){
 test(name+' releases payload when process handles are dropped',async()=>{
  const control=await (async()=>new WeakRef({control:true}))();const weak=await ended(definition,how);await collect();
  assert.equal(control.deref(),undefined,'GC control was not collected');assert.equal(weak.deref(),undefined,'definition retained ended actor payload');
 });
}
test('live reflection stays bound to the correct process across GC and peer exit',async()=>{
 const a=await idle.spawn({marker:'a'}),b=await idle.spawn({marker:'b'});await collect();
 assert.equal(await a.$reflection.read(),'a');assert.equal(await b.$reflection.read(),'b');await a.stop();await collect();assert.equal(await b.$reflection.read(),'b');await b.stop();
});
test('a deliberately retained reflection method keeps its context usable, then releases it',async()=>{
 const retained=await (async()=>{const payload={marker:'held'},weak=new WeakRef(payload);const p=await idle.spawn(payload);const read=p.$reflection.read;await p.stop();return {read,weak};})();
 await collect();assert.equal(await retained.read(),'held');assert.ok(retained.weak.deref());retained.read=null;await collect();assert.equal(retained.weak.deref(),undefined);
});
const child=defineActor({setup:p=>p,afterStart(){this.exit();},handlers:{}});
const parent=defineActor({setup:()=>({}),handlers:{async RUN({payload}){await this.fork(child,payload,{name:'child'});}}});
test('ended child payload is collectible while its parent and definitions remain live',async()=>{
 const p=await parent.spawn();const weak=await(async()=>{const payload={marker:'child'};p.send({type:'RUN',payload});return new WeakRef(payload);})();
 await tick();assert.equal(p.children.length,0);await collect();assert.equal(weak.deref(),undefined);await p.stop();
});
test('a reused definition releases a batch of ended actors',async()=>{
 const refs=[];for(let n=0;n<100;n++)refs.push(await ended(natural,'natural'));await collect();assert.equal(refs.filter(w=>w.deref()).length,0);
});
test('parent cleanup does not swallow EXIT for other child subscribers',async()=>{
 const owner=defineActor({setup:()=>({child:null}),async afterStart(){this.state.child=await this.fork(idle,{marker:'observed'},{name:'observed'});},handlers:{}});
 const p=await owner.spawn();await tick();const child=p.state.child,seen=[];
 child.subscribe('message',msg=>{if(msg.type==='EXIT')seen.push('first');});
 child.subscribe('message',msg=>{if(msg.type==='EXIT')seen.push('second');});
 await child.stop();await tick();assert.deepEqual(seen,['first','second']);assert.equal(p.children.length,0);await p.stop();
});
