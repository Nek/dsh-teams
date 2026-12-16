import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { Plan } from './service.ts';
export async function confirmCleanup(server: Server, plan: Plan): Promise<boolean> {
  if (!server.getClientCapabilities()?.elicitation?.form) throw Error('Client does not support human form elicitation; cleanup refused');
  const phrase = 'ARCHIVE ' + plan.id;
  const result = await server.elicitInput({
    mode: 'form',
    message: [
      `Type ${phrase} in the confirmation field, then submit.`,
      '',
      `Project: ${JSON.stringify(plan.snapshot.native.title)}`,
      `Project ID: ${plan.snapshot.native.id}`,
      `Path: ${JSON.stringify(plan.snapshot.native.path)}`,
      '',
      'Sessions to archive:',
      ...plan.snapshot.native.sessions.map(s => `- ${JSON.stringify(s.title)} — ${s.id} (${s.archived ? 'already archived' : 'archive'})`),
      '',
      'Remove this project registration and its future reporting bindings.',
      plan.snapshot.files === null ? 'No local team configuration to retire.' : `Retire team configuration to: ${JSON.stringify(plan.retirement)}`,
      'Histories and project files remain. Historical jobs, reports and evidence remain.',
      `Expires: ${new Date(plan.expires).toISOString()}`
    ].join('\n'),
    requestedSchema: {
      type: 'object',
      properties: {
        confirmation: {
          type: 'string',
          title: 'Type ' + phrase,
          description: 'Required. Copy the exact phrase above; clicking Approve alone does not confirm cleanup.'
        }
      },
      required: ['confirmation']
    }
  }, {
    timeout: Math.max(1, plan.expires - Date.now())
  });
  return result.action === 'accept' && result.content?.confirmation === phrase;
}
