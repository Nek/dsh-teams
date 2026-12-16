import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { ActorHost } from './sessions.ts';
import type { Context, Server } from './types.d.ts';
import type { AddressInfo } from 'node:net';
interface PluginContext extends Context {
  effect(fn: () => () => Promise<void>): void;
}
interface Config {
  mcpModule: string;
  runtime: string;
  revision: string;
}
export const name = 'dsh-team-host';
export const inject = ['sessionController', 'agents'];
export async function apply(ctx: PluginContext, config: Config) {
  const Mcp = await import(config.mcpModule);
  const service = new ActorHost(ctx, async (agent, server, cwd) => {
    if (server.type || !isAbsolute(server.command) || !/^[a-zA-Z0-9_-]{1,32}$/.test(server.name)) throw Error('Only named stdio MCP servers with absolute commands are supported');
    const env = Object.fromEntries(server.env.map(v => [v.name, v.value]));
    return await agent.ctx.plugin(Mcp, {
      ...Mcp.Config({
        transport: 'stdio',
        serverName: server.name,
        command: server.command,
        args: server.args,
        env,
        cwd,
        failOnStartupError: true
      }),
      env
    });
  });
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, {
        'Content-Type': 'application/json'
      });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${token}`) return reply(403, {
      error: 'Forbidden'
    });
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 33554432) throw Error('Request too large');
      }
      const params = JSON.parse(body);
      let result;
      if (req.url === '/status') result = {
        version: 1,
        revision: config.revision,
        sessions: service.status()
      };else if (req.url === '/attach') result = await service.attach(params);else if (req.url === '/cancel') result = await service.cancel(params);else if (req.url === '/models') result = await service.models(params);else if (req.url === '/model') result = await service.setModel(params);else if (req.url === '/prompt') result = await service.prompt(params);else if (req.url === '/detach') result = await service.detach(params);else if (req.url === '/create') {
        result = await ctx.sessionController.create({
          cwd: params.cwd
        });
        await ctx.sessionController.rename({
          sessionId: result.sessionId,
          title: params.title
        });
      } else throw Error('Unknown operation');
      reply(200, result);
    } catch (error) {
      reply(400, {
        error: String(error)
      });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  await writeFile(config.runtime, JSON.stringify({
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token
  }), {
    mode: 0o600
  });
  ctx.effect(() => async () => {
    server.close();
    await service.close();
    await unlink(config.runtime).catch(() => {});
  });
}
