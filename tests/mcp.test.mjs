import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile,stat,writeFile,mkdir,chmod} from 'node:fs/promises';import {join} from 'node:path';import {fixture,unpack} from './integration-fixture.mjs';
const thread='00000000-0000-0000-0000-000000000001';
test('official MCP stdio discovery preserves frozen tool schemas; absent inspectors have no effects',async t=>{
 const f=await fixture(t),client=await f.connect();assert.deepEqual((await client.listTools()).tools,[...JSON.parse(await readFile('fixtures/contracts/coordinator.json')),...JSON.parse(await readFile('fixtures/contracts/cleanup.json'))]);
 const expected={name:'dsh-teams',version:JSON.parse(await readFile('package.json')).version};
 assert.deepEqual(client.getServerVersion(),expected);
 assert.deepEqual(unpack(await client.callTool({name:'get_version'})),expected);
 for(const name of ['list_jobs','list_reporting_bindings'])assert.deepEqual(await client.callTool({name,arguments:{}}),{content:[],structuredContent:{result:[]}});
 await assert.rejects(stat(join(f.root,'.runtime/reporting.sqlite3')),/ENOENT/);assert.deepEqual(f.calls,[]);
 for(const [name,args] of [['not-a-tool',{}],['team_lifecycle',{project:f.project,action:'delete'}],['submit_job',{project:f.project,persona:'mira',text:32}],['job_status',{}]])assert.equal((await client.callTool({name,arguments:args})).isError,true);
});
test('MCP setup, native registration, unchanged peer/reminder config, stored identities and controls',async t=>{
 const f=await fixture(t),client=await f.connect();const invoke=async(name,args={})=>unpack(await client.callTool({name,arguments:args}));
 assert.deepEqual(await invoke('list_projects'),[]);
 const setup=await invoke('setup_team',{project:f.project,coordinator_thread:thread});assert.equal(setup.status,'ready');assert.deepEqual(setup.sessions,{'mira':'original-mira','mira-clone':'original-clone'});assert.deepEqual(setup.completed,['adapters','registration','bindings','worker']);
 const before=Object.fromEntries(await Promise.all(Object.entries(f.people).map(async([n,p])=>[n,await readFile(join(p.directory,'pid'),'utf8')])));
 assert.deepEqual((await invoke('setup_team',{project:f.project,coordinator_thread:thread})).sessions,setup.sessions);
 for(const [name,p] of Object.entries(f.people)){
  assert.equal(await readFile(join(p.directory,'pid'),'utf8'),before[name]);const cfg=JSON.parse(await readFile(join(p.directory,'acp-connector.jsonc'))),identity=JSON.parse(await readFile(join(p.directory,'host-client.json')));
  assert.deepEqual(cfg.reminders,{keep:'untouched'});assert.deepEqual(cfg.a2a,{enabled:true,id:p.peerId,port:p.a2aPort});assert.equal(cfg.sessionId,undefined);assert.match(cfg.agentCmd,/dist\/host\/acp.js/);assert.equal(identity.clientId,name+'-stable');assert.equal(identity.reportServer.name,'codex-inbox');assert.equal(identity.reportServer.command,process.execPath);assert.deepEqual(identity.reportServer.args,[join(f.root,'dist/mcp/inbox.js'),f.project,name]);
  const peerCalls=(await readFile(join(p.directory,'http-calls.jsonl'),'utf8')).trim().split('\n').map(JSON.parse).filter(c=>c.url==='/prompt');assert.equal(peerCalls.length,0);
  const state=JSON.parse(await readFile(join(p.directory,'.acp-connector/state.json')));
  assert.equal(state.sessionId,p.sessionId);assert.equal(state.network.peers[0].status,'approved');assert.ok(state.network.peers[0].auth.secret);
 }
 assert.equal((await invoke('list_reporting_bindings')).length,2);
 assert.equal((await invoke('ask_persona',{project:f.project,persona:'mira',text:'fixture-only'})).response,'fixture reply');
 assert.deepEqual(await invoke('persona_models',{project:f.project,persona:'mira'}),{configOptions:[]});await invoke('persona_models',{project:f.project,persona:'mira',model_id:'p/m'});assert.equal(f.calls.find(([path])=>path==='/model')[1].modelId,'p/m');
 assert.deepEqual(await invoke('cancel_request',{project:f.project,persona:'mira',request_id:'exact-request'}),{cancelled:true});assert.deepEqual(f.calls.find(([path])=>path==='/cancel')[1],{clientId:'mira-stable',sessionId:'original-mira',reportServer:JSON.parse(await readFile(join(f.people.mira.directory,'host-client.json'))).reportServer,requestId:'exact-request'});
 const status=await invoke('team_lifecycle',{project:f.project,action:'status'});assert.equal(status.mira.health.session,'original-mira');
 await invoke('team_lifecycle',{project:f.project,action:'stop'});assert.equal((await invoke('team_lifecycle',{project:f.project,action:'status'})).mira.health,null);
 assert.match(await readFile(f.patch,'utf8'),/^# unrelated profile/);assert.doesNotMatch(await readFile(f.patch,'utf8'),/# BEGIN job-/);
});
test('MCP durable jobs, scoped inbox, cancellation and one human continuation keep recorded routing',async t=>{
 const f=await fixture(t),client=await f.connect(),inbox=await f.connect('inbox',[f.project,'mira']);assert.deepEqual((await inbox.listTools()).tools,JSON.parse(await readFile('fixtures/contracts/inbox.json')));
 const invoke=async(name,args={})=>unpack(await client.callTool({name,arguments:args}));
 assert.deepEqual(await invoke('configure_reporting',{project:f.project,persona:'mira',coordinator_thread:thread}),{configured:true});
 const job=await invoke('submit_job',{project:f.project,persona:'mira',text:'durable'});assert.equal(job.state,'pending');assert.equal((await invoke('list_jobs'))[0].id,job.jobId);assert.deepEqual(JSON.parse((await invoke('job_status',{job_id:job.jobId})).content),[{type:'text',text:'durable'}]);assert.deepEqual(await invoke('cancel_job',{job_id:job.jobId}),{state:'cancelled'});assert.deepEqual(await invoke('cancel_job',{job_id:job.jobId}),{state:'cancelled'});
 const pending=await invoke('submit_job',{project:f.project,persona:'mira',text:'running'});const store=f.db();assert.equal(store.claim('jobs').id,pending.jobId);store.close();assert.deepEqual(await invoke('cancel_job',{job_id:pending.jobId}),{cancelled:true});assert.equal(f.calls.at(-1)[1].requestId,pending.jobId);
 const report=unpack(await inbox.callTool({name:'report_progress',arguments:{message:'actionable',persona:'mira-clone'}}));assert.equal(report.state,'pending');
 const decision=unpack(await inbox.callTool({name:'ask_decision',arguments:{question:'choose?'}}));assert.equal(decision.state,'awaiting-human-decision');
 await invoke('configure_reporting',{project:f.project,persona:'mira',coordinator_thread:'00000000-0000-0000-0000-000000000002'});
 const next=await invoke('answer_decision',{report_id:decision.reportId,answer:'human answer'});assert.equal(next.state,'pending');const row=await invoke('job_status',{job_id:next.jobId});assert.equal(row.thread,thread);assert.equal(row.session,'original-mira');assert.match(row.content,/human answer/);
 assert.equal((await client.callTool({name:'answer_decision',arguments:{report_id:decision.reportId,answer:'again'}})).isError,true);const reports=await invoke('list_reports');assert.equal(reports.length,2);assert.equal(reports[0].persona,'mira');assert.equal(reports[0].kind,'status');assert.equal(reports[0].body,'actionable');assert.equal(reports[1].kind,'decision');assert.equal(reports[1].body,'choose?');assert.equal(reports[1].answer,'human answer');
 for(const args of [{text:''},{text:'x',images:['relative.png']},{text:'x',images:['/bad.svg']}])assert.equal((await client.callTool({name:'submit_job',arguments:{project:f.project,persona:'mira',...args}})).isError,true);
 const png=join(f.root,'fixture.png');await writeFile(png,Buffer.from('image bytes'));const imageJob=await invoke('submit_job',{project:f.project,persona:'mira',text:'',images:[png]});assert.deepEqual(JSON.parse((await invoke('job_status',{job_id:imageJob.jobId})).content)[1],{type:'image',mimeType:'image/png',data:Buffer.from('image bytes').toString('base64')});
});

test('MCP image validation checks existing paths, MIME mapping, whitespace and the size ceiling',async t=>{
 const f=await fixture(t),client=await f.connect();unpack(await client.callTool({name:'configure_reporting',arguments:{project:f.project,persona:'mira',coordinator_thread:thread}}));
 const submit=(text,images)=>client.callTool({name:'submit_job',arguments:{project:f.project,persona:'mira',text,images}});
 assert.match((await submit('  ',null)).content[0].text,/Nonempty prompt/);
 const {relative}=await import('node:path');const {open}=await import('node:fs/promises');
 const png=join(f.root,'exists.png');await writeFile(png,'bytes');const svg=join(f.root,'exists.svg');await writeFile(svg,'bytes');
 for(const file of [relative(process.cwd(),png),svg])assert.match((await submit('x',[file])).content[0].text,/absolute raster image/);
 const huge=join(f.root,'too-large.png');const h=await open(huge,'w');await h.truncate(20*1024*1024+1);await h.close();assert.match((await submit('x',[huge])).content[0].text,/at most 20 MiB/);const boundary=await open(huge,'r+');await boundary.truncate(20*1024*1024);await boundary.close();assert.equal(typeof unpack(await submit('',[huge])).jobId,'string');
 for(const [ext,mime] of [['jpg','image/jpeg'],['jpeg','image/jpeg'],['webp','image/webp'],['gif','image/gif']]){const path=join(f.root,'valid.'+ext);const bytes=Buffer.alloc(22000,3);await writeFile(path,bytes);const job=unpack(await submit('',[path]));const row=unpack(await client.callTool({name:'job_status',arguments:{job_id:job.jobId}}));assert.deepEqual(JSON.parse(row.content)[1],{type:'image',mimeType:mime,data:bytes.toString('base64')});}
});
