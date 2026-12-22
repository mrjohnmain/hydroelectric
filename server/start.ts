/** Wires config, database, Google verifier and app together; main.ts is just a caller of this. */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';
import { createGoogleVerifier } from './auth.js';
import { loadConfig, type Env } from './config.js';
import { openMysql, openSqlite } from './db.js';
import { startRetention } from './levels.js';
import { migrate } from './schema.js';

export interface Running {
  port: number;
  close(): Promise<void>;
}

/** How long close() lets in-flight requests finish before dropping their connections. */
export const SHUTDOWN_GRACE_MS = 5000;

export async function startServer(env: Env, log: (msg: string) => void = console.log, graceMs: number = SHUTDOWN_GRACE_MS): Promise<Running> {
  const config = loadConfig(env);
  const db = config.databaseUrl ? openMysql(config.databaseUrl) : openSqlite(config.sqlitePath);
  let stopRetention: (() => void) | undefined;
  try {
    await migrate(db);
    stopRetention = startRetention(db, (m) => log(m));
    const verifyGoogle = config.googleClientId ? createGoogleVerifier(config.googleClientId) : undefined;
    const app = createApp({ db, config, verifyGoogle });
    const server = await new Promise<Server>((resolve, reject) => {
      // Express 5 hands listen errors (EADDRINUSE...) to this callback.
      const s = app.listen(config.port, config.host, (err?: Error) => (err ? reject(err) : resolve(s)));
    });
    const port = (server.address() as AddressInfo).port;
    log(`Hydro-Electric listening on http://${config.host}:${port} (${db.dialect}, sign-in ${config.googleClientId ? 'on' : 'off'})`);
    let closing: Promise<void> | undefined;
    return {
      port,
      // Idempotent. Stop accepting, drop idle keep-alive sockets now, give busy ones a grace period, then force; only then close the database.
      close: () =>
        (closing ??= (async () => {
          await new Promise<void>((resolve) => {
            const force = setTimeout(() => server.closeAllConnections(), graceMs);
            server.close(() => {
              clearTimeout(force);
              resolve();
            });
            server.closeIdleConnections();
          });
          stopRetention?.();
          await db.close();
        })()),
    };
  } catch (e) {
    stopRetention?.();
    await db.close();
    throw e;
  }
}
