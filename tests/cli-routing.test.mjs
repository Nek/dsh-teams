import pkg from '../package.json' with {type: 'json'};
import {test} from 'node:test';import assert from 'node:assert/strict';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
const run=promisify(execFile);
test('every CLI command delegates exactly once with unchanged argument ordering and defaults',async()=>{
 assert.equal(await (await import('../src/cli.ts')).main(['--version']),pkg.version);
 const service=new URL('../src/team/service.ts',import.meta.url).href,cli=new URL('../src/cli.ts',import.meta.url).href;
 const script=`import {mock} from 'node:test';const calls=[];const names=['listProjects','createProject','addPersona','askPersona','lifecycle','setupTeam'];mock.module(${JSON.stringify(service)},{namedExports:Object.fromEntries(names.map(name=>[name,(...args)=>{calls.push({name,args});return {ok:true};}]))});const {main}=await import(${JSON.stringify(cli)});for(const args of JSON.parse(process.argv[1]))await main(args);console.log(JSON.stringify(calls));`;
 const args=[['list-projects'],['create','/p','--title','title'],['add','/p','mira','--title','title','--role','role'],['add','/p','clone','--title','Clone','--role','role','--session','original-clone'],['ask','/p','mira','hello'],['setup','/p','--coordinator-thread','thread'],...['start','stop','status','sync'].map(c=>[c,'/p'])];
 const {stdout}=await run(process.execPath,['--experimental-test-module-mocks','--input-type=module','-e',script,JSON.stringify(args)]);
 assert.deepEqual(JSON.parse(stdout),[{name:'listProjects',args:[]},{name:'createProject',args:['/p','title']},{name:'addPersona',args:['/p','mira','title','role','']},{name:'addPersona',args:['/p','clone','Clone','role','original-clone']},{name:'askPersona',args:['/p','mira','hello']},{name:'setupTeam',args:['/p','thread']},...['start','stop','status','sync'].map(c=>({name:'lifecycle',args:['/p',c]}))]);
});
test('CLI help and validation name the actual missing arguments before invoking a service',async()=>{
 const service=new URL('../src/team/service.ts',import.meta.url).href,cli=new URL('../src/cli.ts',import.meta.url).href;
 const script=`import {mock} from 'node:test';mock.module(${JSON.stringify(service)},{namedExports:{}});const {main}=await import(${JSON.stringify(cli)});const errors=[];for(const args of [['bad'],['create','/p'],['add','/p','id'],['add','/p','id','--title','Title'],['setup','/p'],['status']]){try{await main(args);errors.push('accepted');}catch(e){errors.push(e.message);}}console.log(JSON.stringify({help:await main(['add','--help']),errors}));`;
 const result=JSON.parse((await run(process.execPath,['--experimental-test-module-mocks','--input-type=module','-e',script])).stdout);
 assert.equal(result.help,'Usage: dsh-teams add (2 positional arguments) --title VALUE --role VALUE --session VALUE');
 assert.match(result.errors[0],/Expected list-projects, create, add, start, stop, status, sync, ask or setup/);assert.deepEqual(result.errors.slice(1),['Required argument: --title','Required argument: --title','Required argument: --role','Required argument: --coordinator-thread','Unexpected or missing positional argument']);
});

test('commands without options advertise none and reject unexpected flags before delegation',async()=>{
 const service=new URL('../src/team/service.ts',import.meta.url).href,cli=new URL('../src/cli.ts',import.meta.url).href;
 const script=`import {mock} from 'node:test';import assert from 'node:assert/strict';let calls=0;mock.module(${JSON.stringify(service)},{namedExports:Object.fromEntries(['listProjects','askPersona','lifecycle'].map(name=>[name,()=>{calls++;}]))});const {main}=await import(${JSON.stringify(cli)});const commands=[['list-projects',[]],['ask',['/p','mira','question']],...['start','stop','status','sync'].map(c=>[c,['/p']])];for(const[c,args]of commands){assert.equal(await main([c,'--help']),'Usage: dsh-teams '+c+' ('+args.length+' positional arguments) ');await assert.rejects(main([c,...args,'--unexpected','value']),/Unknown option/);}assert.equal(calls,0);console.log('all rejected');`;
 assert.equal((await run(process.execPath,['--experimental-test-module-mocks','--input-type=module','-e',script])).stdout.trim(),'all rejected');
});
