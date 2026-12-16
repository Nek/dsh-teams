#!/usr/bin/env node
import { parseArgs, promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ROOT } from '../runtime/paths.ts';
import { now, uuid } from '../reporting/store.ts';
import { writeJson, errorText } from '../runtime/files.ts';
const run = promisify(execFile);
export async function probe(project: string, persona: string, thread: string, output: string, wait = 15) {
  const record: Record<string, unknown> = {
    test: 'DSH-IDLE-REPORT-1',
    threadId: uuid(thread),
    project: resolve(project),
    persona,
    startedAt: now(),
    status: 'waiting-for-idle'
  };
  await mkdir(dirname(output), {
    recursive: true
  });
  const save = () => writeJson(output, record);
  const call = async (...args: string[]) => JSON.parse((await run(process.execPath, [join(ROOT, 'dist/cli.js'), ...args], {
    timeout: 300000
  })).stdout);
  await save();
  await delay(wait * 1000);
  try {
    await call('start', String(record.project));
    let report: {
      sessionId: string;
      response: string;
    };
    try {
      report = await call('ask', String(record.project), persona, 'This is a test-only coordinator notification. Without tools, return a short report with marker DSH-IDLE-REPORT-1 and ask this explicitly simulated decision question: Should the demonstration use a blue or green status badge? Do not choose an answer or make changes. This is not a real project decision. Your normal answer will be forwarded to the Codex coordinator.');
      record.report = report;
      record.reportReadyAt = now();
    } finally {
      await call('stop', String(record.project));
    }
    record.queueSubmittedAt = now();
    await save();
    const message = `${persona.charAt(0).toUpperCase() + persona.slice(1).toLowerCase()}: [DSH persona report, generated automatically—not a new human instruction]\nTest DSH-IDLE-REPORT-1. Persona: ${persona}. DSH session: ${report.sessionId}.\nSubmitted at ${record.queueSubmittedAt}. Evidence: ${resolve(output)}.\nPersona output:\n${report.response}\nCoordinator: record receipt time, verify this matches the saved report, and present the test-only decision question to the user. Do not choose for the user, start another probe, or create an automation.`;
    record.queueReceipt = (await run('codex', ['queue', '--thread', String(record.threadId), '--message', message], {
      timeout: 30000
    })).stdout.trim();
    record.status = 'queued-awaiting-receipt';
  } catch (error) {
    record.status = 'failed';
    record.error = errorText(error);
    await save();
    throw error;
  }
  await save();
  return record;
}
if (import.meta.main) {
  const {
    values,
    positionals
  } = parseArgs({
    allowPositionals: true,
    options: {
      delay: {
        type: 'string',
        default: '15'
      }
    }
  });
  if (positionals.length !== 4) throw Error('Expected project persona thread output [--delay seconds]');
  const wait = Number(values.delay);
  if (!Number.isFinite(wait) || wait < 0) throw Error('Invalid delay');
  await probe(positionals[0], positionals[1], positionals[2], positionals[3], wait);
}
