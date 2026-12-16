import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture} from './integration-fixture.mjs';
import * as files from '../src/runtime/files.ts';
let serial=0;
async function moduleFor(t,f){t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:{ROOT:f.root,DSH:f.profile}});return import('../src/team/registration.ts?boundary='+serial++);}
test('native registration copies unique plugin names and preserves every declared session and unrelated profile bytes',async t=>{
 const f=await fixture(t);await writeFile(join(f.root,'dist/register.mjs'),'export const name="dsh-team-registration";');const registration=await moduleFor(t,f);
 const result=await registration.sync(f.project,f.manifest);assert.deepEqual(result.sessionIds,['original-mira','original-clone']);assert.equal(result.path,f.project);assert.equal(result.title,'fixture');await registration.sync(f.project,f.manifest);
 const jobs=(await readdir(join(f.root,'.runtime'))).filter(x=>x.startsWith('job-'));assert.equal(jobs.length,2);for(const job of jobs){assert.match(job,/^job-[0-9a-f]{32}$/);assert.equal(await readFile(join(f.root,'.runtime',job,'register.mjs'),'utf8'),`export const name="${job}";`);}
 assert.equal(await readFile(f.patch,'utf8'),'# unrelated profile\n');
});
test('concurrent profile edits are not overwritten when removing the temporary registration',async t=>{
 const f=await fixture(t),gate=Promise.withResolvers();t.after(()=>gate.resolve());f.control.registrationGate=gate.promise;const registration=await moduleFor(t,f);const operation=registration.sync(f.project,f.manifest);const failed=assert.rejects(operation,/Patch changed unexpectedly; remove block job-/);
 for(let i=0;i<200&&!f.calls.some(c=>c[0]==='registration');i++)await delay(2);assert(f.calls.some(c=>c[0]==='registration'));await writeFile(f.patch,'# externally replaced profile\n');gate.resolve();await failed;assert.equal(await readFile(f.patch,'utf8'),'# externally replaced profile\n');
});
test('registration retries partial JSON but propagates filesystem errors and has a bounded readiness deadline',async t=>{
 const f=await fixture(t);let reads=0,mode='partial',clock=0;t.mock.method(Date,'now',()=>clock);t.mock.module('node:timers/promises',{namedExports:{setTimeout:async()=>{clock+=46000;}}});
 t.mock.module(new URL('../src/runtime/files.ts',import.meta.url).href,{namedExports:{...files,readJson:async path=>{if(!path.endsWith('/result.json'))return files.readJson(path);reads++;if(mode==='partial'&&reads===1)throw new SyntaxError('partial');if(mode==='partial')return {ok:true};if(mode==='filesystem')throw Object.assign(Error('permission denied'),{code:'EACCES'});throw Object.assign(Error('missing'),{code:'ENOENT'});}}});
 const registration=await moduleFor(t,f);assert.deepEqual(await registration.native({action:'list'}),{ok:true});assert.equal(reads,2);
 mode='filesystem';reads=0;await assert.rejects(registration.native({action:'list'}),/permission denied/);assert.equal(reads,1);
 mode='timeout';await assert.rejects(registration.native({action:'list'}),/DSH registration timed out; DSH desktop host must be running/);assert.equal(await readFile(f.patch,'utf8'),'# unrelated profile\n');
});
