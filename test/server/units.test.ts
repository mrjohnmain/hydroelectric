// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { clearSessionCookie, createGoogleVerifier, hashToken, isTokenShaped, newToken, readCookie, type IdTokenClient } from '../../server/auth.js';
import { loadConfig } from '../../server/config.js';
import { RateLimiter } from '../../server/ratelimit.js';
import { HttpError, validateSaves } from '../../server/validate.js';

describe('ADMIN_EMAILS parsing', () => {
  const parse = (v?: string) => loadConfig({ ADMIN_EMAILS: v }).adminEmails;
  it('splits on commas and whitespace, lower-cases, trims, de-duplicates', () => {
    expect(parse(' Ada@School.org,bob@x.io  carol@y.com\n\tADA@school.org ')).toEqual(['ada@school.org', 'bob@x.io', 'carol@y.com']);
  });
  it('ignores empty and invalid entries', () => {
    expect(parse(',, nope, @x.io, a@b, a@@b.c, "q"@x.io;y@z.io, ok@x.io')).toEqual(['ok@x.io']);
    expect(parse('')).toEqual([]);
    expect(parse(undefined)).toEqual([]);
    expect(parse('   ')).toEqual([]);
  });
});

describe('loadConfig', () => {
  it('has safe defaults', () => {
    expect(loadConfig({})).toEqual({
      port: 3000, host: '127.0.0.1', databaseUrl: undefined, sqlitePath: './data/hydro.sqlite', googleClientId: undefined,
      allowedEmailDomains: [], sessionDays: 30, cookieSecure: false, trustProxy: false, allowedOrigins: [], adminEmails: [], adminDev: true, staticDir: 'dist', production: false,
    });
  });
  it('defaults to the real process.env', () => {
    expect(loadConfig().port).toBe(Number(process.env.PORT ?? 3000));
  });
  it('treats blank values as unset', () => {
    expect(loadConfig({ PORT: '  ', HOST: '', SESSION_DAYS: '', GOOGLE_CLIENT_ID: ' ', DATABASE_URL: '' })).toMatchObject({ port: 3000, host: '127.0.0.1', sessionDays: 30, googleClientId: undefined, databaseUrl: undefined });
  });
  it('reads every variable', () => {
    const c = loadConfig({
      PORT: '8080', HOST: '0.0.0.0', DATABASE_URL: 'mysql://u:p@db:3306/hydro', SQLITE_PATH: '/x.db', GOOGLE_CLIENT_ID: 'cid',
      ALLOWED_EMAIL_DOMAINS: 'A.com, @b.org,,', SESSION_DAYS: '0.5', COOKIE_SECURE: 'yes', TRUST_PROXY: 'loopback, 10.0.0.0/8',
      ALLOWED_ORIGINS: 'https://a.example/path', STATIC_DIR: 'site', NODE_ENV: 'production', ADMIN_EMAILS: 'Boss@School.org',
    });
    expect(c).toEqual({
      port: 8080, host: '0.0.0.0', databaseUrl: 'mysql://u:p@db:3306/hydro', sqlitePath: '/x.db', googleClientId: 'cid',
      allowedEmailDomains: ['a.com', 'b.org'], sessionDays: 0.5, cookieSecure: true, trustProxy: 'loopback, 10.0.0.0/8',
      allowedOrigins: ['https://a.example'], adminEmails: ['boss@school.org'], adminDev: false, staticDir: 'site', production: true,
    });
  });
  it('makes cookies Secure by default only in production, and COOKIE_SECURE overrides both ways', () => {
    expect(loadConfig({ NODE_ENV: 'production' }).cookieSecure).toBe(true);
    expect(loadConfig({ NODE_ENV: 'development' }).cookieSecure).toBe(false);
    expect(loadConfig({ NODE_ENV: 'production', COOKIE_SECURE: '0' }).cookieSecure).toBe(false);
    for (const v of ['1', 'TRUE', 'On']) expect(loadConfig({ COOKIE_SECURE: v }).cookieSecure).toBe(true);
    for (const v of ['0', 'False', 'no', 'off']) expect(loadConfig({ NODE_ENV: 'production', COOKIE_SECURE: v }).cookieSecure).toBe(false);
  });
  it('parses TRUST_PROXY as boolean, hop count or subnet list', () => {
    expect(loadConfig({ TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: 'FALSE' }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: '2' }).trustProxy).toBe(2);
    expect(loadConfig({ TRUST_PROXY: 'uniquelocal' }).trustProxy).toBe('uniquelocal');
  });
  it('rejects bad values with a message naming the variable', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT must be an integer/);
    expect(() => loadConfig({ PORT: '70000' })).toThrow(/PORT/);
    expect(() => loadConfig({ PORT: '1.5' })).toThrow(/PORT/);
    expect(() => loadConfig({ SESSION_DAYS: '0' })).toThrow(/SESSION_DAYS must be a number/);
    expect(() => loadConfig({ SESSION_DAYS: 'x' })).toThrow(/SESSION_DAYS/);
    expect(() => loadConfig({ COOKIE_SECURE: 'maybe' })).toThrow(/COOKIE_SECURE must be true or false/);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x' })).toThrow(/mysql:\/\//);
    expect(() => loadConfig({ ALLOWED_ORIGINS: 'not a url' })).toThrow(/ALLOWED_ORIGINS/);
  });
});

describe('RateLimiter', () => {
  it('allows `limit` hits per window then reports whole-second Retry-After', () => {
    let t = 1000;
    const rl = new RateLimiter(2, 10_000, () => t);
    expect(rl.hit('a')).toEqual({ ok: true });
    expect(rl.hit('a')).toEqual({ ok: true });
    t += 2500;
    expect(rl.hit('a')).toEqual({ ok: false, retryAfter: 8 });
    expect(rl.hit('b')).toEqual({ ok: true });
    t += 7499;
    expect(rl.hit('a')).toEqual({ ok: false, retryAfter: 1 });
    t += 1;
    expect(rl.hit('a')).toEqual({ ok: true });
  });
  it('sweeps expired entries so memory stays bounded', () => {
    let t = 0;
    const rl = new RateLimiter(1, 1000, () => t);
    for (let i = 0; i < 5001; i++) rl.hit(`k${i}`);
    expect(rl.size).toBe(5001);
    t = 2000;
    rl.hit('fresh');
    expect(rl.size).toBe(1);
  });
});

describe('auth helpers', () => {
  it('generates distinct 43-char base64url tokens and hashes them with SHA-256', () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(isTokenShaped(a)).toBe(true);
    expect(isTokenShaped(a + 'x')).toBe(false);
  });
  it('readCookie', () => {
    expect(readCookie(undefined, 'a')).toBeUndefined();
    expect(readCookie('', 'a')).toBeUndefined();
    expect(readCookie('a=1; b=2', 'b')).toBe('2');
    expect(readCookie('a=1; a=2', 'a')).toBe('1');
    expect(readCookie('ab=1; b', 'b')).toBeUndefined();
    expect(readCookie(' a = x=y ', 'a')).toBe('x=y');
  });
  it('clearSessionCookie expires the same cookie it set', () => {
    const calls: unknown[][] = [];
    clearSessionCookie({ clearCookie: (...a: unknown[]) => calls.push(a) } as never, { cookieSecure: true } as never);
    expect(calls).toEqual([['hydro_session', { httpOnly: true, sameSite: 'lax', secure: true, path: '/' }]]);
  });
});

describe('createGoogleVerifier', () => {
  const fake = (payload: Record<string, unknown> | undefined) => {
    const seen: unknown[] = [];
    const client: IdTokenClient = {
      verifyIdToken: async (o) => { seen.push(o); return { getPayload: () => payload }; },
    };
    return { client, seen };
  };
  it('verifies against the client id audience and maps the payload', async () => {
    const { client, seen } = fake({ sub: '1', email: 'a@b.c', email_verified: true, name: 'N', picture: 'https://p', extra: 'ignored' });
    const id = await createGoogleVerifier('cid', client)('tok');
    expect(seen).toEqual([{ idToken: 'tok', audience: 'cid' }]);
    expect(id).toEqual({ sub: '1', email: 'a@b.c', email_verified: true, name: 'N', picture: 'https://p' });
  });
  it('is strict about types: only literal true counts as verified, odd fields become empty', async () => {
    const id = await createGoogleVerifier('cid', fake({ email_verified: 'true', name: 5, picture: 7 }).client)('t');
    expect(id).toEqual({ sub: '', email: '', email_verified: false, name: '', picture: undefined });
  });
  it('throws when there is no payload', async () => {
    await expect(createGoogleVerifier('cid', fake(undefined).client)('t')).rejects.toThrow(/no payload/);
  });
  it('propagates verification failures', async () => {
    const client: IdTokenClient = { verifyIdToken: async () => { throw new Error('Wrong recipient'); } };
    await expect(createGoogleVerifier('cid', client)('t')).rejects.toThrow('Wrong recipient');
  });
  it('the default google-auth-library client rejects garbage locally (no network needed)', async () => {
    await expect(createGoogleVerifier('cid')('not-a-jwt')).rejects.toThrow();
  });
});

describe('validateSaves', () => {
  it('returns [key, {value, updatedAt}] pairs and strips unknown fields', () => {
    expect(validateSaves({ saves: { 'hydro.a': { value: 'v', updatedAt: 5, junk: 1 } }, other: 1 }, 100)).toEqual([['hydro.a', { value: 'v', updatedAt: 5 }]]);
  });
  it('HttpError carries a status', () => {
    const e = new HttpError(418, 'teapot');
    expect(e).toBeInstanceOf(Error);
    expect([e.status, e.message]).toEqual([418, 'teapot']);
  });
  it('does not treat prototype keys specially', () => {
    expect(() => validateSaves(JSON.parse('{"saves":{"__proto__":{"value":"v","updatedAt":1}}}'), 10)).toThrow(/Invalid key/);
  });
});

describe('config/admin.json', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadConfig, readAdminFile } = await import('../../server/config.js');
  const file = (text: string) => { const p = join(mkdtempSync(join(tmpdir(), 'hydro-admin-')), 'admin.json'); writeFileSync(p, text); return p; };
  it('adds the listed addresses to ADMIN_EMAILS, de-duplicated and lower-cased, and turns dev mode off', () => {
    const c = loadConfig({ ADMIN_CONFIG: file('{"adminEmails":["Boss@Example.com","bad"]}'), ADMIN_EMAILS: 'boss@example.com other@example.com' });
    expect(c.adminEmails).toEqual(['boss@example.com', 'other@example.com']);
    expect(loadConfig({ ADMIN_CONFIG: file('{"adminEmails":["a@b.co"]}') })).toMatchObject({ adminEmails: ['a@b.co'], adminDev: false });
  });
  it('treats a missing or empty file as no admins (dev mode stays available)', () => {
    expect(readAdminFile({ ADMIN_CONFIG: '/nonexistent/admin.json' })).toEqual([]);
    expect(loadConfig({ ADMIN_CONFIG: file('{"adminEmails":[]}') }).adminDev).toBe(true);
  });
  it('refuses a malformed file rather than ignoring it', () => {
    expect(() => readAdminFile({ ADMIN_CONFIG: file('{nope') })).toThrow(/not valid JSON/);
    expect(() => readAdminFile({ ADMIN_CONFIG: file('{"adminEmails":"a@b.co"}') })).toThrow(/must look like/);
    expect(() => readAdminFile({ ADMIN_CONFIG: file('null') })).toThrow(/must look like/);
  });
});
