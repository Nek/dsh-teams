import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promisify} from 'node:util';
let serial=0;
async function fixture(t,options={}) {
 const calls=[],signals=new Map(),finished=Promise.withResolvers();
 const job={project:'/fixture/project',persona:'mira',content:'[{"type":"text","text":"saved input"}]',id:'saved-job',session:'saved-session'};
 const persona={sessionId:'current-session'};
 const lock={async close(){calls.push('unlock');}},store={recover(){calls.push('recover');if(options.recoverError)throw options.recoverError;},close(){calls.push('close');}};
 t.mock.module('node:fs/promises',{namedExports:{mkdir:async()=>{},writeFile:async(path,value)=>calls.push(['pid',path,value])}});
 const execFile=()=>assert.fail('expected promise API');execFile[promisify.custom]=async(command,args,opts)=>{calls.push(['exec',command,args,opts]);if(options.queueError)throw options.queueError;return {stdout:'  queue receipt\n',stderr:''};};
 t.mock.module('node:child_process',{namedExports:{execFile}});
 t.mock.module('../src/runtime/paths.ts',{namedExports:{DATABASE:'/fixture/runtime/reporting.sqlite3'}});
 t.mock.module('../src/runtime/lock.ts',{namedExports:{acquire:async(path,nonblocking)=>{calls.push(['lock',path,nonblocking]);return options.duplicate?null:lock;}}});
 t.mock.module('../src/reporting/store.ts',{namedExports:{Store:class{constructor(path){calls.push(['store',path]);if(options.constructError)throw options.constructError;return store;}}}});
 t.mock.module('../src/team/prompt.ts',{namedExports:{load:async project=>{calls.push(['load',project]);return {manifest:{personas:{mira:persona}}};},prompt:async(...args)=>{calls.push(['prompt',...args]);return {response:'done',stopReason:'end_turn'};}}});
 t.mock.module('../src/worker/launch.ts',{namedExports:{workerPath:extension=>'/fixture/runtime/reporting'+extension}});
 let io;
 t.mock.module('../src/worker/actors.ts',{namedExports:{startWorker:async value=>{calls.push('start');io=value;return {done:finished.promise,drain:async()=>{calls.push('drain');if(options.drainError)throw options.drainError;}};}}});
 t.mock.method(process,'once',(signal,handler)=>{signals.set(signal,handler);return process;});
 t.mock.method(process,'off',(signal,handler)=>{assert.equal(signals.get(signal),handler);signals.delete(signal);return process;});
 const running=import('../src/worker/main.ts?entry-boundary='+serial++);void running.catch(()=>{});
 return {calls,signals,finished,running,job,persona,get io(){return io;}};
}
async function ready(f){for(let i=0;i<100&&!f.io;i++)await new Promise(r=>setImmediate(r));assert(f.io,'worker started');}

test('worker entrypoint takes a nonblocking lock and a duplicate never opens storage or registers signals',async t=>{
 const f=await fixture(t,{duplicate:true});await f.running;assert.deepEqual(f.calls,[['lock','/fixture/runtime/reporting.lock',true]]);assert.equal(f.signals.size,0);
});
for(const phase of ['construct','recover'])test('worker releases its lock when storage '+phase+' fails',async t=>{
 const error=Error(phase+' failed');const f=await fixture(t,{[phase+'Error']:error});await assert.rejects(f.running,e=>e===error);
 assert.deepEqual(f.calls.at(-1),'unlock');assert.equal(f.calls.includes('close'),phase==='recover');assert(!f.calls.includes('start'));assert.equal(f.signals.size,0);
});
test('worker uses saved routing, bounds queue execution and releases both signal handlers and storage after failure',async t=>{
 const f=await fixture(t);await ready(f);assert(f.calls.indexOf('recover')<f.calls.indexOf('start'));
 assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='pid'),['pid','/fixture/runtime/reporting.pid',String(process.pid)]);
 assert.deepEqual(await f.io.execute(f.job),{response:'done',stopReason:'end_turn'});
 assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='prompt'),['prompt',f.persona,[{type:'text',text:'saved input'}],'saved-job','saved-session']);
 assert.equal(await f.io.send('saved-thread','saved report'),'queue receipt');assert.deepEqual(f.calls.find(c=>Array.isArray(c)&&c[0]==='exec'),['exec','codex',['queue','--thread','saved-thread','--message','saved report'],{timeout:30000}]);
 assert.deepEqual([...f.signals.keys()],['SIGTERM','SIGINT']);f.signals.get('SIGTERM')();f.signals.get('SIGINT')();assert.equal(f.calls.filter(c=>c==='drain').length,2);
 const error=Error('worker lane failed');f.finished.reject(error);await assert.rejects(f.running,e=>e===error);assert.deepEqual(f.calls.slice(-2),['close','unlock']);assert.equal(f.signals.size,0);
});
test('queue errors propagate and a rejected signal drain cannot skip final cleanup or hide the worker failure',async t=>{
 const queueError=Error('queue timed out'),drainError=Error('drain failed');const f=await fixture(t,{queueError,drainError});await ready(f);
 await assert.rejects(f.io.send('thread','message'),e=>e===queueError);f.signals.get('SIGTERM')();await new Promise(r=>setImmediate(r));f.finished.reject(drainError);await assert.rejects(f.running,e=>e===drainError);assert.equal(f.signals.size,0);assert.deepEqual(f.calls.slice(-2),['close','unlock']);
});

test('successful worker drain removes signal handlers and releases storage before the process lock',async t=>{
 const f=await fixture(t);await ready(f);f.signals.get('SIGTERM')();f.finished.resolve();await f.running;
 assert.equal(f.signals.size,0);assert.deepEqual(f.calls.slice(-3),['drain','close','unlock']);
});
