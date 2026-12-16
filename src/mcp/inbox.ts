import { ToolSchema } from '@modelcontextprotocol/sdk/types.js';
import tools from './inbox-tools.json' with { type: 'json' };
import { createServer, serve } from './server.ts';
import { Store } from '../reporting/store.ts';
import { DATABASE } from '../runtime/paths.ts';
import { ensureWorker } from '../worker/launch.ts';
const [project, persona] = process.argv.slice(2);
if (!project || !persona) throw Error('codex-inbox requires a launch-scoped project and persona');
await serve(createServer('codex-inbox', tools.map(t => ToolSchema.parse(t)), async (name, args) => {
  const store = new Store(DATABASE);
  let reportId: string;
  try {
    reportId = store.report(project, persona, name === 'report_progress' ? 'status' : 'decision', String(name === 'report_progress' ? args.message : args.question));
  } finally {
    store.close();
  }
  await ensureWorker();
  return {
    reportId,
    state: name === 'report_progress' ? 'pending' : 'awaiting-human-decision'
  };
}));
