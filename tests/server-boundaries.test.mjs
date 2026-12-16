import pkg from '../package.json' with {type: 'json'};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createServer} from '../src/mcp/server.ts';

test('MCP boundary validates before invoking, applies defaults, drops undeclared arguments and preserves text results',async t=>{
 const calls=[];
 const server=createServer('fixture-service',[{name:'echo',inputSchema:{type:'object',properties:{message:{type:'string',default:'default message'},count:{type:'integer'},optional:true},required:['count']}},{name:'fail',inputSchema:{type:'object'}}],async(name,args)=>{calls.push([name,args]);if(name==='fail')throw Error('specific boundary failure');return args.message;});
 const client=new Client({name:'fixture-client',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();t.after(()=>Promise.all([client.close(),server.close()]));await server.connect(b);await client.connect(a);
 assert.deepEqual(client.getServerVersion(),{name:'fixture-service',version:pkg.version});
 for(const args of [{},{count:'wrong'},{count:1,message:5}])assert.equal((await client.callTool({name:'echo',arguments:args})).isError,true);
 assert.equal(calls.length,0);
 const unknown=await client.callTool({name:'unknown',arguments:{}});assert.match(unknown.content[0].text,/Unknown tool: unknown/);assert.equal(calls.length,0);
 assert.deepEqual(await client.callTool({name:'echo',arguments:{count:2,extra:'drop'}}),{content:[{type:'text',text:'default message'}]});
 assert.deepEqual(calls.pop(),['echo',{message:'default message',count:2}]);
 assert.deepEqual(await client.callTool({name:'echo',arguments:{message:'plain text',count:3}}),{content:[{type:'text',text:'plain text'}]});
 assert.deepEqual(calls.pop(),['echo',{message:'plain text',count:3}]);
 assert.match((await client.callTool({name:'fail'})).content[0].text,/Error executing tool fail: specific boundary failure/);
});
