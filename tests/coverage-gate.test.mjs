import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ratchet} from '../scripts/check-coverage.mjs';
const metrics=['lines','statements','functions','branches'];
const row=(covered=80,total=100)=>Object.fromEntries(metrics.map(m=>[m,{covered,total}]));
const base=()=>({total:row(),'src/a.ts':row()});
test('each improved metric ratchets automatically while unchanged ratios keep their baseline',()=>{
 const baseline=base(),current=base();current.total.lines={covered:81,total:100};current['src/a.ts'].lines={covered:82,total:100};current['src/a.ts'].functions={covered:160,total:200};
 const next=ratchet(current,baseline,['src/a.ts']);assert.equal(next.total.lines.covered,81);assert.equal(next['src/a.ts'].lines.covered,82);assert.deepEqual(next['src/a.ts'].functions,{covered:80,total:100});assert.deepEqual(baseline,base());
 assert.throws(()=>ratchet(base(),next,['src/a.ts']),/regressed/);
});
test('regression in any file or aggregate metric fails without partially updating the baseline',()=>{
 for(const path of ['total','src/a.ts'])for(const metric of metrics){const baseline=base(),current=base();current.total.lines={covered:90,total:100};current[path][metric]={covered:79,total:100};assert.throws(()=>ratchet(current,baseline,['src/a.ts']),/regressed/);assert.deepEqual(baseline,base());}
 const diluted=base();diluted['src/a.ts'].branches={covered:80,total:101};assert.throws(()=>ratchet(diluted,base(),['src/a.ts']),/regressed/);
});
test('missing files, empty reports, malformed counts and excluded source fail closed',()=>{
 for(const current of [{}, {total:row()}, {'src/a.ts':row()}, {...base(),'extra.ts':row()}])assert.throws(()=>ratchet(current,base(),['src/a.ts']));
 for(const invalid of [null,{}, {covered:-1,total:100},{covered:101,total:100},{covered:1,total:0},{covered:NaN,total:100},{covered:1.5,total:100},{covered:1,total:Infinity}]){
  const current=base();current['src/a.ts'].lines=invalid;assert.throws(()=>ratchet(current,base(),['src/a.ts']));
 }
 assert.throws(()=>ratchet({total:row()},base(),[]));
 const empty=base();for(const p of Object.keys(empty))empty[p]=row(0,0);assert.throws(()=>ratchet(empty,base(),['src/a.ts']),/empty/);
 assert.throws(()=>ratchet(base(),{},['src/a.ts']),/baseline/);
});
test('new files meet the previous aggregate baseline; removed files retire only after passing',()=>{
 const current={...base(),'src/new.ts':row(79)};assert.throws(()=>ratchet(current,base(),['src/a.ts','src/new.ts']),/regressed/);
 current['src/new.ts']=row(90);const added=ratchet(current,base(),['src/a.ts','src/new.ts']);assert.deepEqual(added['src/new.ts'],row(90));
 const removed=ratchet(base(),added,['src/a.ts']);assert(!('src/new.ts' in removed));
 const types=base();types['src/a.ts'].functions={covered:0,total:0};assert.deepEqual(ratchet(types,base(),['src/a.ts'])['src/a.ts'].functions,{covered:0,total:0});
});

test('file gate persists increases automatically, keeps failed baselines untouched, and rejects missing source coverage',async t=>{
 const {mkdtemp,mkdir,writeFile,readFile,rm}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const {checkCoverage}=await import('../scripts/check-coverage.mjs');
 const root=await mkdtemp(join(tmpdir(),'dsh-coverage-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'src'));await mkdir(join(root,'coverage'));await writeFile(join(root,'src/a.ts'),'export const a=1;');
 const names=['src/a.ts','scripts/install-adapter.mjs','scripts/check-privacy.mjs','scripts/check-coverage.mjs'];
 const baseline={total:row(),...Object.fromEntries(names.map(n=>[n,row()]))};const report=()=>({total:row(),...Object.fromEntries(names.map(n=>[join(root,n),row()]))});
 const path=join(root,'coverage-baseline.json'),output=join(root,'coverage/coverage-summary.json');await writeFile(path,JSON.stringify(baseline));
 let current=report();current.total.lines={covered:90,total:100};current[join(root,'src/a.ts')].lines={covered:90,total:100};await writeFile(output,JSON.stringify(current));await checkCoverage(root);
 const updated=await readFile(path,'utf8');assert.equal(JSON.parse(updated)['src/a.ts'].lines.covered,90);await checkCoverage(root);assert.equal(await readFile(path,'utf8'),updated);
 current=report();await writeFile(output,JSON.stringify(current));await assert.rejects(checkCoverage(root),/regressed/);assert.equal(await readFile(path,'utf8'),updated);
 await writeFile(join(root,'src/new.ts'),'export const untested=1;');await assert.rejects(checkCoverage(root),/inventory/);assert.equal(await readFile(path,'utf8'),updated);
});

test('invalid baseline counts are rejected as coverage errors, not accepted or incidental exceptions',()=>{
 for(const invalid of [null,{}, {covered:-1,total:100},{covered:101,total:100},{covered:1,total:0},{covered:NaN,total:100},{covered:1.5,total:100},{covered:1,total:Infinity}]){
  const baseline=base();baseline['src/a.ts'].lines=invalid;
  assert.throws(()=>ratchet(base(),baseline,['src/a.ts']),/Invalid coverage counts: lines/);
 }
 const absent=base();absent['src/a.ts']=undefined;absent.total=undefined;
 assert.throws(()=>ratchet(base(),absent,['src/a.ts']),/baseline/);
 for(const report of [{total:{}},{total:{lines:{}}}])assert.throws(()=>ratchet(report,base(),['src/a.ts']),/empty/);
});

test('CLI recursively inventories executable sources, persists increases and exits nonzero on regressions',async t=>{
 const {mkdtemp,mkdir,writeFile,readFile,rm,stat,utimes,realpath}=await import('node:fs/promises');const {join}=await import('node:path');const {tmpdir}=await import('node:os');const {spawnSync}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-coverage-cli-')));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'src/nested'),{recursive:true});await mkdir(join(root,'coverage'));
 for(const path of ['src/a.ts','src/nested/b.ts','src/nested/types.d.ts','src/readme.md'])await writeFile(join(root,path),'fixture');
 const names=['src/nested/b.ts','src/a.ts','scripts/install-adapter.mjs','scripts/check-privacy.mjs','scripts/check-coverage.mjs'];
 const baseline={total:row(),...Object.fromEntries(names.map(n=>[n,row()]))};
 const current={total:row(90),...Object.fromEntries(names.map(n=>[join(root,n),row(90)]))};
 const path=join(root,'coverage-baseline.json');await writeFile(path,JSON.stringify(baseline));await writeFile(join(root,'coverage/coverage-summary.json'),JSON.stringify(current));
 const run=()=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/check-coverage.mjs',import.meta.url))],{cwd:root,encoding:'utf8'});
 let result=run();assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/improved baselines saved automatically/);
 const saved=await readFile(path,'utf8');const updated=JSON.parse(saved);assert.deepEqual(Object.keys(updated),[...names,'total'].sort());assert.deepEqual(updated['src/nested/b.ts'],row(90));assert(saved.endsWith('\n'));
 await utimes(path,1,1);const before=await stat(path);result=run();assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/no baseline increase/);assert.equal((await stat(path)).mtimeMs,before.mtimeMs);
 current[join(root,'src/nested/b.ts')].branches={covered:89,total:100};await writeFile(join(root,'coverage/coverage-summary.json'),JSON.stringify(current));result=run();assert.notEqual(result.status,0);assert.match(result.stderr,/Coverage regressed/);assert.equal(await readFile(path,'utf8'),saved);assert.equal((await stat(path)).mtimeMs,before.mtimeMs);
 await rm(path);result=run();assert.notEqual(result.status,0);await assert.rejects(stat(path),/ENOENT/);
});
