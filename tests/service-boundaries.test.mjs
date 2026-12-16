import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {promisify} from 'node:util';
import * as fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
let serial=0;
async function fixture(t){
 const root=await fs.mkdtemp(join(tmpdir(),'dsh-service-unit-')),project=join(root,'project'),adapter=join(root,'adapter.js');t.after(()=>fs.rm(root,{recursive:true,force:true}));
 await fs.mkdir(join(project,'.dsh-team'),{recursive:true});await fs.mkdir(join(root,'.runtime'));await fs.writeFile(adapter,'fixture');
 const people={};for(const [name,sessionId,httpPort,a2aPort] of [['mira','original',18801,18802],['mira-clone','clone',18803,18804]]){const directory=join(project,'.dsh-team',name);await fs.mkdir(directory);people[name]={directory,sessionId,httpPort,a2aPort,peerId:'team-'+name,title:name,role:'role'};await fs.writeFile(join(directory,'host-client.json'),JSON.stringify({clientId:name,sessionId}));await fs.writeFile(join(directory,'acp-connector.jsonc'),JSON.stringify({sessionId,a2a:{id:'team-'+name,port:a2aPort},http:{port:httpPort}}));}
 const manifest={id:'team-preserved',title:'Team',personas:people},file=join(project,'.dsh-team/team.json');await fs.writeFile(file,JSON.stringify(manifest));
 const c={calls:[],running:new Map(),nextPid:700000,health:null,command:null,execError:null,spawnError:null,exitCode:null,signalCode:null,detachError:null,busy:new Set(),netError:null,ticks:0,post:null,askError:null,closes:0};
 const record=(name,...args)=>c.calls.push([name,...args]);
 const paths={ROOT:root,DSH:join(root,'profile'),ADAPTER:adapter,DATABASE:join(root,'reporting.sqlite3'),projectPath:p=>p};
 t.mock.module(new URL('../src/runtime/paths.ts',import.meta.url).href,{namedExports:paths});
 const health=async p=>c.health?c.health(p):[...c.running.values()].some(x=>x.directory===p.directory)?{session:JSON.parse(await fs.readFile(join(p.directory,'acp-connector.jsonc'))).sessionId}:null;
 const load=async p=>({project:p,file:join(p,'.dsh-team/team.json'),manifest:JSON.parse(await fs.readFile(join(p,'.dsh-team/team.json')))});
 t.mock.module(new URL('../src/team/prompt.ts',import.meta.url).href,{namedExports:{load,health,ask:async(p,text)=>{record('ask',p,text);if(c.askError)throw c.askError;return {response:'ack'};}}});
 t.mock.module(new URL('../src/team/registration.ts',import.meta.url).href,{namedExports:{native:async p=>{record('native',p);return p;},sync:async(p,m)=>{record('sync',p,m);return {sessionIds:Object.values(m.personas).map(p=>p.sessionId)};}}});
 const exists=async p=>{try{await fs.stat(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
 t.mock.module(new URL('../src/host/install.ts',import.meta.url).href,{namedExports:{exists,ensure:async(...a)=>record('ensure',...a),configure:async(...a)=>record('configure',...a),detach:async(...a)=>{record('detach',...a);if(c.detachError)throw c.detachError;}}});
 t.mock.module(new URL('../src/host/client.ts',import.meta.url).href,{namedExports:{call:async(...a)=>{record('host',...a);return {sessionId:'created-session'};},post:async(...a)=>{record('post',...a);await c.post?.();return {};}}});
 t.mock.module(new URL('../src/worker/launch.ts',import.meta.url).href,{namedExports:{ensureWorker:async()=>record('worker')}});
 const exec=()=>{};exec[promisify.custom]=async(cmd,args)=>{record('exec',cmd,args);if(c.execError)throw c.execError;const owner=c.running.get(Number(args[1]));return {stdout:c.command??`${adapter} --team-instance ${owner?.directory??people.mira.directory}`};};
 const spawn=(cmd,args,options)=>{record('spawn',cmd,args,options);const child=new EventEmitter();Object.assign(child,{pid:++c.nextPid,exitCode:c.exitCode,signalCode:c.signalCode,stdin:{unref(){record('stdin-unref');}},unref(){record('unref');}});const directory=args.at(-1);c.running.set(child.pid,{directory});queueMicrotask(()=>child.emit(c.spawnError?'error':'spawn',c.spawnError));return child;};
 t.mock.module('node:child_process',{namedExports:{execFile:exec,spawn}});
 t.mock.method(process,'kill',(pid,signal)=>{record('kill',pid,signal);c.running.delete(pid);});
 t.mock.module('node:timers/promises',{namedExports:{setTimeout:async()=>{c.ticks++;}}});
 t.mock.module('node:net',{namedExports:{createServer:()=>{const server=new EventEmitter();server.listen=(port,host,cb)=>{record('listen',port,host);queueMicrotask(()=>{if(c.netError)server.emit('error',c.netError);else if(c.busy.has(port))server.emit('error',Object.assign(Error('busy'),{code:'EADDRINUSE'}));else cb();});return server;};server.close=cb=>cb(c.closeError);return server;}}});
 const team=await import('../src/team/service.ts?boundary='+serial++);
 return {root,project,adapter,people,manifest,file,c,team,health,load,save:async()=>fs.writeFile(file,JSON.stringify(manifest))};
}
test('adapter stop validates PID and process ownership, refuses busy detach and waits for shutdown',async t=>{
 const f=await fixture(t),p=f.people.mira,pidfile=join(p.directory,'pid');
 await f.team.stopPersona(p);assert.deepEqual(f.c.calls,[]);
 for(const pid of ['0','-1','2.5','bad']){await fs.writeFile(pidfile,pid);await assert.rejects(f.team.stopPersona(p),/Invalid adapter PID/);assert.deepEqual(f.c.calls,[]);}
 await fs.writeFile(pidfile,'123');f.c.command='unrelated process';f.c.health=async()=>({session:'original'});await assert.rejects(f.team.stopPersona(p),/unowned process/);assert(!f.c.calls.some(c=>c[0]==='kill'));assert.equal(await fs.readFile(pidfile,'utf8'),'123');
 f.c.health=async()=>null;await f.team.stopPersona(p);await assert.rejects(fs.stat(pidfile),/ENOENT/);assert(!f.c.calls.some(c=>c[0]==='kill'));
 await fs.writeFile(pidfile,'123');f.c.command=null;f.c.detachError=Error('busy native turn');await assert.rejects(f.team.stopPersona(p),/busy native turn/);assert(!f.c.calls.some(c=>c[0]==='kill'));
 f.c.detachError=null;f.c.health=async()=>({session:'original'});await assert.rejects(f.team.stopPersona(p),/Adapter did not stop/);assert.equal(f.c.ticks,100);assert.deepEqual(f.c.calls.find(c=>c[0]==='kill'),['kill',123,'SIGTERM']);assert.equal(await fs.readFile(pidfile,'utf8'),'123');
 f.c.health=async()=>null;await f.team.stopPersona(p);await assert.rejects(fs.stat(pidfile),/ENOENT/);
 await fs.writeFile(pidfile,'123');f.c.execError=Error('no process');await f.team.stopPersona(p);await assert.rejects(fs.stat(pidfile),/ENOENT/);
});
test('adapter startup preserves identity, isolates discovery, handles process failure and cleans up on timeout',async t=>{
 const f=await fixture(t),p=f.people.mira;f.c.health=async()=>({session:'different'});await assert.rejects(f.team.startPersona(p),/another session/);assert(!f.c.calls.some(c=>c[0]==='spawn'));
 f.c.health=async()=>({session:'original'});assert.equal(await f.team.startPersona(p),'original');assert(!f.c.calls.some(c=>c[0]==='spawn'));await assert.rejects(f.team.startPersona({...p,sessionId:''}),/another session/);
 f.c.health=null;assert.equal(await f.team.startPersona(p),'original');const spawn=f.c.calls.find(c=>c[0]==='spawn');assert.equal(spawn[1],process.execPath);assert.deepEqual(spawn[2],[f.adapter,'--team-instance',p.directory]);assert.equal(spawn[3].cwd,p.directory);assert.equal(spawn[3].env.HOME,join(f.root,'.runtime/discovery'));assert.equal(spawn[3].detached,true);assert.equal(spawn[3].stdio[0],'pipe');assert.equal(typeof spawn[3].stdio[1],'number');assert.equal(spawn[3].stdio[1],spawn[3].stdio[2]);assert(f.c.calls.some(c=>c[0]==='unref'));assert(f.c.calls.some(c=>c[0]==='stdin-unref'));await f.team.stopPersona(p);
 for(const [exitCode,signalCode] of [[1,null],[null,'SIGTERM']]){f.c.exitCode=exitCode;f.c.signalCode=signalCode;f.c.health=async()=>null;await assert.rejects(f.team.startPersona(p),/Adapter exited; inspect .*bridge.log/);}
 f.c.exitCode=null;f.c.signalCode=null;f.c.spawnError=Error('spawn denied');await assert.rejects(f.team.startPersona(p),error=>error===f.c.spawnError);f.c.spawnError=null;let clock=0;t.mock.method(Date,'now',()=>clock+=46000);await assert.rejects(f.team.startPersona(p),/Adapter startup timed out; inspect .*bridge.log/);await assert.rejects(fs.stat(join(p.directory,'pid')),/ENOENT/);
});
test('new persona uses available unreserved ports and preserves protocol configuration and existing identities',async t=>{
 const f=await fixture(t);await assert.rejects(f.team.addPersona(f.project,'BAD','Bad','role'),/Use a lowercase persona ID/);await assert.rejects(f.team.addPersona(f.project,'mira','Duplicate','role'),/Persona already exists/);assert(!f.c.calls.some(c=>c[0]==='host'));f.c.busy.add(18800);await fs.writeFile(join(f.root,'.runtime/ports.json'),'[18805]');
 const added=await f.team.addPersona(f.project,'new-persona','New persona','New role');assert.equal(added.persona.sessionId,'created-session');assert.equal(added.persona.peerId,'team-preserved-new-persona');assert.deepEqual([added.persona.httpPort,added.persona.a2aPort],[18806,18807]);assert.equal(f.c.running.size,0);
 assert.deepEqual(JSON.parse(await fs.readFile(join(f.root,'.runtime/ports.json'))),[18801,18802,18803,18804,18805,18806,18807]);
 assert.deepEqual(f.c.calls.find(c=>c[0]==='host'&&c[2]==='/create').slice(2),['/create',{cwd:f.project,title:'New persona'}]);const dir=added.persona.directory;assert.equal(dir,join(f.project,'.dsh-team/new-persona'));
 assert.deepEqual(JSON.parse(await fs.readFile(join(dir,'session.json'))),{cwd:f.project,mcpServers:[]});const cfg=JSON.parse(await fs.readFile(join(dir,'acp-connector.jsonc')));assert.equal(cfg.sessionConfigPath,join(dir,'session.json'));assert.equal(cfg.http.enabled,true);assert.equal(cfg.http.host,'127.0.0.1');assert.equal(cfg.http.port,18806);assert.equal(cfg.a2a.port,18807);assert.equal(cfg.a2a.enabled,true);assert.equal(cfg.a2a.host,'127.0.0.1');assert.deepEqual(cfg.a2a.card,{name:'New persona',description:'New role'});assert.equal(cfg.logLevel,'info');assert.equal(cfg.agentCwd,dir);
 const saved=(await f.load(f.project)).manifest;assert.deepEqual(saved.personas.mira,f.people.mira);assert.deepEqual(saved.personas['mira-clone'],f.people['mira-clone']);assert(f.c.calls.filter(c=>c[0]==='listen').every(c=>c[2]==='127.0.0.1'));
 f.c.askError=Error('initialization failed');await assert.rejects(f.team.addPersona(f.project,'another','Another','role','adopted'),/initialization failed/);assert.equal(f.c.running.size,0);
});
test('port probe close failure aborts before reserving ports or creating a session',async t=>{
 const f=await fixture(t);
 f.c.closeError=Error('port probe close failed');
 await assert.rejects(f.team.addPersona(f.project,'new','New','role'),error=>error===f.c.closeError);
 assert(!f.c.calls.some(([action])=>action==='host'));
 await assert.rejects(fs.stat(join(f.root,'.runtime/ports.json')), {code:'ENOENT'});
});
test('port exhaustion and unexpected socket errors fail before creating a DSH session',async t=>{
 const f=await fixture(t);await fs.writeFile(join(f.root,'.runtime/ports.json'),JSON.stringify(Array.from({length:1199},(_,i)=>18800+i)));await assert.rejects(f.team.addPersona(f.project,'one','One','role'),/No available team ports/);assert(!f.c.calls.some(c=>c[0]==='host'));
 await fs.unlink(join(f.root,'.runtime/ports.json'));f.c.netError=Object.assign(Error('socket denied'),{code:'EPERM'});await assert.rejects(f.team.addPersona(f.project,'two','Two','role'),/socket denied/);assert(!f.c.calls.some(c=>c[0]==='host'));
});
test('lifecycle returns exact identities, approves only other peers and refuses partial startup before effects',async t=>{
 const f=await fixture(t);await assert.rejects(f.team.lifecycle(f.project,'invalid'),/Unknown lifecycle action/);const sync=await f.team.lifecycle(f.project,'sync');assert.deepEqual(sync,{sessionIds:['original','clone']});assert(!f.c.calls.some(c=>c[0]==='spawn'));
 const started=await f.team.lifecycle(f.project,'start');assert.deepEqual(started,{mira:{sessionId:'original',peerId:'team-mira'},'mira-clone':{sessionId:'clone',peerId:'team-mira-clone'}});assert.equal(f.c.calls.filter(c=>c[0]==='spawn').length,2);
 assert(!f.c.calls.some(c=>c[0]==='post'));
 assert.deepEqual(await f.team.lifecycle(f.project,'start'),{status:'already running',sessionIds:['original','clone']});assert.equal(f.c.calls.filter(c=>c[0]==='spawn').length,2);
 await f.team.stopPersona(f.people['mira-clone']);const before=f.c.calls.length;await assert.rejects(f.team.lifecycle(f.project,'start'),/Partially running team/);assert(!f.c.calls.slice(before).some(c=>['spawn','kill','configure'].includes(c[0])));
});
test('setup validates executables, saved identities and partial runtime before effects; catches identity drift after startup',async t=>{
 const f=await fixture(t),thread='00000000-0000-0000-0000-000000000001';const setup=()=>f.team.setupTeam(f.project,thread);
 f.manifest.personas.mira.sessionId='';await f.save();await assert.rejects(setup(),/distinct saved persona session IDs/);f.manifest.personas.mira.sessionId='original';await f.save();
 await fs.unlink(f.adapter);await fs.mkdir(f.adapter);await assert.rejects(setup(),/Adapter build missing/);await fs.rmdir(f.adapter);await fs.writeFile(f.adapter,'fixture');
 f.c.execError=Error('missing');await assert.rejects(setup(),/Required executable missing: node/);f.c.execError=null;
 f.c.health=async p=>p===undefined?null:p.sessionId==='original'?{session:'original'}:null;let before=f.c.calls.length;await assert.rejects(setup(),/Partially running team; inspect before setup/);assert(!f.c.calls.slice(before).some(c=>['ensure','spawn','worker'].includes(c[0])));f.c.health=null;
 f.c.health=async p=>{if(!f.c.running.size)return null;const value=(await f.load(f.project)).manifest;value.personas.mira.sessionId='changed';await fs.writeFile(f.file,JSON.stringify(value));return {session:p.sessionId};};await assert.rejects(setup(),/Session identities changed during setup; inspect before retrying/);assert(!f.c.calls.some(c=>c[0]==='worker'));await assert.rejects(fs.stat(join(f.root,'reporting.sqlite3')),/ENOENT/);
});

test('identity drift after spawning refuses to rewrite either saved or in-memory session identity',async t=>{
 const f=await fixture(t),p=f.people.mira;f.c.health=async()=>f.c.running.size?{session:'unexpected-session'}:null;
 await assert.rejects(f.team.startPersona(p),/Session identity changed unexpectedly/);
 assert.equal(p.sessionId,'original');assert.equal(JSON.parse(await fs.readFile(join(p.directory,'acp-connector.jsonc'))).sessionId,'original');assert.equal(JSON.parse(await fs.readFile(join(p.directory,'host-client.json'))).sessionId,'original');assert.equal(f.c.running.size,0);assert(f.c.calls.some(c=>c[0]==='kill'));
});
test('setup closes its real SQLite connections after binding succeeds or fails',async t=>{
 const f=await fixture(t),opened=new Set(),{DatabaseSync}=await import('node:sqlite'),{Store}=await import('../src/reporting/store.ts');
 const exec=DatabaseSync.prototype.exec;t.mock.method(DatabaseSync.prototype,'exec',function(...args){opened.add(this);return exec.apply(this,args);});
 t.after(()=>{for(const db of opened)if(db.isOpen)db.close();});
 const setup=()=>f.team.setupTeam(f.project,'00000000-0000-0000-0000-000000000001');await setup();assert(opened.size>0);assert([...opened].every(db=>!db.isOpen));
 t.mock.method(Store.prototype,'bind',()=>{throw Error('binding disk failure');});await assert.rejects(setup(),/binding disk failure/);assert([...opened].every(db=>!db.isOpen));
});

test('stale PID cleanup tolerates disappearance but propagates permission failures without signalling another process',async t=>{
 const f=await fixture(t),p=f.people.mira,pidfile=join(p.directory,'pid');await fs.writeFile(pidfile,'123');f.c.command='unrelated process';f.c.health=async()=>null;
 let code='EACCES';t.mock.module('node:fs/promises',{namedExports:{...fs,unlink:async path=>{if(path!==pidfile)return fs.unlink(path);if(code==='ENOENT')await fs.unlink(path);throw Object.assign(Error('PID removal '+code),{code});}}});
 const team=await import('../src/team/service.ts?pid-cleanup');await assert.rejects(team.stopPersona(p),/PID removal EACCES/);assert.equal(await fs.readFile(pidfile,'utf8'),'123');
 code='ENOENT';await team.stopPersona(p);await assert.rejects(fs.stat(pidfile),/ENOENT/);assert(!f.c.calls.some(c=>c[0]==='kill'));
});

test('project creation initializes a new nested directory and cannot replace an existing team identity',async t=>{
 const f=await fixture(t),project=join(f.root,'new','nested','project'),path=join(project,'.dsh-team/team.json');
 assert.deepEqual(await f.team.createProject(project,'Fresh team'),{sessionIds:[]});const manifest=JSON.parse(await fs.readFile(path,'utf8'));
 assert.match(manifest.id,/^team-[0-9a-f]{8}$/);assert.equal(manifest.title,'Fresh team');assert.deepEqual(manifest.personas,{});assert.deepEqual(f.c.calls.find(c=>c[0]==='sync'),['sync',project,manifest]);
 await assert.rejects(f.team.createProject(project,'Replacement'),/Team already exists/);assert.deepEqual(JSON.parse(await fs.readFile(path,'utf8')),manifest);assert.equal(f.c.calls.filter(c=>c[0]==='sync').length,1);
});

test('a new persona appearing during setup prevents partial reporting configuration',async t=>{
 const f=await fixture(t);f.c.health=async p=>{if(!f.c.running.size)return null;const value=(await f.load(f.project)).manifest;value.personas.extra={...value.personas.mira,sessionId:'additional-session'};await fs.writeFile(f.file,JSON.stringify(value));return {session:p.sessionId};};
 await assert.rejects(f.team.setupTeam(f.project,'00000000-0000-0000-0000-000000000001'),/Session identities changed during setup/);
 assert(!f.c.calls.some(c=>c[0]==='worker'));await assert.rejects(fs.stat(join(f.root,'reporting.sqlite3')),/ENOENT/);const current=(await f.load(f.project)).manifest;assert.equal(current.personas.mira.sessionId,'original');assert.equal(current.personas['mira-clone'].sessionId,'clone');
});

test('lifecycle and setup reject client and running session drift before migration',async t=>{
 const f=await fixture(t),p=f.people.mira,file=join(p.directory,'host-client.json'),original=await fs.readFile(file);
 for(const identity of [{sessionId:p.sessionId,clientId:''},{sessionId:'other',clientId:'client'}]){
  await fs.writeFile(file,JSON.stringify(identity));
  await assert.rejects(f.team.lifecycle(f.project,'start'),/Saved client identity mismatch/);
 }
 await fs.writeFile(file,original);
 f.c.health=async()=>({session:'other'});
 await assert.rejects(f.team.setupTeam(f.project,'00000000-0000-0000-0000-000000000001'),/Running session mismatch/);
 await assert.rejects(fs.stat(join(p.directory,'.acp-connector/state.json')),/ENOENT/);
 assert(!f.c.calls.some(c=>['configure','spawn','worker'].includes(c[0])));
});
