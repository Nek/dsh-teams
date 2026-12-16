import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {join,resolve} from 'node:path';import {tmpdir,homedir} from 'node:os';import {fileURLToPath} from 'node:url';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
test('flock errors other than contention stay errors; both POSIX contention aliases are recognized',async t=>{
 const {default:fsExt}=await import('fs-ext');const dir=await mkdtemp(join(tmpdir(),'dsh-lock-error-'));t.after(()=>rm(dir,{recursive:true,force:true}));let code='EPERM';
 t.mock.method(fsExt,'flock',(_fd,_flags,callback)=>callback(Object.assign(Error('fixture lock error'),{code})));
 const {acquire:checked}=await import('../src/runtime/lock.ts?errors');await assert.rejects(checked(join(dir,'lock'),true),/fixture lock error/);
 for(code of ['EAGAIN','EWOULDBLOCK'])assert.equal(await checked(join(dir,'lock'),true),null);
 code='EPERM';
 await assert.rejects(checked(join(dir,'lock'),false),/fixture lock error/);
});
test('default runtime paths are repository-local and canonical relative project paths include the separator',async()=>{
 const env={...process.env};delete env.DSH_TEAM_ROOT;delete env.DSH_PROFILE_ROOT;delete env.DHS_TEAM_ROOT;delete env.DHS_PROFILE_ROOT;const url=new URL('../src/runtime/paths.ts',import.meta.url).href;
 const source=`import {ROOT,DSH,ADAPTER,DATABASE,projectPath} from ${JSON.stringify(url)};console.log(JSON.stringify({ROOT,DSH,ADAPTER,DATABASE,relative:projectPath('./future/sub')}));`;
 const result=JSON.parse((await promisify(execFile)(process.execPath,['--input-type=module','-e',source],{env})).stdout);const root=resolve(fileURLToPath(new URL('../',import.meta.url)));
 assert.deepEqual(result,{ROOT:root,DSH:join(homedir(),'.dsh'),ADAPTER:join(root,'.runtime/acp-connector/dist/index.js'),DATABASE:join(root,'.runtime/reporting.sqlite3'),relative:join(process.cwd(),'future/sub')});
});

test('canonicalization propagates access errors even when an accessible parent could reconstruct the path',async t=>{
 const {realpathSync}=await import('node:fs');const {projectPath}=await import('../src/runtime/paths.ts');
 const dir=await mkdtemp(join(tmpdir(),'dsh-path-access-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const original=realpathSync.native,denied=Object.assign(Error('access denied'),{code:'EACCES'});
 t.mock.method(realpathSync,'native',path=>{if(path===dir)throw denied;return original(path);});
 assert.throws(()=>projectPath(dir),error=>error===denied);
});
test('external non-Error failures retain their text instead of becoming empty or undefined reports',async()=>{
 const {errorText}=await import('../src/runtime/files.ts');assert.equal(errorText(Error('disk failed')),'disk failed');assert.equal(errorText('remote rejected'),'remote rejected');assert.equal(errorText(null),'null');assert.equal(errorText(0),'0');
});

test('DSH overrides take precedence while legacy installations keep their runtime and profile', async () => {
  const url = new URL('../src/runtime/paths.ts', import.meta.url).href;
  const source = `import {ROOT, DSH} from ${JSON.stringify(url)}; console.log(JSON.stringify([ROOT, DSH]));`;
  const env = {...process.env, DHS_TEAM_ROOT: '/fixture/old', DHS_PROFILE_ROOT: '/fixture/old-profile'};
  delete env.DSH_TEAM_ROOT;
  delete env.DSH_PROFILE_ROOT;
  const paths = async () => JSON.parse((await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source], {env})).stdout);
  assert.deepEqual(await paths(), ['/fixture/old', '/fixture/old-profile']);
  env.DSH_TEAM_ROOT = '/fixture/new';
  env.DSH_PROFILE_ROOT = '/fixture/new-profile';
  assert.deepEqual(await paths(), ['/fixture/new', '/fixture/new-profile']);
});
