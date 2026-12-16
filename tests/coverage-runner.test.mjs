import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realCoverage} from '../scripts/coverage.mjs';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('coverage excludes only generated Node mock bodies, retaining real modules, query imports and source maps',()=>{
 const result=['file:///repo/src/a.ts','file:///repo/src/a.ts?boundary=1','file:///repo/src/a.ts?node-test-mock=0','file:///repo/src/a.ts?version=1&node-test-mock=2','node:fs','','evalmachine.<anonymous>','file:///repo/src/node-test-mock.ts','file:///repo/src/b.ts?name=node-test-mock'].map(url=>({url,functions:[]}));
 const report={result,'source-map-cache':{source:'preserved'}};const filtered=realCoverage(report);
 assert.deepEqual(filtered.result,result.filter((_,i)=>i!==2&&i!==3));assert.equal(report.result.length,9);assert.deepEqual(filtered['source-map-cache'],report['source-map-cache']);
});

test('runner cleans stale coverage, reports failures, and only ratchets after tests and reporting both succeed',async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-coverage-runner-'));t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(root,'src'));
 await writeFile(join(root,'src/a.ts'),'fixture');
 const row=n=>Object.fromEntries(['lines','statements','functions','branches'].map(m=>[m,{covered:n,total:100}]));
 const names=['src/a.ts','scripts/install-adapter.mjs','scripts/check-privacy.mjs','scripts/check-coverage.mjs'];
 const baseline={total:row(80),...Object.fromEntries(names.map(n=>[n,row(80)]))};
 const summary={total:row(90),...Object.fromEntries(names.map(n=>[join(root,n),row(90)]))};
 const baselinePath=join(root,'coverage-baseline.json');await writeFile(baselinePath,JSON.stringify(baseline));
 const {writeFileSync,mkdirSync,existsSync,readFileSync}=await import('node:fs');let testsStatus=0,reportStatus=0,launchError,reportError;const calls=[];
 t.mock.module('node:child_process',{namedExports:{spawnSync:(command,args,options)=>{
  assert.equal(options.cwd,root);assert.equal(options.stdio,'inherit');calls.push([command,args]);
  if(command==='npm'){
   assert.deepEqual(args,['run','test:ts']);const dir=options.env.NODE_V8_COVERAGE;assert.equal(dir,join(root,'coverage/tmp'));assert(!existsSync(join(dir,'stale.json')));
   writeFileSync(join(dir,'raw.json'),JSON.stringify({result:[{url:'file:///repo/src/a.ts'},{url:'file:///repo/src/a.ts?node-test-mock=0'}]}));writeFileSync(join(dir,'other.txt'),'retain');
   return {status:testsStatus,error:launchError};
  }
  assert.equal(command,process.execPath);assert.deepEqual(args,[join(root,'node_modules/c8/bin/c8.js'),'report']);
  assert.deepEqual(JSON.parse(readFileSync(join(root,'coverage/tmp/raw.json'),'utf8')).result,[{url:'file:///repo/src/a.ts'}]);assert.equal(readFileSync(join(root,'coverage/tmp/other.txt'),'utf8'),'retain');
  writeFileSync(join(root,'coverage/coverage-summary.json'),JSON.stringify(summary));return {status:reportStatus,error:reportError};
 }}});
 const {coverage}=await import('../scripts/coverage.mjs?runner-test');
 for(const [testExit,reportExit] of [[1,0],[0,1],[null,0],[0,null]]){
  testsStatus=testExit;reportStatus=reportExit;mkdirSync(join(root,'coverage/tmp'),{recursive:true});writeFileSync(join(root,'coverage/tmp/stale.json'),'invalid');
  await assert.rejects(coverage(root),/baseline unchanged/);assert.deepEqual(JSON.parse(await readFile(baselinePath,'utf8')),baseline);
 }
 testsStatus=reportStatus=0;launchError=Error('cannot launch');await assert.rejects(coverage(root),/cannot launch/);launchError=undefined;
 reportError=Error('cannot report');await assert.rejects(coverage(root),/cannot report/);reportError=undefined;
 await coverage(root);assert.deepEqual(JSON.parse(await readFile(baselinePath,'utf8')).total,row(90));assert.equal(calls.filter(([command])=>command==='npm').length,7);
});

test('coverage CLI actually runs collection, reporting and automatic baseline persistence on a fresh checkout',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-coverage-cli-runner-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const {chmod}=await import('node:fs/promises');const {spawnSync}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 await mkdir(join(root,'src'));await mkdir(join(root,'bin'));await mkdir(join(root,'node_modules/c8/bin'),{recursive:true});await writeFile(join(root,'src/a.ts'),'fixture');
 const row=n=>Object.fromEntries(['lines','statements','functions','branches'].map(m=>[m,{covered:n,total:100}]));const names=['src/a.ts','scripts/install-adapter.mjs','scripts/check-privacy.mjs','scripts/check-coverage.mjs'];
 const baseline={total:row(80),...Object.fromEntries(names.map(n=>[n,row(80)]))};const summary={total:row(90),...Object.fromEntries(names.map(n=>[join(root,n),row(90)]))};
 await writeFile(join(root,'coverage-baseline.json'),JSON.stringify(baseline));await writeFile(join(root,'bin/npm'),'#!/bin/sh\ntest "$1" = run && test "$2" = test:ts && test -d "$NODE_V8_COVERAGE"\n');await chmod(join(root,'bin/npm'),0o755);
 await writeFile(join(root,'node_modules/c8/bin/c8.js'),'const fs=require("node:fs");if(process.argv[2]!=="report")process.exit(2);fs.writeFileSync("coverage/coverage-summary.json",'+JSON.stringify(JSON.stringify(summary))+');');
 const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/coverage.mjs',import.meta.url))],{cwd:root,encoding:'utf8',env:{...process.env,PATH:join(root,'bin')+':'+process.env.PATH}});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/improved baselines saved automatically/);assert.deepEqual(JSON.parse(await readFile(join(root,'coverage-baseline.json'),'utf8')).total,row(90));
});
