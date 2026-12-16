import { readJson } from '../runtime/files.ts';
import { join } from 'node:path';
export interface HostIdentity {
  clientId: string;
  sessionId: string;
  reportServer?: unknown;
}
export interface HostRuntime {
  url: string;
  token: string;
}
export async function post<T>(url: string, params: unknown, timeout = 15000, token?: string): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? {
        Authorization: `Bearer ${token}`
      } : {})
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeout)
  });
  const result = (await response.json()) as T & {
    error?: string;
  };
  if (!response.ok) throw Error(result.error ?? `HTTP ${response.status}`);
  return result;
}
export async function call<T = unknown>(root: string, path: string, params: unknown, timeout = 15000): Promise<T> {
  const runtime = await readJson<HostRuntime>(join(root, '.runtime/desktop-host.json'));
  return post<T>(runtime.url + path, params, timeout, runtime.token);
}
