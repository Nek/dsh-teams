import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import * as actors from 'posipaki';
import {Store} from '../src/reporting/store.ts';
let serial=0;
async function until(check){for(let i=0;i<200;i++){if(check())return;await delay(5);}assert.fail('actor condition did not settle');}
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'dsh-supervision-'));const store=new Store(join(dir,'db'));store.bind('/p','mira','original','00000000-0000-0000-0000-000000000001');
 const handles=new Map(),control={exitBeforeRun:''};
 // Inject faults through real Posipaki lifecycle hooks; no production test hook.
 t.mock.module('posipaki',{namedExports:{defineMessages:actors.defineMessages,defineActor(config){return actors.defineActor({...config,beforeStart(){handles.set(this.name,this.self);},afterStart(){if(this.name===control.exitBeforeRun){this.exit('fixture child loss');return;}return config.afterStart?.call(this);}});}}});
 const {startWorker}=await import('../src/worker/actors.ts?supervision='+serial++);
 t.after(async()=>{for(const actor of handles.values())actor.forceStop({cascade:true});store.close();await rm(dir,{recursive:true,force:true});});
 return {store,handles,control,startWorker};
}
test('idle polling discovers later work and graceful drain releases both polling timers',async t=>{
 const f=await fixture(t);let calls=0;const baseline=process.getActiveResourcesInfo().filter(x=>x==='Timeout').length;
 const w=await f.startWorker({store:f.store,pollMs:10,execute:async()=>{calls++;return {response:'done',stopReason:'end_turn'};},send:async()=>''});
 await delay(20);const id=f.store.submit('/p','mira',[{}]);await until(()=>f.store.getJob(id).state==='completed');assert.equal(calls,1);await w.drain();assert.equal(process.getActiveResourcesInfo().filter(x=>x==='Timeout').length,baseline);
});
test('root drain waits for both independent effects and duplicate POLL messages cannot admit another job',async t=>{
 const f=await fixture(t),a=Promise.withResolvers(),b=Promise.withResolvers();t.after(()=>{a.resolve({response:'cleanup',stopReason:'end_turn'});b.resolve('cleanup');});
 const first=f.store.submit('/p','mira',[{}]),second=f.store.submit('/p','mira',[{}]);f.store.report('/p','mira','status','independent');let executions=0,sends=0;
 const w=await f.startWorker({store:f.store,execute:()=>{executions++;return a.promise;},send:()=>{sends++;return b.promise;}});await until(()=>executions===1&&sends===1);
 f.handles.get('reporting:jobs').send({type:'POLL'});await delay(5);assert.equal(executions,1);assert.equal(f.store.getJob(second).state,'pending');
 let ended=false;const stop=f.handles.get('reporting').stop().then(v=>{ended=true;return v;});await delay(5);assert.equal(ended,false);a.resolve({response:'done',stopReason:'end_turn'});await until(()=>f.store.getJob(first).state==='completed');assert.equal(ended,false);b.resolve('receipt');assert.equal(await stop,true);await w.done;assert.equal(f.store.getJob(second).state,'pending');
});
test('unexpected attempt exit leaves the claim recoverable and stops further admissions',async t=>{
 const f=await fixture(t);const first=f.store.submit('/p','mira',[{}]),second=f.store.submit('/p','mira',[{}]);f.control.exitBeforeRun='reporting:jobs:'+first;let calls=0;
 const w=await f.startWorker({store:f.store,execute:async()=>{calls++;return {response:'x',stopReason:'end_turn'};},send:async()=>''});await assert.rejects(w.done,/Worker attempt exited without a result; inspect uncertain work/);assert.equal(calls,0);assert.equal(f.store.getJob(first).state,'running');assert.equal(f.store.getJob(second).state,'pending');f.store.recover();assert.equal(f.store.getJob(first).state,'uncertain');
});
test('unexpected idle lane STOP is reported while the other lane drains its admitted delivery',async t=>{
 const f=await fixture(t),gate=Promise.withResolvers();t.after(()=>gate.resolve('cleanup'));f.store.report('/p','mira','status','held');let sends=0;
 const w=await f.startWorker({store:f.store,execute:async()=>assert.fail('no jobs'),send:()=>{sends++;return gate.promise;}});await until(()=>sends===1);let ended=false;const done=assert.rejects(w.done,/Worker lane exited unexpectedly/).then(()=>ended=true);
 assert.equal(await f.handles.get('reporting:jobs').stop(),true);await delay(5);assert.equal(ended,false);gate.resolve('receipt');await done;assert.equal(f.store.reports()[0].state,'queued');
});
test('claim failure is fatal, and a later delivery failure cannot replace the original persistence fault',async t=>{
 const f=await fixture(t);const original=f.store.claim.bind(f.store);f.store.claim=table=>{if(table==='jobs')throw Error('claim disk failure');return original(table);};const empty=await f.startWorker({store:f.store,execute:async()=>assert.fail('no admission'),send:async()=>''});await assert.rejects(empty.done,/claim disk failure/);
 f.store.claim=original;f.store.submit('/p','mira',[{}]);f.store.report('/p','mira','status','held');const a=Promise.withResolvers(),b=Promise.withResolvers();t.after(()=>{a.resolve({response:'cleanup',stopReason:'end_turn'});b.resolve('cleanup');});let active=0;
 f.store.finish=()=>{throw Error('first persistence failure');};f.store.delivery=()=>{throw Error('later persistence failure');};const w=await f.startWorker({store:f.store,execute:()=>{active++;return a.promise;},send:()=>{active++;return b.promise;}});await until(()=>active===2);a.resolve({response:'done',stopReason:'end_turn'});await delay(10);b.resolve('receipt');await assert.rejects(w.done,/first persistence failure/);
});

test('a job persistence fault drains a successful in-flight delivery and leaves later jobs pending',async t=>{
 const f=await fixture(t),jobGate=Promise.withResolvers(),reportGate=Promise.withResolvers();t.after(()=>{jobGate.resolve({response:'cleanup',stopReason:'end_turn'});reportGate.resolve('cleanup');});
 const first=f.store.submit('/p','mira',[{}]),second=f.store.submit('/p','mira',[{}]),report=f.store.report('/p','mira','status','already admitted');let jobs=0,reports=0;
 f.store.finish=()=>{throw Error('job disk failure');};
 const w=await f.startWorker({store:f.store,execute:()=>{jobs++;return jobGate.promise;},send:()=>{reports++;return reportGate.promise;}});await until(()=>jobs===1&&reports===1);
 let ended=false;const done=assert.rejects(w.done,/job disk failure/).then(()=>ended=true);jobGate.resolve({response:'done',stopReason:'end_turn'});await delay(10);assert.equal(ended,false);assert.equal(f.store.getJob(second).state,'pending');
 reportGate.resolve('accepted before drain');await done;assert.equal(f.store.reports().find(r=>r.id===report).state,'queued');assert.equal(f.store.reports().find(r=>r.id===report).receipt,'accepted before drain');assert.equal(f.store.getJob(first).state,'running');assert.equal(jobs,1);assert.equal(reports,1);
});

for(const interval of [undefined,25])test('idle lanes respect '+(interval??200)+'ms polling and stop polling after drain',async t=>{
 const f=await fixture(t);const original=f.store.claim.bind(f.store);let claims=0;f.store.claim=table=>{claims++;return original(table);};
 t.mock.timers.enable({apis:['setTimeout']});
 const w=await f.startWorker({store:f.store,pollMs:interval,execute:async()=>assert.fail('no jobs'),send:async()=>assert.fail('no reports')});
 for(let i=0;i<50&&claims<2;i++){t.mock.timers.tick(0);await new Promise(r=>setImmediate(r));}assert.equal(claims,2);
 t.mock.timers.tick((interval??200)-1);await new Promise(r=>setImmediate(r));assert.equal(claims,2);
 t.mock.timers.tick(1);for(let i=0;i<50&&claims<4;i++)await new Promise(r=>setImmediate(r));assert.equal(claims,4);
 await w.drain();t.mock.timers.tick(1000);await new Promise(r=>setImmediate(r));assert.equal(claims,4);
});

test('an idle jobs lane ignores a duplicate result after the attempt exits', async t => {
  const f = await fixture(t);
  const finish = t.mock.method(f.store, 'finish');
  const id = f.store.submit('/p', 'mira', [{}]);
  const worker = await f.startWorker({
    store: f.store,
    execute: async () => ({response: 'done', stopReason: 'end_turn'}),
    send: async () => ''
  });
  await until(() => f.store.getJob(id).state === 'completed' && f.handles.get('reporting:jobs').children.length === 0);
  f.handles.get('reporting:jobs').send({type: 'RESULT', outcome: {error: 'late result'}});
  await worker.drain();
  assert.equal(finish.mock.callCount(), 1);
  assert.equal(f.store.getJob(id).state, 'completed');
});
