import {test} from 'node:test';import assert from 'node:assert/strict';import {writeFile,readFile,mkdir,symlink,unlink} from 'node:fs/promises';import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fixture,unpack} from './integration-fixture.mjs';
async function setup(t,capabilities={},handler){const f=await fixture(t);await f.lock.close();const native={id:'native-workspace',title:'Test fixtures',path:f.project,sessions:Object.entries(f.people).map(([name,p])=>({id:p.sessionId,title:name,history:'unchanged',archived:false}))};
 f.control.registrationResult=value=>value.action==='inspect'?native:value.action==='archive-project'?{archived:native.sessions.map(s=>s.id),unregistered:true}:[];
 const client=await f.connect('coordinator',[],capabilities,handler);const call=(name,args)=>client.callTool({name,arguments:args});return{...f,native,call};}
test('native MCP cleanup requires real client elicitation and rejects caller-supplied approval',async t=>{
 const f=await setup(t),plan=unpack(await f.call('prepare_project_cleanup',{project:f.project}));assert.equal(plan.sessions.length,2);assert.equal(plan.sessions[0].id,'original-mira');
 const invalid=await f.call('execute_project_cleanup',{plan_id:plan.plan_id,approved:true});assert.equal(invalid.isError,true);assert.equal(unpack(await f.call('project_cleanup_status',{plan_id:plan.plan_id})).state,'prepared');
 const denied=await f.call('execute_project_cleanup',{plan_id:plan.plan_id});assert.match(denied.content[0].text,/does not support human form elicitation/);assert(!f.calls.some(c=>c[1].action==='archive-project'));
 assert.equal(unpack(await f.call('project_cleanup_status',{plan_id:plan.plan_id})).state,'refused');
});
test('official MCP elicitation shows exact names/effects and only exact human response can authorize once',async t=>{
 let action='decline',phrase='wrong',requests=[];
 const f=await setup(t,{elicitation:{form:{}}},async req=>{requests.push(req.params);return{action,...action==='accept'?{content:{confirmation:phrase}}:{}};});
 const prepare=async()=>unpack(await f.call('prepare_project_cleanup',{project:f.project}));
 for(const response of ['decline','cancel','accept']){action=response;const p=await prepare();assert.equal((await f.call('execute_project_cleanup',{plan_id:p.plan_id})).isError,true);}
 assert(!f.calls.some(c=>c[1].action==='archive-project'));
 const p=await prepare();action='accept';phrase='ARCHIVE '+p.plan_id;
 const result=unpack(await f.call('execute_project_cleanup',{plan_id:p.plan_id}));assert.equal(result.state,'completed');assert.equal(requests.length,4);
 const request=requests.at(-1);assert.equal(request.mode,'form');assert.match(request.message,/Test fixtures/);assert.match(request.message,/original-mira/);assert.match(request.message,/original-clone/);assert.match(request.message,/Histories and project files remain/);assert.match(request.message,/Retire team configuration to:/);assert.deepEqual(request.requestedSchema.required,['confirmation']);assert(!('default' in request.requestedSchema.properties.confirmation));
 assert.equal(f.calls.filter(c=>c[1].action==='archive-project').length,1);assert.equal((await f.call('execute_project_cleanup',{plan_id:p.plan_id})).isError,true);assert.equal(requests.length,4);
 assert.equal(await readFile(join(result.effects.retire_team_directory,'team.json'),'utf8'),JSON.stringify(f.manifest));
 // All normal routes through the project loader now refuse the retired path.
 assert.match((await f.call('team_lifecycle',{project:f.project,action:'start'})).content[0].text,/fenced for cleanup/);
});
test('runtime preflight rejects mismatched identities, foreign directories and attached sessions',async t=>{
 const f=await setup(t),prepare=()=>f.call('prepare_project_cleanup',{project:f.project});
 const path=join(f.people.mira.directory,'host-client.json'),saved=await readFile(path,'utf8');await writeFile(path,JSON.stringify({clientId:'mira',sessionId:'wrong'}));assert.match((await prepare()).content[0].text,/identity mismatch/);await writeFile(path,saved);
 f.native.sessions=f.native.sessions.filter(s=>s.id!=='original-mira');assert.match((await prepare()).content[0].text,/not in native project/);f.native.sessions.push({id:'original-mira',title:'mira',history:'same',archived:false});
 f.control.sessions=[{sessionId:'original-mira'}];assert.match((await prepare()).content[0].text,/still attached/);f.control.sessions=[];
 const manifestPath=join(f.project,'.dsh-team/team.json');const bad=structuredClone(f.manifest);bad.personas.mira.directory='/foreign';await writeFile(manifestPath,JSON.stringify(bad));assert.match((await prepare()).content[0].text,/directory identity/);
 assert(!f.calls.some(c=>c[1].action==='archive-project'));
});

test('an alive adapter PID blocks cleanup even without a working health endpoint',async t=>{
 const f=await setup(t),pidfile=join(f.people.mira.directory,'pid');
 try{for(const value of [String(process.pid),'0','nonsense']){await writeFile(pidfile,value);const r=await f.call('prepare_project_cleanup',{project:f.project});assert.equal(r.isError,true);assert.match(r.content[0].text,/PID/);}}finally{await unlink(pidfile);}
 assert(!f.calls.some(c=>c[1].action==='archive-project'));
});

test('normal create/add/lifecycle/ask/setup wait for the cleanup lock then reject a newly fenced project',async t=>{
 const {projectLock}=await import('../src/cleanup/project-lock.ts');const f=await setup(t),lock=await projectLock(f.root,f.project);
 let settled=0;const pending=[['create_project',{title:'forbidden'}],['add_persona',{persona:'new',title:'forbidden',role:'none'}],['team_lifecycle',{action:'sync'}],['ask_persona',{persona:'mira',text:'must not send'}],['setup_team',{coordinator_thread:'00000000-0000-0000-0000-000000000001'}]].map(([name,args])=>f.call(name,{project:f.project,...args}).finally(()=>settled++));
 await f.call('list_jobs',{});await delay(30);assert.equal(settled,0,'project lock must hold every lifecycle route before effects');
 const db=f.db();db.db.prepare('INSERT INTO cleanup_fences VALUES(?,?)').run(f.project,'test-plan');db.close();await lock.close();
 for(const result of await Promise.all(pending)){assert.equal(result.isError,true);assert.match(result.content[0].text,/fenced for cleanup/);}assert.deepEqual(f.calls,[]);
});
test('healthy endpoints, malformed PID and invalid configured persona names refuse without native cleanup',async t=>{
 const {createServer}=await import('node:http');const f=await setup(t),p=f.people.mira;
 const server=createServer((_q,r)=>r.end(JSON.stringify({session:p.sessionId})));await new Promise(r=>server.listen(p.httpPort,'127.0.0.1',r));
 try{assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/Stop project adapters/);}finally{await new Promise(r=>server.close(r));}
 const pidfile=join(p.directory,'pid');try{for(const value of ['-1','2.5','Infinity','9007199254740992']){await writeFile(pidfile,value);assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/Invalid adapter PID/);}}finally{await unlink(pidfile);}
 const file=join(f.project,'.dsh-team/team.json');
 for(const name of ['Mira','0mira','_mira','mi_ra','mi.ra','a'.repeat(41),'','/mira']){const invalid={...f.manifest,personas:{[name]:{...p,directory:join(f.project,'.dsh-team',name)}}};await writeFile(file,JSON.stringify(invalid));assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/directory identity/);}
 assert(!f.calls.some(c=>c[1].action==='archive-project'));
});

test('single-persona membership, adapter config identity and stale PID are checked independently',async t=>{
 const f=await setup(t),p=f.people.mira,manifest={...f.manifest,personas:{mira:p}};await writeFile(join(f.project,'.dsh-team/team.json'),JSON.stringify(manifest));
 f.native.sessions=[{id:'unrelated',title:'other',history:'same',archived:false}];assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/not in native project/);
 f.native.sessions=[{id:p.sessionId,title:'Mira',history:'same',archived:false}];const config=join(p.directory,'acp-connector.jsonc');await writeFile(config,JSON.stringify({sessionId:'wrong'}));assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/Saved persona identity mismatch/);await writeFile(config,JSON.stringify({sessionId:p.sessionId}));
 const pidfile=join(p.directory,'pid');await writeFile(pidfile,'2147483647');try{const plan=unpack(await f.call('prepare_project_cleanup',{project:f.project}));assert.equal(plan.sessions[0].id,p.sessionId);}finally{await unlink(pidfile);}
 f.control.sessions=[{sessionId:'not-this-project'}];assert.equal((await f.call('prepare_project_cleanup',{project:f.project})).isError,undefined);
});
test('runtime supports a native project without local configuration but refuses symlink configuration',async t=>{
 const {rename}=await import('node:fs/promises');const f=await setup(t),directory=join(f.project,'.dsh-team'),saved=join(f.project,'saved-team');await rename(directory,saved);
 const plan=unpack(await f.call('prepare_project_cleanup',{project:f.project}));assert.equal(plan.effects.retire_team_directory,null);
 await symlink(saved,directory);assert.match((await f.call('prepare_project_cleanup',{project:f.project})).content[0].text,/cannot be a symlink/);
});
