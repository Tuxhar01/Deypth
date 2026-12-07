/**
 * Loads apps/web environment files exactly as Next.js does (via @next/env, resolved through the
 * installed `next` package), without touching process.env. Root scripts and Vitest do not load
 * any .env file on their own, so anything that needs the web configuration goes through here.
 *
 * Never print values returned by this module.
 */
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.resolve(here, '../../apps/web');

interface NextEnvModule {
  loadEnvConfig: (
    dir: string,
    dev?: boolean,
    log?: { info: (...a: unknown[]) => void; error: (...a: unknown[]) => void },
    forceReload?: boolean,
  ) => { combinedEnv: Record<string, string | undefined>; loadedEnvFiles: { path: string }[] };
}

export function loadWebEnv(mode: 'development' | 'production' = 'development'): {
  env: Record<string, string | undefined>;
  files: string[];
} {
  const webRequire = createRequire(path.join(WEB_DIR, 'package.json'));
  const nextPkg = webRequire.resolve('next/package.json');
  const nextEnv = createRequire(nextPkg)('@next/env') as NextEnvModule;
  const before = { ...process.env };
  const silent = { info: () => undefined, error: () => undefined };
  const { combinedEnv, loadedEnvFiles } = nextEnv.loadEnvConfig(
    WEB_DIR,
    mode === 'development',
    silent,
    true,
  );
  // combinedEnv is process.env itself: copy it, then restore process.env.
  const env = { ...combinedEnv };
  const files = loadedEnvFiles.map((f) => path.relative(WEB_DIR, path.resolve(WEB_DIR, f.path)));
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  return { env, files };
}

export interface UrlFacts {
  present: boolean;
  scheme: string | null;
  pooled: boolean;
  /** Neon endpoint id with "-pooler" removed, hashed: compares endpoints without printing them. */
  endpointFingerprint: string | null;
  databaseFingerprint: string | null;
  sslmode: string | null;
  channelBinding: string | null;
}

import * as crypto from 'node:crypto';
const fp = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);

export function describeDatabaseUrl(value: string | undefined): UrlFacts {
  if (!value) {
    return {
      present: false,
      scheme: null,
      pooled: false,
      endpointFingerprint: null,
      databaseFingerprint: null,
      sslmode: null,
      channelBinding: null,
    };
  }
  try {
    const u = new URL(value);
    const host = u.hostname.toLowerCase();
    const first = host.split('.')[0] ?? '';
    const pooled = first.endsWith('-pooler');
    const endpoint = pooled ? first.slice(0, -'-pooler'.length) : first;
    const rest = host.split('.').slice(1).join('.');
    return {
      present: true,
      scheme: u.protocol.replace(':', ''),
      pooled,
      endpointFingerprint: fp(`${endpoint}.${rest}`),
      databaseFingerprint: fp(u.pathname),
      sslmode: u.searchParams.get('sslmode'),
      channelBinding: u.searchParams.get('channel_binding'),
    };
  } catch {
    return {
      present: true,
      scheme: 'unparseable',
      pooled: false,
      endpointFingerprint: null,
      databaseFingerprint: null,
      sslmode: null,
      channelBinding: null,
    };
  }
}

/** Direct (non-pooled) form of a Neon URL: removes "-pooler" from the first host label. */
export function toDirectUrl(value: string): string {
  const u = new URL(value);
  const labels = u.hostname.split('.');
  if (labels[0]?.endsWith('-pooler')) labels[0] = labels[0].slice(0, -'-pooler'.length);
  u.hostname = labels.join('.');
  return u.toString();
}
