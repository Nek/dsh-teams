#!/usr/bin/env node
import pkg from '../package.json' with {type: 'json'};
import { parseArgs } from 'node:util';
import * as team from './team/service.ts';
export async function main(args = process.argv.slice(2)) {
  const [command, ...rest] = args;
  if (command === '--version') return pkg.version;
  if (command === '--help' || command === '-h') return 'Usage: dsh-teams <list-projects|create|add|start|stop|status|sync|ask|setup> [arguments]';
  const spec: Record<string, {
    count: number;
    options: string[];
  }> = {
    'list-projects': {
      count: 0,
      options: []
    },
    create: {
      count: 1,
      options: ['title']
    },
    add: {
      count: 2,
      options: ['title', 'role', 'session']
    },
    ask: {
      count: 3,
      options: []
    },
    setup: {
      count: 1,
      options: ['coordinator-thread']
    },
    start: {
      count: 1,
      options: []
    },
    stop: {
      count: 1,
      options: []
    },
    status: {
      count: 1,
      options: []
    },
    sync: {
      count: 1,
      options: []
    }
  };
  if (!Object.hasOwn(spec, command)) throw Error('Expected list-projects, create, add, start, stop, status, sync, ask or setup');
  if (rest.includes('--help') || rest.includes('-h')) return `Usage: dsh-teams ${command} (${spec[command].count} positional arguments) ${spec[command].options.map(key => '--' + key + ' VALUE').join(' ')}`;
  const options = Object.fromEntries(spec[command].options.map(key => [key, {
    type: 'string' as const
  }]));
  const {
    values,
    positionals
  } = parseArgs({
    args: rest,
    allowPositionals: true,
    options
  });
  if (positionals.length !== spec[command].count) throw Error('Unexpected or missing positional argument');
  const [project, id, text] = positionals;
  const required = (value: string | undefined, name: string) => {
    if (value === undefined) throw Error('Required argument: ' + name);
    return value;
  };
  if (command === 'list-projects') return team.listProjects();
  required(project, 'project');
  if (command === 'create') return team.createProject(project, required(values.title, '--title'));
  if (command === 'add') return team.addPersona(project, required(id, 'id'), required(values.title, '--title'), required(values.role, '--role'), values.session ?? '');
  if (command === 'ask') return team.askPersona(project, required(id, 'id'), required(text, 'text'));
  if (command === 'setup') return team.setupTeam(project, required(values['coordinator-thread'], '--coordinator-thread'));
  if (['start', 'stop', 'status', 'sync'].includes(command)) return team.lifecycle(project, command);
  throw Error('Expected list-projects, create, add, start, stop, status, sync, ask or setup');
}
if (import.meta.main) { const result = await main(); console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2)); }
