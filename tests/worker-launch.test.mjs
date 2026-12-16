import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {fstatSync} from 'node:fs';
import {mkdtemp,readFile,stat,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {acquire} from '../src/runtime/lock.ts';
test('worker launch respects the singleton, separates logs from SQLite and closes descriptors on success or spawn failure',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-launch.sqlite3-')),database=join(root,'.runtime/reporting.sqlite3'),calls=[];let failure=null;
 t.after(()=>rm(root,{recursive:true,force:true}));
 t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:{ROOT:root,DATABASE:database}});
 t.mock.module('node:child_process',{namedExports:{spawn(command,args,options){const child=new EventEmitter();child.unref=()=>{child.unreferenced=true;};calls.push({command,args,options,child});queueMicrotask(()=>child.emit(failure?'error':'spawn',failure));return child;}}});
 const {ensureWorker}=await import('../src/worker/launch.ts?launch-resources');
 await ensureWorker();assert.equal(calls.length,1);const first=calls[0];assert.equal(first.command,process.execPath);assert.deepEqual(first.args,[join(root,'dist/worker/main.js')]);assert.equal(first.options.cwd,root);assert.equal(first.options.detached,true);assert.equal(first.options.stdio[0],'ignore');assert.equal(first.options.stdio[1],first.options.stdio[2]);assert.equal(first.child.unreferenced,true);
 assert.throws(()=>fstatSync(first.options.stdio[1]),{code:'EBADF'});assert.equal(await readFile(join(root,'.runtime/reporting.log'),'utf8'),'');await assert.rejects(stat(database),{code:'ENOENT'});
 const held=await acquire(join(root,'.runtime/reporting.lock'));try{await ensureWorker();assert.equal(calls.length,1);}finally{await held.close();}
 failure=Error('spawn unavailable');await assert.rejects(ensureWorker(),/spawn unavailable/);assert.equal(calls.length,2);assert.throws(()=>fstatSync(calls[1].options.stdio[1]),{code:'EBADF'});assert.equal(calls[1].child.unreferenced,undefined);
});
