import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,unlink,realpath} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {createServer} from 'node:http';import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';import {acquire} from '../src/runtime/lock.ts';import {Store} from '../src/reporting/store.ts';import {Client} from '@modelcontextprotocol/sdk/client/index.js';import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
export async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-integration-'))),profile=join(root,'profile'),project=join(root,'project'),calls=[],clients=[],pids=[],control={sessions:[],registrationError:null,holdResponses:false,held:[]};
 await Promise.all([mkdir(join(root,'.runtime/acp-connector/dist'),{recursive:true}),mkdir(join(root,'dist'),{recursive:true}),mkdir(join(profile,'profiles/desktop'),{recursive:true}),mkdir(join(project,'.dsh-team'),{recursive:true}),mkdir(join(root,'bin'))]);
 await writeFile(join(root,'.runtime/acp-connector/package.json'),JSON.stringify({type:'commonjs'}));
 const patch=join(profile,'profiles/desktop/cordis.patch.yml');await writeFile(patch,'# unrelated profile\n');await writeFile(join(root,'dist/register.mjs'),'// fixture registration');await writeFile(join(root,'dist/cleanup.mjs'),'// fixture cleanup');
 const bundle=await readFile('dist/host-plugin.mjs');await writeFile(join(root,'dist/host-plugin.mjs'),bundle);const revision=createHash('sha256').update(bundle).digest('hex').slice(0,16);
 await writeFile(join(root,'.runtime/ports.json'),JSON.stringify(Array.from({length:1000},(_,i)=>18800+i)));
 await writeFile(join(root,'bin/codex'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 await writeFile(join(root,'.runtime/acp-connector/dist/index.js'),`setTimeout(()=>process.exit(88),12000).unref();const fs=require('node:fs');const http=require('node:http');const dir=process.argv[3];const cfg=JSON.parse(fs.readFileSync(dir+'/acp-connector.jsonc'));const s=http.createServer(async(q,r)=>{let b='';for await(const c of q)b+=c;fs.appendFileSync(dir+'/http-calls.jsonl',JSON.stringify({url:q.url,body:b})+'\\n');r.setHeader('content-type','application/json');r.end(JSON.stringify(q.url==='/health'?{session:cfg.sessionId}:{ok:true}));});s.listen(cfg.http.port,'127.0.0.1');process.on('SIGTERM',()=>s.close(()=>process.exit()));`);
 const server=createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const params=JSON.parse(body);calls.push([req.url,params]);res.setHeader('Content-Type','application/json');if(req.headers.authorization!=='Bearer fixture-token'){res.statusCode=403;res.end('{}');return;}
 if(control.holdResponses){control.held.push(res);return;}
 const results={'/status':{version:control.version??1,revision:control.revision??revision,sessions:control.sessions},'/prompt':{response:'fixture reply',stopReason:'end_turn'},'/models':{configOptions:[]},'/model':{configOptions:[]},'/cancel':{cancelled:true},'/create':{sessionId:'new-session'},'/detach':{detached:true}};res.end(JSON.stringify(results[req.url]??{}));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const runtime={url:`http://127.0.0.1:${server.address().port}`,token:'fixture-token'};await writeFile(join(root,'.runtime/desktop-host.json'),JSON.stringify(runtime));
 const lock=await acquire(join(root,'.runtime/reporting.lock'));const people={};
 for(const [id,sessionId] of [['mira','original-mira'],['mira-clone','original-clone']]){
  const directory=join(project,'.dsh-team',id);await mkdir(directory);const portServer=createServer();await new Promise(r=>portServer.listen(0,'127.0.0.1',r));const httpPort=portServer.address().port;await new Promise(r=>portServer.close(r));
  people[id]={directory,title:id,role:'fixture',httpPort,a2aPort:httpPort+1,peerId:'team-fixture-'+id,sessionId};
  await writeFile(join(directory,'host-client.json'),JSON.stringify({clientId:id+'-stable',sessionId}));await writeFile(join(directory,'acp-connector.jsonc'),JSON.stringify({sessionId,http:{port:httpPort},a2a:{enabled:true,id:'team-fixture-'+id},reminders:{keep:'untouched'}}));await writeFile(join(directory,'session.json'),JSON.stringify({cwd:project,mcpServers:[]}));
 }
 const manifest={id:'team-fixture',title:'fixture',personas:people};await writeFile(join(project,'.dsh-team/team.json'),JSON.stringify(manifest));
 let stopped=false;const seen=new Set();
 const watcher=(async()=>{while(!stopped){const current=await readFile(patch,'utf8');for(const match of current.matchAll(/request: ("[^\n]+")\n        result: ("[^\n]+")/g)){const request=JSON.parse(match[1]),result=JSON.parse(match[2]);if(seen.has(request))continue;seen.add(request);const value=JSON.parse(await readFile(request,'utf8'));calls.push(['registration',value]);await control.registrationGate;await writeFile(result,JSON.stringify(control.registrationError?{error:control.registrationError}:control.registrationResult?control.registrationResult(value):value.action==='list'?[]:{workspaceId:'workspace-fixture',...value}));}await delay(5);}})();
 // Mutated profile-path fallbacks must stay inside the disposable installation.
 const env={...process.env,HOME:root,DSH_TEAM_ROOT:root,DSH_PROFILE_ROOT:profile,PATH:join(root,'bin')+':'+process.env.PATH};
 async function connect(entry='coordinator',args=[],capabilities={},onElicit){const client=new Client({name:'test-client',version:'1'},{capabilities});if(onElicit)client.setRequestHandler(ElicitRequestSchema,onElicit);const transport=new StdioClientTransport({command:process.execPath,args:[`src/mcp/${entry}.ts`,...args],env,stderr:'pipe'});await client.connect(transport);clients.push(client);return client;}
 t.after(async()=>{await Promise.all(clients.map(c=>c.close()));for(const p of Object.values(people)){try{const pid=Number(await readFile(join(p.directory,'pid'),'utf8'));process.kill(pid,'SIGTERM');}catch{}}stopped=true;await watcher;server.closeAllConnections();await new Promise(r=>server.close(r));await lock.close();await rm(root,{recursive:true,force:true});});
 const db=()=>new Store(join(root,'.runtime/reporting.sqlite3'));
 return {root,profile,project,people,manifest,calls,patch,connect,env,db,lock,control};
}
export function unpack(result){if(result.isError)throw Error(result.content.map(c=>c.text).join('\n'));return result.structuredContent?.result??(result.content.length?JSON.parse(result.content[0].text):[]);}
