import pkg from '../../package.json' with {type: 'json'};
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { errorText } from '../runtime/files.ts';
export function createServer(name: string, tools: Tool[], invoke: (name: string, args: Record<string, unknown>, server: Server) => Promise<unknown>) {
  const server = new Server({
      name,
      version: pkg.version
    }, {
      capabilities: {
        tools: {}
      }
    }),
    validator = new AjvJsonSchemaValidator();
  const validators = new Map(tools.map(tool => [tool.name, validator.getValidator(tool.inputSchema)]));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools
  }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const name = request.params.name;
    try {
      const tool = tools.find(t => t.name === name);
      if (!tool) throw Error('Unknown tool: ' + name);
      const supplied = request.params.arguments ?? {},
        checked = validators.get(name)!(supplied);
      if (!checked.valid) throw Error(checked.errorMessage);
      const args: Record<string, unknown> = {};
      for (const [key, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (key in supplied) args[key] = supplied[key];else if (schema && typeof schema === 'object' && 'default' in schema) args[key] = schema.default;
      }
      const result = await invoke(name, args, server),
        items = Array.isArray(result) ? result : [result];
      return {
        content: items.map(value => ({
          type: 'text' as const,
          text: typeof value === 'string' ? value : JSON.stringify(value, null, 2)
        })),
        ...(tool.outputSchema ? {
          structuredContent: {
            result
          }
        } : {})
      };
    } catch (error) {
      return {
        isError: true,
        content: [{
          type: 'text' as const,
          text: `Error executing tool ${name}: ${errorText(error)}`
        }]
      };
    }
  });
  return server;
}
export async function serve(server: Server) {
  await server.connect(new StdioServerTransport());
}
