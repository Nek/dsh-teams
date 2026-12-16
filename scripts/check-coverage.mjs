import {readFile, writeFile, rename, readdir} from 'node:fs/promises';
import {relative, resolve} from 'node:path';

const metrics = ['lines', 'statements', 'functions', 'branches'];
function counts(row, name) {
  const value = row?.[name];
  if (!value || !Number.isSafeInteger(value.covered) || !Number.isSafeInteger(value.total) || value.covered < 0 || value.total < value.covered) throw Error('Invalid coverage counts: ' + name);
  return value;
}
const ratio = value => value.total === 0 ? 1 : value.covered / value.total;

export function ratchet(current, baseline, expected) {
  if (!expected.length || !current.total?.lines?.total) throw Error('Coverage report is empty');
  if (!baseline.total) throw Error('Coverage baseline is missing');
  const keys = ['total', ...expected].sort();
  if (JSON.stringify(Object.keys(current).sort()) !== JSON.stringify(keys)) throw Error('Coverage source inventory mismatch');
  const next = {};
  for (const file of keys) {
    next[file] = {};
    for (const metric of metrics) {
      const actual = counts(current[file], metric);
      const prior = counts(baseline[file] ?? baseline.total, metric);
      if (ratio(actual) < ratio(prior)) throw Error(`Coverage regressed: ${file} ${metric} (${actual.covered}/${actual.total} below ${prior.covered}/${prior.total})`);
      next[file][metric] = ratio(actual) > ratio(prior) || !baseline[file] ? {covered: actual.covered, total: actual.total} : {...prior};
    }
  }
  return next;
}

export async function checkCoverage(root = process.cwd()) {
  const expected = [
    ...(await readdir(resolve(root, 'src'), {recursive: true})).filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')).map(f => 'src/' + f),
    'scripts/install-adapter.mjs', 'scripts/check-privacy.mjs', 'scripts/check-coverage.mjs'
  ].sort();
  const report = JSON.parse(await readFile(resolve(root, 'coverage/coverage-summary.json'), 'utf8'));
  const current = Object.fromEntries(Object.entries(report).map(([file, value]) => [file === 'total' ? file : relative(root, resolve(root, file)), value]));
  const path = resolve(root, 'coverage-baseline.json');
  const baseline = JSON.parse(await readFile(path, 'utf8'));
  const next = ratchet(current, baseline, expected);
  if (JSON.stringify(next) !== JSON.stringify(baseline)) {
    await writeFile(path + '.tmp', JSON.stringify(next, null, 2) + '\n');
    await rename(path + '.tmp', path);
    console.log('Coverage passed; improved baselines saved automatically.');
  } else console.log('Coverage passed; no baseline increase.');
}
if (import.meta.main) await checkCoverage();
