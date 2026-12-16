// Negative controls modify only disposable copies of the installed third-party package.
import assert from 'node:assert/strict';
import {cp, mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const here=fileURLToPath(new URL('.',import.meta.url));
const source=fileURLToPath(new URL('../../node_modules/posipaki/dist/',import.meta.url));
const cases={
 'strong-context-map':[/actorCtxMap =[^;]*?new WeakMap\(\)/g,match=>match.replace('new WeakMap()','new Map()')],
 'retained-child-subscription':[/this\.pvtAdoptUnsubs\.delete\(sender\.fromId\);/g,()=> ''],
 'unsubscribe-during-exit-delivery':[/queueMicrotask\(unsub\)/g,()=> 'unsub()']
};
for(const [name,[pattern,replace]] of Object.entries(cases)){
 const root=await mkdtemp(join(tmpdir(),'posipaki-control-'));
 try{
  const dist=join(root,'dist');await cp(source,dist,{recursive:true});let changed=0;
  for(const path of await readdir(dist,{recursive:true}))if(path.endsWith('.js')){
   const file=join(dist,path),text=await readFile(file,'utf8');
   const mutated=text.replace(pattern,match=>{changed++;return replace(match);});
   if(mutated!==text)await writeFile(file,mutated);
  }
  assert(changed,`${name}: mutation did not apply`);
  const result=spawnSync(process.execPath,['--expose-gc','--test','--test-timeout=5000',join(here,'retention.test.mjs')],{env:{...process.env,POSIPAKI_MODULE:join(dist,'index.js')},encoding:'utf8',timeout:30000});
  assert.equal(result.error,undefined,`${name}: runner failed`);
  assert.notEqual(result.status,0,`${name}: survived`);
  assert.match(result.stdout+result.stderr,/AssertionError/,`${name}: no behavioral assertion failed`);
  console.log(`${name}: detected by an assertion (${changed} replacements)`);
 }finally{await rm(root,{recursive:true,force:true});}
}
