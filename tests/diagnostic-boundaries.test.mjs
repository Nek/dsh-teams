import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
test('opt-in diagnostic import has no effects; wait units, initial state and external deadlines are preserved',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-diagnostic-unit-')),output=join(root,'probe.json');t.after(()=>rm(root,{recursive:true,force:true}));const waits=[],calls=[];
 t.mock.module('node:timers/promises',{namedExports:{setTimeout:async ms=>waits.push(ms)}});let queueError=false;
 const exec=()=>{};exec[promisify.custom]=async(command,args,options)=>{calls.push([command,args,options]);if(command==='codex'){assert.equal(options.timeout,30000);if(queueError)throw Error('queue unavailable');return {stdout:' receipt \n'};}assert.equal(options.timeout,300000);if(args[1]==='start')assert.equal(JSON.parse(await readFile(output)).status,'waiting-for-idle');return {stdout:JSON.stringify(args[1]==='ask'?{sessionId:'session',response:'reply'}:{ok:true})};};
 t.mock.module('node:child_process',{namedExports:{execFile:exec}});const {probe}=await import('../src/diagnostics/probe-wakeup.ts?boundary');assert.deepEqual(calls,[]);
 await probe(root,'mira','00000000-0000-0000-0000-000000000001',output,2);assert.deepEqual(waits,[2000]);assert.equal(JSON.parse(await readFile(output)).queueReceipt,'receipt');
 queueError=true;await assert.rejects(probe(root,'mira','00000000-0000-0000-0000-000000000001',output),/queue unavailable/);assert.deepEqual(waits,[2000,15000]);assert.equal(JSON.parse(await readFile(output)).status,'failed');assert.equal(JSON.parse(await readFile(output)).error,'queue unavailable');
});
