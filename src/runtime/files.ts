import { readFile, writeFile, rename } from 'node:fs/promises';
export async function readJson<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}
export async function writeJson(path: string, value: unknown) {
  await writeFile(path + '.tmp', JSON.stringify(value, null, 2) + '\n');
  await rename(path + '.tmp', path);
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
