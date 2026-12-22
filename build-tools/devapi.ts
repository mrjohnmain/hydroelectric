// Runs the real API inside `vite` (npm run dev), so there is no second server to start. Development only:
// it never takes part in `vite build`, and the API's own rules decide what is allowed (sign-in is off unless
// GOOGLE_CLIENT_ID is set; /admin/ opens without sign-in when no ADMIN_EMAILS is set, see server/config.ts).
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { tsImport } from 'tsx/esm/api';

export function devApi(env: NodeJS.ProcessEnv = process.env, log: (m: string) => void = console.log): Plugin {
  return {
    name: 'hydro-dev-api',
    apply: 'serve',
    async configureServer(server) {
      // The server code is plain Node ESM (.js specifiers, node:sqlite), so load it with tsx rather than through Vite's resolver.
      const load = (p: string) => tsImport(resolve(process.cwd(), p), pathToFileURL(resolve(process.cwd(), 'vite.config.ts')).href);
      const [{ createApp }, { createGoogleVerifier }, { loadConfig }, { openMysql, openSqlite }, { migrate }, { startRetention }] = await Promise.all([
        load('server/app.ts'), load('server/auth.ts'), load('server/config.ts'), load('server/db.ts'), load('server/schema.ts'), load('server/levels.ts'),
      ]);
      // Whatever the shell says, the dev API is a local one: NODE_ENV and HOST are not taken from it.
      const config = loadConfig({ ...env, NODE_ENV: 'development', HOST: '127.0.0.1' });
      const db = config.databaseUrl ? openMysql(config.databaseUrl) : openSqlite(config.sqlitePath);
      await migrate(db);
      const stopRetention = startRetention(db);
      log(`[dev api] running inside vite (${db.dialect}); admin ${config.adminDev ? 'is open without sign-in at /admin/' : 'needs sign-in'}`);
      const app = createApp({ db, config, verifyGoogle: config.googleClientId ? createGoogleVerifier(config.googleClientId) : undefined });
      // Vite serves /admin/ but treats /admin as a missing file and falls back to the home page: send it to the folder.
      server.middlewares.use((req, res, next) => {
        const m = /^\/(admin|play|guide|science|about)(\?.*)?$/.exec(req.url ?? '');
        if (!m) return next();
        res.statusCode = 302; res.setHeader('Location', `/${m[1]}/${m[2] ?? ''}`); res.end();
      });
      server.middlewares.use((req, res, next) => ((req.url ?? '').startsWith('/api/') ? app(req, res) : next()));
      server.httpServer?.once('close', () => { stopRetention(); void db.close(); });
    },
  };
}
