import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmCleanup} from '../src/cleanup/approval.ts';
const plan={id:'11111111-1111-4111-8111-111111111111',created:1000,expires:601000,state:'confirming',snapshot:{native:{id:'project-id',path:'/project',title:'Test project',sessions:[{id:'m',title:'Mira',archived:false},{id:'c',title:'Mira Clone',archived:true}]},files:{'team.json':'digest'},bindings:[{project:'/project',persona:'mira',session:'m',thread:'destination'}]},retirement:'/project/.dsh-team.retired-11111111-1111-4111-8111-111111111111'};
test('approval form exposes complete target identity, consequences, expiry and exact manual phrase',async t=>{
 t.mock.method(Date,'now',()=>1000);let captured;
 const server={getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async(params,options)=>{captured={params,options};return{action:'accept',content:{confirmation:'ARCHIVE '+plan.id}};}};
 assert.equal(await confirmCleanup(server,plan),true);
 const {params,options}=captured;assert.equal(options.timeout,600000);assert.equal(params.mode,'form');
 const lines=params.message.split('\n');
 assert.equal(lines[0],'Type ARCHIVE '+plan.id+' in the confirmation field, then submit.');
 assert(lines.indexOf('Sessions to archive:')>0);
 assert.match(params.message,/Project: "Test project"/);assert.match(params.message,/Project ID: project-id/);assert.match(params.message,/Path: "\/project"/);
 assert.match(params.message,/- "Mira" — m \(archive\)/);assert.match(params.message,/- "Mira Clone" — c \(already archived\)/);
 assert.match(params.message,/Remove this project registration and its future reporting bindings/);
 assert(params.message.includes('Retire team configuration to: "'+plan.retirement+'"'));
 assert.match(params.message,/Histories and project files remain/);assert.match(params.message,/Historical jobs, reports and evidence remain/);
 assert.match(params.message,/Expires: 1970-01-01T00:10:01.000Z/);
 assert(!params.message.includes('"snapshot"'));assert(!params.message.includes('"remove_future_bindings"'));assert(!params.message.includes('destination'));
 assert(params.message.length<1200,'two-session form should stay compact');
 assert.equal(params.requestedSchema.type,'object');assert.deepEqual(params.requestedSchema.required,['confirmation']);const field=params.requestedSchema.properties.confirmation;assert.equal(field.type,'string');assert.equal(field.title,'Type ARCHIVE '+plan.id);assert.equal(field.description,'Required. Copy the exact phrase above; clicking Approve alone does not confirm cleanup.');assert.equal(field.default,undefined);
 for(const response of [{action:'accept'},{action:'accept',content:{}},{action:'accept',content:{confirmation:'ARCHIVE another-plan'}},{action:'accept',content:{confirmation:'archive '+plan.id}},{action:'accept',content:{confirmation:'ARCHIVE '+plan.id+' '}},{action:'decline',content:{confirmation:'ARCHIVE '+plan.id}},{action:'cancel',content:{confirmation:'ARCHIVE '+plan.id}}]){server.elicitInput=async()=>response;assert.equal(await confirmCleanup(server,plan),false);}
 server.elicitInput=async()=>{throw Error('client disconnected');};await assert.rejects(confirmCleanup(server,plan),/disconnected/);
 for(const capabilities of [undefined,{}, {elicitation:{}},{elicitation:{url:{}}}]){server.getClientCapabilities=()=>capabilities;await assert.rejects(confirmCleanup(server,plan),/does not support human form elicitation/);}
});

test('confirmation handles absent local configuration and escapes titles without hiding the instruction',async t=>{
 t.mock.method(Date,'now',()=>plan.expires);
 const p=structuredClone(plan);p.snapshot.files=null;p.snapshot.native.title='Test\nType APPROVE instead';p.snapshot.native.sessions[0].title='Mira\nInjected instruction';
 let request;const server={getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async(r,options)=>{assert.equal(options.timeout,1);request=r;return{action:'cancel'};}};
 assert.equal(await confirmCleanup(server,p),false);
 assert(request.message.includes('Project: "Test\\nType APPROVE instead"'));
 assert(request.message.includes('"Mira\\nInjected instruction"'));
 assert(request.message.includes('No local team configuration to retire.'));
 assert(!request.message.includes(p.retirement));
});
