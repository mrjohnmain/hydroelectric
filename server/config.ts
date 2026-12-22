/** Environment parsing. Pure: takes an env object, returns a validated Config or throws a readable Error. */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type TrustProxy = boolean | number | string;

export interface Config {
  port: number;
  host: string;
  /** mysql://user:pass@host:3306/db - when set, MySQL is used instead of SQLite. */
  databaseUrl: string | undefined;
  sqlitePath: string;
  googleClientId: string | undefined;
  /** Lower-case domains; empty means any domain may sign in. */
  allowedEmailDomains: string[];
  sessionDays: number;
  cookieSecure: boolean;
  trustProxy: TrustProxy;
  /** Extra origins (besides the request's own) allowed to send mutating requests. */
  allowedOrigins: string[];
  /** Lower-case, de-duplicated, syntactically valid addresses of the administrators (from ADMIN_EMAILS and config/admin.json). */
  adminEmails: string[];
  /** Admin needs no sign-in for requests from this machine. True only if NODE_ENV isn't production, HOST is loopback and ADMIN_EMAILS is empty (ADMIN_DEV=0 turns it off). */
  adminDev: boolean;
  staticDir: string;
  production: boolean;
}

export type Env = Record<string, string | undefined>;

const clean = (v: string | undefined): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

const list = (v: string | undefined): string[] =>
  (clean(v) ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/**
 * config/admin.json: { "adminEmails": ["you@example.com"] } (path overridable with ADMIN_CONFIG). A missing file is fine;
 * a malformed one is an error, because silently ignoring it would lock admins out (or worse, open dev mode).
 */
export function readAdminFile(env: Env): string[] {
  const path = resolve(clean(env.ADMIN_CONFIG) ?? 'config/admin.json');
  if (!existsSync(path)) return [];
  let data: unknown;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`${path} is not valid JSON: ${(e as Error).message}`); }
  const list = (data as { adminEmails?: unknown } | null)?.adminEmails;
  if (!Array.isArray(list) || !list.every((x) => typeof x === 'string')) throw new Error(`${path} must look like { "adminEmails": ["you@example.com"] }`);
  return list as string[];
}

/** ADMIN_EMAILS: comma and/or whitespace separated; case-insensitive; empty and invalid entries are ignored. */
export const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

export function parseAdminEmails(v: string | undefined): string[] {
  const all = (v ?? '').split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter((s) => EMAIL_RE.test(s));
  return [...new Set(all)];
}

function bool(name: string, v: string | undefined, fallback: boolean): boolean {
  const s = clean(v)?.toLowerCase();
  if (s === undefined) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  throw new Error(`${name} must be true or false (got "${v}")`);
}

function num(name: string, v: string | undefined, fallback: number, min: number, max: number, integer: boolean): number {
  const s = clean(v);
  if (s === undefined) return fallback;
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error(`${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max} (got "${v}")`);
  }
  return n;
}

function trustProxy(v: string | undefined): TrustProxy {
  const s = clean(v);
  if (s === undefined) return false;
  const l = s.toLowerCase();
  if (l === 'true') return true;
  if (l === 'false') return false;
  if (/^\d+$/.test(s)) return Number(s); // number of proxy hops
  return s; // express subnet list, e.g. "loopback, 10.0.0.0/8"
}

function origin(o: string): string {
  let u: URL;
  try {
    u = new URL(o);
  } catch {
    throw new Error(`ALLOWED_ORIGINS entry "${o}" is not a valid origin (expected e.g. https://example.com)`);
  }
  // data:, file:, sandboxed iframes... have the opaque origin "null"; allowing it would let any sandboxed page through the CSRF check.
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin === 'null') {
    throw new Error(`ALLOWED_ORIGINS entry "${o}" must be an http(s) origin (expected e.g. https://example.com)`);
  }
  return u.origin;
}

export function loadConfig(env: Env = process.env): Config {
  const production = clean(env.NODE_ENV) === 'production';
  const databaseUrl = clean(env.DATABASE_URL);
  if (databaseUrl !== undefined && !/^mysql:\/\//i.test(databaseUrl)) {
    throw new Error('DATABASE_URL must start with mysql:// (e.g. mysql://user:pass@host:3306/dbname)');
  }
  const fileEmails = readAdminFile(env);
  const adminEmails = [...new Set([...parseAdminEmails(env.ADMIN_EMAILS), ...parseAdminEmails(fileEmails.join(' '))])];
  const host = clean(env.HOST) ?? '127.0.0.1';
  // Development convenience: open admin only when nothing says this is a real deployment (see adminGate in admin.ts).
  // A trust-proxy setting or any ADMIN_EMAILS text (even a mistyped one) means this is a real deployment: never open admin then.
  const proxy = trustProxy(env.TRUST_PROXY);
  const adminDev =
    bool('ADMIN_DEV', env.ADMIN_DEV, true) && !production && clean(env.ADMIN_EMAILS) === undefined && fileEmails.length === 0 && proxy === false && LOOPBACK_HOSTS.includes(host);
  return {
    port: num('PORT', env.PORT, 3000, 0, 65535, true),
    host,
    databaseUrl,
    sqlitePath: clean(env.SQLITE_PATH) ?? './data/hydro.sqlite',
    googleClientId: clean(env.GOOGLE_CLIENT_ID),
    allowedEmailDomains: list(env.ALLOWED_EMAIL_DOMAINS).map((d) => d.toLowerCase().replace(/^@/, '')),
    sessionDays: num('SESSION_DAYS', env.SESSION_DAYS, 30, 0.01, 3650, false),
    cookieSecure: bool('COOKIE_SECURE', env.COOKIE_SECURE, production),
    trustProxy: proxy,
    allowedOrigins: list(env.ALLOWED_ORIGINS).map(origin),
    adminEmails,
    adminDev,
    staticDir: clean(env.STATIC_DIR) ?? 'dist',
    production,
  };
}
