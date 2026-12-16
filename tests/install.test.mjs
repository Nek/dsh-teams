import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile,writeFile,mkdir,unlink,stat} from 'node:fs/promises';import {join} from 'node:path';import {setTimeout as delay} from 'node:timers/promises';import {createHash} from 'node:crypto';
import {ensure,configure,detach,quote,exists} from '../src/host/install.ts';import {call,post} from '../src/host/client.ts';import {fixture} from './integration-fixture.mjs';
test('installer is immutable, idempotent, preserves unrelated profile and refuses foreign registrations',async t=>{
 const f=await fixture(t);await ensure(f.root,f.profile);const first=await readFile(f.patch,'utf8');await ensure(f.root,f.profile);assert.equal(await readFile(f.patch,'utf8'),first);assert.equal(first.split('# BEGIN dsh-team-host').length,2);assert.match(first,/^# unrelated profile/);assert(first.includes('mcpModule: '+JSON.stringify('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js')));
 const hash=createHash('sha256').update(await readFile(join(f.root,'dist/host-plugin.mjs'))).digest('hex').slice(0,16),module=join(f.root,'.runtime','host-'+hash,'host-plugin.mjs');assert.deepEqual(await readFile(module),await readFile(join(f.root,'dist/host-plugin.mjs')));
 await writeFile(module,'tampered');await assert.rejects(ensure(f.root,f.profile),/modified/);await writeFile(module,await readFile(join(f.root,'dist/host-plugin.mjs')));
 await writeFile(f.patch,'# unrelated\n# BEGIN dsh-team-host\nforeign\n');await assert.rejects(ensure(f.root,f.profile),/refusing to overwrite/);assert.equal(await readFile(f.patch,'utf8'),'# unrelated\n# BEGIN dsh-team-host\nforeign\n');
 await unlink(join(f.root,'.runtime/host-registration.txt'));await assert.rejects(ensure(f.root,f.profile),/refusing to overwrite/);
});
test('revision replacement cannot register a new bridge until the previous runtime disappears',async t=>{
 const f=await fixture(t),saved=join(f.root,'.runtime/host-registration.txt'),runtime=join(f.root,'.runtime/desktop-host.json');const old='\n# BEGIN dsh-team-host\nold revision\n# END dsh-team-host\n';await writeFile(saved,old);await writeFile(f.patch,'# other\n'+old);const bytes=await readFile(runtime);
 let done=false;const replacing=ensure(f.root,f.profile).then(()=>done=true);
 for(let i=0;i<100;i++){if(!(await readFile(f.patch,'utf8')).includes('# BEGIN dsh-team-host'))break;await delay(2);}
 await delay(30);assert.equal(done,false);assert.equal(await readFile(f.patch,'utf8'),'# other\n');await unlink(runtime);
 for(let i=0;i<200;i++){if((await readFile(f.patch,'utf8')).includes('revision:'))break;await delay(2);}
 await writeFile(runtime,bytes);await replacing;assert.match(await readFile(f.patch,'utf8'),/^# other/);assert.doesNotMatch(await readFile(f.patch,'utf8'),/old revision/);
});
test('unavailable bridge fails bounded readiness and does not claim installation succeeded',async t=>{
 const f=await fixture(t);let ticks=0;t.mock.method(Date,'now',()=>ticks+=46000);await assert.rejects(ensure(f.root,f.profile),/unavailable/);
});
test('configuration preserves identities and peer/reminder fields, quotes executable paths, and never invents detach ownership',async t=>{
 const f=await fixture(t),p=f.people.mira;await configure(f.root,p);const first=JSON.parse(await readFile(join(p.directory,'host-client.json')));await configure(f.root,p);assert.deepEqual(JSON.parse(await readFile(join(p.directory,'host-client.json'))),first);assert.equal(first.clientId,'mira-stable');assert.equal(first.sessionId,'original-mira');
 assert.equal(quote('a b'),"'a b'");assert.equal(quote("a'b"),"'a'\"'\"'b'");assert.equal(quote('/simple/path'),'/simple/path');
 await detach(f.root,p);assert.deepEqual(f.calls.at(-1)[0],'/status');assert(!f.calls.some(c=>c[0]==='/detach'));
 await unlink(join(p.directory,'host-client.json'));const count=f.calls.length;await detach(f.root,p);assert.equal(f.calls.length,count);await configure(f.root,p);const fresh=JSON.parse(await readFile(join(p.directory,'host-client.json')));assert.match(fresh.clientId,/^[0-9a-f-]{36}$/);assert.equal(fresh.sessionId,p.sessionId);
 assert.equal(await exists(join(f.root,'absent')),false);assert.equal(await exists(p.directory),true);
});
test('authenticated transport reports HTTP, malformed JSON and timeout failures without retries',async t=>{
 const f=await fixture(t);assert.equal((await call(f.root,'/status',{})).version,1);const runtime=JSON.parse(await readFile(join(f.root,'.runtime/desktop-host.json')));
 await assert.rejects(post(runtime.url+'/status',{},1000,'wrong'),/HTTP 403/);assert.equal(f.calls.length,2);
 await writeFile(join(f.root,'.runtime/desktop-host.json'),'not json');await assert.rejects(call(f.root,'/status',{}),SyntaxError);assert.equal(f.calls.length,2);
 await assert.rejects(post(runtime.url+'/status',{}),/HTTP 403/);assert.equal(f.calls.length,3);
 f.control.holdResponses=true;await assert.rejects(post(runtime.url+'/status',{},20,runtime.token),/timeout|aborted/i);f.control.holdResponses=false;
});
test('attached sessions block bridge replacement before profile writes; detach targets only matching identity',async t=>{
 const f=await fixture(t),old='\n# BEGIN dsh-team-host\nold\n# END dsh-team-host\n';await writeFile(f.patch,'# keep\n'+old);await writeFile(join(f.root,'.runtime/host-registration.txt'),old);f.control.sessions=[{sessionId:'original-mira'}];
 await assert.rejects(ensure(f.root,f.profile),/Stop all team adapters/);assert.equal(await readFile(f.patch,'utf8'),'# keep\n'+old);await detach(f.root,f.people.mira);assert.deepEqual(f.calls.at(-1),['/detach',{clientId:'mira-stable',sessionId:'original-mira'}]);
});

test('installer refuses a stuck unload and wrong version/revision without claiming readiness',async t=>{
 const f=await fixture(t),saved=join(f.root,'.runtime/host-registration.txt'),old='\n# BEGIN dsh-team-host\nold revision\n# END dsh-team-host\n';await writeFile(saved,old);await writeFile(f.patch,'# keep\n'+old);
 let clock=0;t.mock.method(Date,'now',()=>clock);t.mock.module('node:timers/promises',{namedExports:{setTimeout:async()=>{clock+=46000;}}});const {ensure:bounded}=await import('../src/host/install.ts?bounded-deadline');
 await assert.rejects(bounded(f.root,f.profile),/Previous host bridge did not unload/);assert.equal(await readFile(f.patch,'utf8'),'# keep\n');
 for(const bad of [{revision:'wrong'}, {version:2}]){f.control.revision=undefined;f.control.version=undefined;Object.assign(f.control,bad);await assert.rejects(bounded(f.root,f.profile),/unavailable/);}
});
test('launch configuration is exact and a foreign attachment is never detached',async t=>{
 const f=await fixture(t),p=f.people.mira;await configure(f.root,p);const config=JSON.parse(await readFile(join(p.directory,'acp-connector.jsonc'))),identity=JSON.parse(await readFile(join(p.directory,'host-client.json')));
 assert.equal(config.agentCmd,[process.execPath,join(f.root,'dist/host/acp.js'),join(f.root,'.runtime/desktop-host.json'),join(p.directory,'host-client.json')].map(quote).join(' '));assert.deepEqual(identity.reportServer.env,[]);
 f.control.sessions=[{sessionId:'foreign'}];await detach(f.root,p);assert(!f.calls.some(c=>c[0]==='/detach'));
 await assert.rejects(exists(join(p.directory,'host-client.json','child')),/ENOTDIR/);
 const fetch=globalThis.fetch;let headers;t.mock.method(globalThis,'fetch',(url,options)=>{headers=options.headers;return fetch(url,options);});await call(f.root,'/status',{});assert.equal(headers['Content-Type'],'application/json');
});

test('installer retries transient readiness transport failure without duplicating profile registration',async t=>{
 const f=await fixture(t),fetch=globalThis.fetch;let attempts=0;
 t.mock.method(globalThis,'fetch',(...args)=>{if(++attempts<=2)throw Error('bridge starting');return fetch(...args);});
 await ensure(f.root,f.profile);
 assert.equal(attempts,3);assert.equal((await readFile(f.patch,'utf8')).split('# BEGIN dsh-team-host').length,2);
 assert.equal(f.calls.filter(c=>c[0]==='/status').length,1);
});

test('a host bundle created between inspection and installation is never overwritten',async t=>{
 const f=await fixture(t),fs=await import('node:fs/promises'),before=await readFile(f.patch,'utf8');let raced;
 t.mock.module('node:fs/promises',{namedExports:{...fs,writeFile:async(path,data,options)=>{
  if(!raced&&String(path).startsWith(join(f.root,'.runtime','host-'))&&String(path).endsWith('/host-plugin.mjs')){raced=path;await fs.writeFile(path,'concurrent bundle');}
  return fs.writeFile(path,data,options);
 }}});
 const {ensure:install}=await import('../src/host/install.ts?bundle-race');await assert.rejects(install(f.root,f.profile),/EEXIST/);assert(raced);assert.equal(await readFile(raced,'utf8'),'concurrent bundle');assert.equal(await readFile(f.patch,'utf8'),before);
});

test('installer refuses to append a second bridge over an unknown legacy registration', async t => {
  const {mkdtemp, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const root = await mkdtemp(join(tmpdir(), 'dsh-legacy-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(join(root, 'dist'));
  await writeFile(join(root, 'dist/host-plugin.mjs'), '// fixture');
  await mkdir(join(root, 'profiles/desktop'), {recursive: true});
  const patch = join(root, 'profiles/desktop/cordis.patch.yml');
  const previous = '# BEGIN dhs-team-host\nforeign\n# END dhs-team-host\n';
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock += 60000);
  const current = previous.replaceAll('dhs-team-host', 'dsh-team-host');
  for (const [content, error] of [
    [previous, /refusing to overwrite/],
    [previous + current, /Multiple host plugin registrations/],
    ['  ' + previous, /refusing to overwrite/],
  ]) {
    await writeFile(patch, content);
    await assert.rejects(ensure(root, root), error);
    assert.equal(await readFile(patch, 'utf8'), content);
  }
});
