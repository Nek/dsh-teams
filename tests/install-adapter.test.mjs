import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {installAdapter, revision} from '../scripts/install-adapter.mjs';

async function fixture(t) {
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-install-')));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(join(root,'dependencies/acp-connector'),{recursive:true});
 await writeFile(join(root,'dependencies/acp-connector/package-lock.json'),'test lock');
 const calls=[];let fail=false;
 const run=(command,args,options={})=>{
  calls.push([command,args]);
  if(args[0]==='clone') return '';
  if(args.includes('rev-parse')) return revision+'\n';
  if(command==='npm' && args[0]==='run'){
   if(fail)throw Error('build failed');
   // The installer must publish only the completed tree.
   return undefined;
  }
  return '';
 };
 return {root,calls,run,setFail:()=>fail=true};
}
test('adapter build pins source and dependencies and publishes only after all outputs exist',async t=>{
 const f=await fixture(t);let published=false;
 const {mkdirSync,writeFileSync,existsSync}=await import('node:fs');
 const run=(command,args,options)=>{
  const value=f.run(command,args,options);
  if(command==='npm' && args[0]==='ci')assert.equal(requireRead(join(options.cwd,'package-lock.json')),'test lock');
  if(command==='npm' && args[0]==='run'){
   assert.equal(existsSync(join(f.root,'.runtime/acp-connector')),false);
   mkdirSync(join(options.cwd,'dist'));
   for(const file of ['index.js','a2a-mcp.js','reminders-mcp.js'])writeFileSync(join(options.cwd,'dist',file),'fixture');
   published=true;
  }
  return value;
 };
 const path=await installAdapter(f.root,run);
 assert(published);assert.equal(path,join(f.root,'.runtime/acp-connector'));
 assert.deepEqual(f.calls.slice(0,4).map(([c,a])=>[c,a.slice(0,c==='git'&&a[0]==='clone'?3:undefined)]),[
  ['git',['clone','--no-checkout','https://github.com/galiprandi/acp-connector.git']],
  ['git',['checkout','--detach',revision]],['npm',['ci','--ignore-scripts','--no-audit','--no-fund']],['npm',['run','build']]
 ]);
 const before=f.calls.length;await installAdapter(f.root,run);assert.equal(f.calls.slice(before).some(([c])=>c==='npm'),false);
 await writeFile(join(path,'package-lock.json'),'modified');await assert.rejects(installAdapter(f.root,run),/lock/);
});
function requireRead(path){return readFileSync(path,'utf8');}
import {readFileSync} from 'node:fs';
test('failed or incomplete builds never leave an installed adapter',async t=>{
 const f=await fixture(t);f.setFail();await assert.rejects(installAdapter(f.root,f.run),/build failed/);
 await assert.rejects(access(join(f.root,'.runtime/acp-connector')),/ENOENT/);
 const g=await fixture(t);await assert.rejects(installAdapter(g.root,g.run),/ENOENT/);
 await assert.rejects(access(join(g.root,'.runtime/acp-connector')),/ENOENT/);
});
test('existing foreign source is refused without installation commands',async t=>{
 const f=await fixture(t);await mkdir(join(f.root,'.runtime/acp-connector'),{recursive:true});
 const calls=[];await assert.rejects(installAdapter(f.root,(c,a)=>{calls.push(c);return 'wrong revision';}),/revision/);
 assert.deepEqual(calls,['git']);
});

test('installation refuses files, symlinks, unreadable parents and modified tracked source',async t=>{
 const {symlink,readdir}=await import('node:fs/promises');
 for(const kind of ['file','symlink','parent-file']){
  const f=await fixture(t);const runtime=join(f.root,'.runtime');
  if(kind==='parent-file')await writeFile(runtime,'not a directory');
  else{await mkdir(runtime);if(kind==='file')await writeFile(join(runtime,'acp-connector'),'file');else await symlink(f.root,join(runtime,'acp-connector'));}
  await assert.rejects(installAdapter(f.root,f.run),kind==='parent-file'?/EEXIST|ENOTDIR/:/symlink/);
  assert.equal(f.calls.length,0);
 }
 const f=await fixture(t);const target=join(f.root,'.runtime/acp-connector');await mkdir(target,{recursive:true});
 const run=(c,a,o)=>{
  assert.equal(c,'git');assert.equal(o.cwd,target);
  if(a[0]==='rev-parse'){assert.deepEqual(a,['rev-parse','HEAD']);assert.equal(o.encoding,'utf8');return revision;}
  assert.deepEqual(a,['diff','--quiet','HEAD']);throw Error('local changes');
 };
 await assert.rejects(installAdapter(f.root,run),/local changes/);
 assert.equal(revision,'7bd71099e49eb5d9f1113f5b38ac77173c4f965a');
});

test('each adapter output is mandatory and failed staging directories are removed',async t=>{
 const {mkdirSync,writeFileSync}=await import('node:fs');const {readdir}=await import('node:fs/promises');
 for(const missing of ['index.js','a2a-mcp.js','reminders-mcp.js']){
  const f=await fixture(t);
  const run=(c,a,o)=>{
   const result=f.run(c,a,o);
   if(c==='npm'&&a[0]==='run'){
    mkdirSync(join(o.cwd,'dist'));for(const file of ['index.js','a2a-mcp.js','reminders-mcp.js'])if(file!==missing)writeFileSync(join(o.cwd,'dist',file),'fixture');
   }
   return result;
  };
  await assert.rejects(installAdapter(f.root,run),/ENOENT/);
  assert.deepEqual(await readdir(join(f.root,'.runtime')),[]);
 }
});

test('installer CLI resolves its own checkout from another cwd and uses the pinned command contracts',async t=>{
 const {execFileSync}=await import('node:child_process');
 const f=await fixture(t);await mkdir(join(f.root,'scripts'));
 const source=await readFile(new URL('../scripts/install-adapter.mjs',import.meta.url),'utf8');await writeFile(join(f.root,'scripts/install-adapter.mjs'),source);
 const preload=join(f.root,'preload.mjs');
 await writeFile(preload,`import {mock} from 'node:test';import assert from 'node:assert/strict';import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';
 const root=${JSON.stringify(f.root)};let step=0,staging;
 mock.module('node:child_process',{namedExports:{execFileSync:(c,a,o)=>{
  const expected=[['git',['clone','--no-checkout','https://github.com/galiprandi/acp-connector.git']],['git',['checkout','--detach','7bd71099e49eb5d9f1113f5b38ac77173c4f965a']],['npm',['ci','--ignore-scripts','--no-audit','--no-fund']],['npm',['run','build']]][step];
  assert.equal(c,expected[0]);assert.equal(o.stdio,'inherit');
  if(step===0){assert.deepEqual(a.slice(0,3),expected[1]);staging=a[3];assert(staging.startsWith(join(root,'.runtime','adapter-install-')));}
  else {assert.deepEqual(a,expected[1]);assert.equal(o.cwd,staging);}
  if(step===2)assert.equal(readFileSync(join(staging,'package-lock.json'),'utf8'),'test lock');
  if(step===3){mkdirSync(join(staging,'dist'));for(const p of ['index.js','a2a-mcp.js','reminders-mcp.js'])writeFileSync(join(staging,'dist',p),'fixture');}
  step++;
 }}});
 process.on('exit',()=>assert.equal(step,4));`);
 const stdout=execFileSync(process.execPath,['--experimental-test-module-mocks','--import',preload,join(f.root,'scripts/install-adapter.mjs')],{cwd:tmpdir(),encoding:'utf8',stdio:['ignore','pipe','pipe']});
 assert.match(stdout,/Pinned adapter, peer MCP and reminder MCP are ready/);
 await access(join(f.root,'.runtime/acp-connector/dist/index.js'));
});

test('permission errors inspecting an existing adapter are not treated as absence',async t=>{
 const f=await fixture(t);const {execFileSync}=await import('node:child_process');
 const module=new URL('../scripts/install-adapter.mjs',import.meta.url).href;
 const code=`import {mock} from 'node:test';import assert from 'node:assert/strict';import * as fs from 'node:fs/promises';
 mock.module('node:fs/promises',{namedExports:{...fs,lstat:async()=>{throw Object.assign(Error('denied'),{code:'EACCES'});}}});
 const {installAdapter}=await import(${JSON.stringify(module)});await assert.rejects(installAdapter(${JSON.stringify(f.root)},()=>{throw Error('must not run commands');}),e=>e.code==='EACCES');`;
 execFileSync(process.execPath,['--experimental-test-module-mocks','--input-type=module','-e',code],{stdio:'pipe'});
});
