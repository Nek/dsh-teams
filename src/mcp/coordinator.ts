import pkg from '../../package.json' with {type: 'json'};
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { cleanup } from '../cleanup/runtime.ts';
import { describePlan } from '../cleanup/service.ts';
import { confirmCleanup } from '../cleanup/approval.ts';
import { isAbsolute, extname, join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { ToolSchema } from '@modelcontextprotocol/sdk/types.js';
import tools from './coordinator-tools.json' with { type: 'json' };
import { createServer, serve } from './server.ts';
import * as team from '../team/service.ts';
import { load } from '../team/prompt.ts';
import { ROOT, DATABASE, projectPath } from '../runtime/paths.ts';
import { readJson } from '../runtime/files.ts';
import { call, type HostIdentity } from '../host/client.ts';
import { Store, inspectRows } from '../reporting/store.ts';
import { ensureWorker } from '../worker/launch.ts';
async function identity(project: string, persona: string) {
  const {
    manifest
  } = await load(project);
  return readJson<HostIdentity>(join(manifest.personas[persona].directory, 'host-client.json'));
}
function withStore<T>(run: (store: Store) => T) {
  const store = new Store(DATABASE);
  try {
    return run(store);
  } finally {
    store.close();
  }
}
interface Args {
  plan_id: string;
  project: string;
  persona: string;
  title: string;
  role: string;
  session: string;
  action: string;
  coordinator_thread: string;
  text: string;
  model_id: string;
  request_id: string;
  job_id: string;
  report_id: string;
  answer: string;
  images?: string[] | null;
}
const handlers: Record<string, (args: Args, server: Server) => unknown> = {
  prepare_project_cleanup: async a => describePlan(await cleanup.prepare(a.project)),
  project_cleanup_status: async a => describePlan(await cleanup.status(a.plan_id)),
  execute_project_cleanup: async (a, server) => describePlan(await cleanup.execute(a.plan_id, plan => confirmCleanup(server, plan))),
  get_version: () => ({name: pkg.name, version: pkg.version}),
  list_projects: () => team.listProjects(),
  create_project: a => team.createProject(a.project, a.title),
  add_persona: a => team.addPersona(a.project, a.persona, a.title, a.role, a.session),
  team_lifecycle: a => team.lifecycle(a.project, a.action),
  setup_team: a => team.setupTeam(a.project, a.coordinator_thread),
  ask_persona: a => team.askPersona(a.project, a.persona, a.text),
  persona_models: async a => call(ROOT, a.model_id ? '/model' : '/models', {
    ...(await identity(a.project, a.persona)),
    ...(a.model_id ? {
      modelId: a.model_id
    } : {})
  }),
  cancel_request: async a => call(ROOT, '/cancel', {
    ...(await identity(a.project, a.persona)),
    requestId: a.request_id
  }),
  configure_reporting: async a => {
    const {
      project,
      manifest
    } = await load(a.project);
    withStore(s => s.bind(project, a.persona, manifest.personas[a.persona].sessionId, a.coordinator_thread));
    await ensureWorker();
    return {
      configured: true
    };
  },
  list_reporting_bindings: () => inspectRows(DATABASE, 'SELECT project,persona,session,thread FROM bindings ORDER BY project,persona'),
  list_jobs: () => inspectRows(DATABASE, 'SELECT id,project,persona,session,thread,state,created,error FROM jobs ORDER BY rowid'),
  submit_job: async a => {
    const content: unknown[] = [{
        type: 'text',
        text: a.text
      }],
      mimes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif'
      };
    for (const path of a.images ?? []) {
      const mime = mimes[extname(path).toLowerCase()];
      if (!isAbsolute(path) || !mime || (await stat(path)).size > 20 * 1024 * 1024) throw Error('Expected an absolute raster image path of at most 20 MiB');
      content.push({
        type: 'image',
        mimeType: mime,
        data: (await readFile(path)).toString('base64')
      });
    }
    if (!a.text.trim() && !a.images?.length) throw Error('Nonempty prompt required');
    const id = withStore(s => s.submit(projectPath(a.project), a.persona, content));
    await ensureWorker();
    return {
      jobId: id,
      state: 'pending'
    };
  },
  job_status: a => withStore(s => s.getJob(a.job_id)),
  cancel_job: async (a, server) => {
    const row = withStore(s => s.cancelPending(a.job_id) ? null : s.getJob(a.job_id));
    if (!row) return {
      state: 'cancelled'
    };
    if (row.state === 'running') return handlers.cancel_request({
      ...a,
      project: row.project,
      persona: row.persona,
      request_id: a.job_id
    }, server);
    return {
      state: withStore(s => s.getJob(a.job_id)).state
    };
  },
  list_reports: () => withStore(s => s.reports()),
  answer_decision: async a => {
    const id = withStore(s => s.answer(a.report_id, a.answer));
    await ensureWorker();
    return {
      jobId: id,
      state: 'pending'
    };
  }
};
await serve(createServer('dsh-teams', tools.map(t => ToolSchema.parse(t)), async (name, args, server) => handlers[name](args as unknown as Args, server)));
