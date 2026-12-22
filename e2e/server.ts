// Test-only server for the browser tests: the real app and a throwaway SQLite database, but with a fake
// Google verifier. It lives outside server/ so it can never be started by `npm start`.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { VerifyGoogle } from '../server/auth.js';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { openSqlite } from '../server/db.js';
import { migrate } from '../server/schema.js';

const port = Number(process.env.E2E_PORT ?? 5188);
const config = loadConfig({
  PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', GOOGLE_CLIENT_ID: 'e2e-client',
  SQLITE_PATH: join(mkdtempSync(join(tmpdir(), 'hydro-e2e-')), 'e2e.sqlite'), STATIC_DIR: 'dist',
  ADMIN_EMAILS: 'boss+desktop@example.com boss+phone@example.com',
});
const db = openSqlite(config.sqlitePath);
await migrate(db);
// A credential looks like "email|Name"; anything else is rejected, like a bad Google token.
const verifyGoogle: VerifyGoogle = async (credential: string) => {
  const [email, name] = credential.split('|');
  if (!email?.includes('@')) throw new Error('bad credential');
  return { sub: 'sub-' + email, email, email_verified: true, name: name ?? email };
};
createApp({ db, config, verifyGoogle }).listen(port, '127.0.0.1', () => console.log(`e2e server on ${port}`));
