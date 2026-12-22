/** Google ID-token verification wrapper, session tokens and cookies. */
import { createHash, randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import type { Config } from './config.js';
import type { Db } from './db.js';

export const COOKIE_NAME = 'hydro_session';
const DAY_MS = 86_400_000;

export interface GoogleIdentity {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  picture?: string;
}
export type VerifyGoogle = (credential: string) => Promise<GoogleIdentity>;

/** The one method of OAuth2Client we use (lets tests pass a fake). */
export interface IdTokenClient {
  verifyIdToken(opts: { idToken: string; audience: string }): Promise<{ getPayload(): Record<string, unknown> | undefined }>;
}

export function createGoogleVerifier(clientId: string, client: IdTokenClient = new OAuth2Client(clientId) as unknown as IdTokenClient): VerifyGoogle {
  return async (credential) => {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    const p = ticket.getPayload();
    if (!p) throw new Error('Google token had no payload');
    return {
      sub: String(p.sub ?? ''),
      email: String(p.email ?? ''),
      email_verified: p.email_verified === true,
      name: typeof p.name === 'string' ? p.name : '',
      picture: typeof p.picture === 'string' ? p.picture : undefined,
    };
  };
}

export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
/** 32 random bytes in base64url is exactly 43 characters; anything else cannot be one of ours. */
export const isTokenShaped = (s: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(s);

/** Minimal Cookie header parser (first occurrence of a name wins). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export function setSessionCookie(res: Response, token: string, config: Config): void {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: Math.round(config.sessionDays * DAY_MS),
  });
}

export function clearSessionCookie(res: Response, config: Config): void {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  picture: string | null;
}

/** Creates a session; only the SHA-256 of the returned token is stored. */
export async function createSession(db: Db, userId: number, config: Config, now: number): Promise<string> {
  const token = newToken();
  await db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [
    hashToken(token),
    userId,
    now,
    now + Math.round(config.sessionDays * DAY_MS),
  ]);
  return token;
}

/** Returns the user for a live session token, or null (expired rows are removed on the way). */
export async function lookupSession(db: Db, token: string, now: number): Promise<SessionUser | null> {
  if (!isTokenShaped(token)) return null;
  const hash = hashToken(token);
  const rows = await db.all<SessionUser & { expires_at: number }>(
    'SELECT u.id AS id, u.name AS name, u.email AS email, u.picture AS picture, s.expires_at AS expires_at ' +
      'FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
    [hash],
  );
  const row = rows[0];
  if (!row) return null;
  if (Number(row.expires_at) <= now) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [hash]);
    return null;
  }
  return { id: Number(row.id), name: row.name, email: row.email, picture: row.picture ?? null };
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  if (isTokenShaped(token)) await db.run('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
}
