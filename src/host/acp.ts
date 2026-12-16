#!/usr/bin/env node
// Protocol framing/validation belongs to the official ACP SDK, not this bridge.
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';
const [runtimePath, identityPath] = process.argv.slice(2);
const runtime: {
  url: string;
  token: string;
} = JSON.parse(await readFile(runtimePath, 'utf8'));
const identity: {
  sessionId: string;
  clientId: string;
  reportServer?: import('@agentclientprotocol/sdk').McpServer;
} = JSON.parse(await readFile(identityPath, 'utf8'));
async function call(path: string, params: object) {
  const response = await fetch(runtime.url + path, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${runtime.token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      ...params,
      clientId: identity.clientId
    }),
    signal: AbortSignal.timeout(250000)
  });
  const result = (await response.json()) as {
    error?: string;
    response: string;
    stopReason: import('@agentclientprotocol/sdk').StopReason;
    configOptions: import('@agentclientprotocol/sdk').SessionConfigOption[];
  };
  if (!response.ok) throw Error(result.error);
  return result;
}
function check(sessionId: string) {
  if (sessionId !== identity.sessionId) throw Error('Session identity mismatch');
}
let activeRequest: string | undefined;
const connection = agent({
  name: 'dsh-desktop-session-bridge'
}).onRequest(methods.agent.initialize, () => ({
  protocolVersion: PROTOCOL_VERSION,
  agentCapabilities: {
    sessionCapabilities: {
      resume: {}
    },
    mcpCapabilities: {
      http: false
    },
    promptCapabilities: {
      image: true,
      audio: false,
      embeddedContext: false
    }
  },
  authMethods: []
})).onRequest(methods.agent.session.resume, async ({
  params
}) => {
  check(params.sessionId);
  // Reuse the adapter's existing peer and reminder implementations.
  const mcpServers = (params.mcpServers ?? []).filter(s => ['a2a-network', 'agent-reminders'].includes(s.name));
  if (identity.reportServer) mcpServers.push(identity.reportServer);
  await call('/attach', {
    ...params,
    mcpServers
  });
  return call('/models', {
    sessionId: params.sessionId
  });
}).onRequest(methods.agent.session.setConfigOption, async ({
  params
}) => {
  check(params.sessionId);
  if (params.configId !== 'model') throw Error('Unknown config option');
  return call('/model', {
    sessionId: params.sessionId,
    modelId: params.value
  });
}).onRequest('session/set_model', (p: unknown) => {
  if (!p || typeof p !== 'object' || !('sessionId' in p) || typeof p.sessionId !== 'string' || !('modelId' in p) || typeof p.modelId !== 'string') throw Error('Invalid model request');
  return {
    sessionId: p.sessionId,
    modelId: p.modelId
  };
}, async ({
  params
}) => {
  check(params.sessionId);
  await call('/model', params);
  return {};
}).onRequest(methods.agent.session.prompt, async ({
  params
}) => {
  check(params.sessionId);
  if (activeRequest) throw Error('A prompt is already active');
  const requestId = randomUUID();
  activeRequest = requestId;
  let result;
  try {
    result = await call('/prompt', {
      ...params,
      requestId
    });
  } finally {
    activeRequest = undefined;
  }
  await connection.client.notify(methods.client.session.update, {
    sessionId: params.sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text: result.response
      }
    }
  });
  return {
    stopReason: result.stopReason
  };
})
// Cancel only this connection's active request; the host protects human turns.
.onNotification(methods.agent.session.cancel, async ({
  params
}) => {
  check(params.sessionId);
  if (activeRequest) await call('/cancel', {
    sessionId: params.sessionId,
    requestId: activeRequest
  });
}).connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>));
await connection.closed;
