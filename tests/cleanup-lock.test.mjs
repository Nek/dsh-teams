import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {projectLock} from '../src/cleanup/project-lock.ts';
test('project locks isolate paths and runtime roots while serializing the same project',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-cleanup-lock-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=await projectLock(root,'/project'),b=await projectLock(root,'/other',true),c=await projectLock(join(root,'another-runtime'),'/project',true);
 assert(b);assert(c);assert.equal(await projectLock(root,'/project',true),null);
 let granted=false;const waiting=projectLock(root,'/project').then(lock=>{granted=true;return lock;});await delay(30);assert.equal(granted,false);await a.close();const next=await waiting;assert(next);assert.equal(granted,true);await next.close();await b.close();await c.close();
});


test('project locking interoperates with an independently held persisted lock file',async t=>{
 const {openSync,closeSync}=await import('node:fs'),ext=await import('fs-ext');const root=await mkdtemp(join(tmpdir(),'dsh-lock-contract-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'.runtime/project-locks'),{recursive:true});
 const fd=openSync(join(root,'.runtime/project-locks/ea0135bca5e3bd815f5b7b8f8c83d86f584697bc29e0cc3b30937153abef2844.lock'),'a');ext.default.flockSync(fd,'ex');
 try{const contender=await projectLock(root,'/project',true);if(contender)await contender.close();assert.equal(contender,null);}finally{closeSync(fd);}
});
