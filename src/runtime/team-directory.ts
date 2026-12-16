import { lstatSync } from 'node:fs';
import { join } from 'node:path';

// Saved persona paths point into the original directory. Never move or split a team.
export function teamDirectory(project: string): string {
  const current = join(project, '.dsh-team');
  const legacy = join(project, '.dhs-team');
  if (!lstatSync(legacy, { throwIfNoEntry: false })) return current;
  if (lstatSync(current, { throwIfNoEntry: false })) throw Error('Both current and legacy team directories exist');
  return legacy;
}
