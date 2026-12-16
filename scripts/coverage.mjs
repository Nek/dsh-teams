import {mkdir, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkCoverage} from './check-coverage.mjs';

export function realCoverage(report) {
  // Node gives generated mock modules the real source URL; c8 otherwise merges their fake bodies into it.
  return {...report, result: report.result.filter(entry => !entry.url.startsWith('file:') || !new URL(entry.url).searchParams.has('node-test-mock'))};
}

export async function coverage(root = process.cwd()) {
  const output = resolve(root, 'coverage');
  await rm(output, {recursive: true, force: true});
  const temporary = resolve(output, 'tmp');
  await mkdir(temporary, {recursive: true});
  const tests = spawnSync('npm', ['run', 'test:ts'], {cwd: root, stdio: 'inherit', env: {...process.env, NODE_V8_COVERAGE: temporary}});
  if (tests.error) throw tests.error;
  for (const name of await readdir(temporary)) {
    if (!name.endsWith('.json')) continue;
    const path = resolve(temporary, name);
    await writeFile(path, JSON.stringify(realCoverage(JSON.parse(await readFile(path, 'utf8')))));
  }
  const report = spawnSync(process.execPath, [resolve(root, 'node_modules/c8/bin/c8.js'), 'report'], {cwd: root, stdio: 'inherit'});
  if (report.error) throw report.error;
  if (tests.status !== 0 || report.status !== 0) throw Error('Tests or coverage reporting failed; baseline unchanged');
  await checkCoverage(root);
}
if (import.meta.main) await coverage();
