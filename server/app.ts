/** The Express app. Everything it touches (db, Google verifier, clock, config) is injected. */
import { existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  clearSessionCookie,
  COOKIE_NAME,
  createSession,
  deleteSession,
  lookupSession,
  readCookie,
  setSessionCookie,
  type SessionUser,
  type VerifyGoogle,
} from './auth.js';
import type { CustomSpec } from '../src/custom';
import type { Config } from './config.js';
import type { Db, Queryable } from './db.js';
import {
  LEVEL_KEY_RE,
  LEVEL_SELECT,
  MAX_LIVE_LEVELS_PER_USER,
  ORDER_BY,
  SORTS,
  displayName,
  toSummary,
  validateReason,
  validateReview,
  validateSpec,
  validateStars,
  verifySpec,
  type LevelRow,
  type Sort,
  type Summary,
  checkSolution,
} from './levels.js';
import { RateLimiter } from './ratelimit.js';
import { HttpError, intParam, MAX_KEYS_PER_USER, validateSaves, type SaveEntry } from './validate.js';
import { adminGate, adminRouter, clearOpenReports, deleteUserData, isAdminEmail, isLocalRequest } from './admin.js';

export interface AppDeps {
  db: Db;
  /** Without it (or without config.googleClientId) sign-in is disabled. */
  verifyGoogle?: VerifyGoogle;
  config: Config;
  now?: () => number;
  /** Receives a short, secret-free description of unexpected errors. */
  log?: (msg: string) => void;
}

const MAX_CREDENTIAL_CHARS = 8192;

/** Truncates to at most n UTF-16 units without cutting a surrogate pair in half (MySQL rejects lone surrogates). */
const clip = (s: string, n: number): string => {
  if (s.length <= n) return s;
  const c = s.charCodeAt(n - 1);
  return s.slice(0, c >= 0xd800 && c <= 0xdbff ? n - 1 : n);
};

export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  'frame-src https://accounts.google.com/gsi/',
  "connect-src 'self' https://accounts.google.com/gsi/",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "img-src 'self' data: https://*.googleusercontent.com",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
].join('; ');

type SavesMap = Record<string, SaveEntry>;

async function readSaves(q: Queryable, userId: number): Promise<SavesMap> {
  const rows = await q.all<{ save_key: string; save_value: string | null; updated_at: number }>(
    'SELECT save_key, save_value, updated_at FROM saves WHERE user_id = ?',
    [userId],
  );
  const out: SavesMap = {};
  for (const r of rows) out[r.save_key] = { value: r.save_value ?? null, updatedAt: Number(r.updated_at) };
  return out;
}

async function fetchLevel(q: Queryable, id: number, userId: number): Promise<LevelRow | undefined> {
  return (await q.all<LevelRow>(`${LEVEL_SELECT} WHERE l.id = ?`, [userId, id]))[0];
}

/** Live levels are public; hidden ones only to their author. */
const visibleTo = (r: LevelRow | undefined, userId: number): r is LevelRow => r !== undefined && (r.status === 'live' || Number(r.author_id) === userId);

export function createApp(deps: AppDeps): express.Express {
  const { db, config, verifyGoogle } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.error(m));
  const authEnabled = Boolean(config.googleClientId && verifyGoogle);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Google Identity Services checks the embedding origin; strict-origin-when-cross-origin still sends the origin (not the path) over HTTPS.
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', CSP);
    next();
  });

  const authLimiter = new RateLimiter(20, 60_000, now);
  const savesLimiter = new RateLimiter(120, 60_000, now);
  const levelsLimiter = new RateLimiter(120, 60_000, now);
  const levelWriteLimiter = new RateLimiter(10, 3_600_000, now); // publishing/updating runs the simulator
  const activityLimiter = new RateLimiter(300, 60_000, now);
  const solutionLimiter = new RateLimiter(20, 60_000, now);   // each solution is replayed in the simulator
  const limit = (rl: RateLimiter, key: (res: Response, req: Request) => string): RequestHandler => (req, res, next) => {
    const r = rl.hit(key(res, req));
    if (r.ok) return next();
    res.setHeader('Retry-After', String(r.retryAfter));
    res.status(429).json({ error: 'Too many requests, slow down' });
  };

  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // CSRF: custom header (forces a CORS preflight for cross-site pages) plus an Origin check.
  api.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (req.get('x-requested-with') !== 'hydro') {
      return res.status(403).json({ error: 'Missing X-Requested-With: hydro header' });
    }
    const origin = req.get('origin');
    if (origin !== undefined && origin !== `${req.protocol}://${req.host}` && !config.allowedOrigins.includes(origin)) {
      return res.status(403).json({ error: 'Cross-origin request refused' });
    }
    next();
  });

  const jsonBody: RequestHandler[] = [
    (req, res, next) => {
      if (!req.is('application/json')) return res.status(415).json({ error: 'Content-Type must be application/json' });
      next();
    },
  ];
  const parseJson = (size: string): RequestHandler => express.json({ limit: size, type: 'application/json' });

  const requireUser: RequestHandler = async (req, res, next) => {
    try {
      const token = readCookie(req.headers.cookie, COOKIE_NAME);
      const user = token === undefined ? null : await lookupSession(db, token, now());
      if (!user) {
        if (token !== undefined) clearSessionCookie(res, config);
        return res.status(401).json({ error: 'Not signed in' });
      }
      res.locals.user = user;
      next();
    } catch (e) {
      next(e);
    }
  };
  const userOf = (res: Response): SessionUser => res.locals.user as SessionUser;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler => (req, res, next) => {
    fn(req, res).catch(next);
  };

  api.get('/config', (req, res) => {
    res.json({ ...(authEnabled ? { auth: true, googleClientId: config.googleClientId } : { auth: false }), ...(config.adminDev && isLocalRequest(req) ? { adminDev: true } : {}) });
  });

  api.get('/me', requireUser, (_req, res) => {
    res.json({ user: { ...userOf(res), isAdmin: isAdminEmail(config, userOf(res).email) } });
  });

  api.use('/auth', limit(authLimiter, (_res, req) => req.ip ?? 'unknown'));

  api.post(
    '/auth/google',
    ...jsonBody,
    parseJson('32kb'),
    wrap(async (req, res) => {
      if (!authEnabled) return res.status(503).json({ error: 'Sign-in is not configured on this server' });
      const credential = (req.body as { credential?: unknown } | undefined)?.credential;
      if (typeof credential !== 'string' || credential.length === 0 || credential.length > MAX_CREDENTIAL_CHARS) {
        return res.status(400).json({ error: '"credential" must be a non-empty string (the Google ID token)' });
      }
      let id;
      try {
        id = await verifyGoogle!(credential);
      } catch {
        return res.status(401).json({ error: 'Google sign-in could not be verified' });
      }
      if (!id.sub || !id.email || id.email_verified !== true) {
        return res.status(401).json({ error: 'Your Google account has no verified email address' });
      }
      const domain = id.email.slice(id.email.lastIndexOf('@') + 1).toLowerCase();
      if (config.allowedEmailDomains.length > 0 && !config.allowedEmailDomains.includes(domain)) {
        return res.status(403).json({ error: 'Accounts from this email domain may not sign in here' });
      }
      const t = now();
      const picture = id.picture && id.picture.length <= 2048 ? id.picture : null;
      const sub = clip(id.sub, 255);
      await db.run(db.sql.upsertUser, [sub, clip(id.email, 320), clip(id.name || id.email.slice(0, id.email.lastIndexOf('@')), 255), picture, t, t]);
      const rows = await db.all<{ id: number; name: string; email: string; picture: string | null }>(
        'SELECT id, name, email, picture FROM users WHERE sub = ?',
        [sub],
      );
      const row = rows[0]!;
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', [t]);
      const token = await createSession(db, Number(row.id), config, t);
      setSessionCookie(res, token, config);
      res.json({ user: { id: Number(row.id), name: row.name, email: row.email, picture: row.picture ?? null, isAdmin: isAdminEmail(config, row.email) } });
    }),
  );

  api.post(
    '/auth/logout',
    wrap(async (req, res) => {
      const token = readCookie(req.headers.cookie, COOKIE_NAME);
      if (token !== undefined) await deleteSession(db, token);
      clearSessionCookie(res, config);
      res.status(204).end();
    }),
  );

  api.delete(
    '/me',
    requireUser,
    wrap(async (_req, res) => {
      const { id } = userOf(res);
      await db.transaction((tx) => deleteUserData(tx, id));
      clearSessionCookie(res, config);
      res.status(204).end();
    }),
  );

  const savesLimit = limit(savesLimiter, (res) => String(userOf(res).id));

  api.get(
    '/saves',
    requireUser,
    savesLimit,
    wrap(async (_req, res) => {
      res.json({ saves: await readSaves(db, userOf(res).id) });
    }),
  );

  api.put(
    '/saves',
    requireUser,
    savesLimit,
    ...jsonBody,
    parseJson('2mb'),
    wrap(async (req, res) => {
      const entries = validateSaves(req.body, now());
      const userId = userOf(res).id;
      const saves = await db.transaction(async (tx) => {
        await tx.all(db.sql.lockUser, [userId]);
        const existing = new Set(
          (await tx.all<{ save_key: string }>('SELECT save_key FROM saves WHERE user_id = ?', [userId])).map((r) => r.save_key),
        );
        const added = entries.filter(([k]) => !existing.has(k)).length;
        if (existing.size + added > MAX_KEYS_PER_USER) {
          throw new HttpError(400, `Too many saved keys for one account (max ${MAX_KEYS_PER_USER})`);
        }
        for (const [k, e] of entries) await tx.run(db.sql.upsertSave, [userId, k, e.value, e.updatedAt]);
        return readSaves(tx, userId);
      });
      res.json({ saves });
    }),
  );

  // ---- admin (session, then admin, then rate limit; the router adds its own CSRF-checked mutations)
  const adminLimiter = new RateLimiter(120, 60_000, now);
  api.use(
    '/admin',
    adminGate(config, requireUser),
    limit(adminLimiter, (res) => String(userOf(res).id)),
    adminRouter({ db, config, now, jsonBody, parseJson }),
  );

  // ---- community levels
  const levelsLimit = limit(levelsLimiter, (res) => String(userOf(res).id));
  const levelWriteLimit = limit(levelWriteLimiter, (res) => String(userOf(res).id));
  const activityLimit = limit(activityLimiter, (res) => String(userOf(res).id));
  const notFound = (res: Response) => res.status(404).json({ error: 'Level not found' });
  const idOf = (req: Request): number | null => (/^[0-9]{1,12}$/.test(String(req.params.id)) ? Number(req.params.id) : null);
  const specOf = (req: Request) => validateSpec((req.body as { spec?: unknown } | undefined)?.spec);
  const summaryOf = async (q: Queryable, id: number, userId: number): Promise<Summary> => toSummary((await fetchLevel(q, id, userId))!, userId);

  api.get(
    '/levels',
    requireUser,
    levelsLimit,
    wrap(async (req, res) => {
      const sort = req.query.sort ?? 'popular';
      if (typeof sort !== 'string' || !(SORTS as readonly string[]).includes(sort)) {
        throw new HttpError(400, `"sort" must be one of ${SORTS.join(', ')}`);
      }
      const limitN = intParam(req.query.limit, 'limit', 30, 1, 50, true);
      const offset = intParam(req.query.offset, 'offset', 0, 0, 100_000_000, false);
      const userId = userOf(res).id;
      const rows = await db.all<LevelRow>(
        `SELECT * FROM (${LEVEL_SELECT} WHERE l.status = 'live') t ORDER BY ${ORDER_BY[sort as Sort]} LIMIT ? OFFSET ?`,
        [userId, limitN, offset],
      );
      res.json({ levels: rows.map((r) => toSummary(r, userId)) });
    }),
  );

  api.post(
    '/levels',
    requireUser,
    levelWriteLimit,
    ...jsonBody,
    parseJson('300kb'),
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const clean = specOf(req);
      const v = verifySpec(clean);
      if (!v.ok) return res.status(422).json({ error: 'issues', issues: v.issues });
      const t = now();
      const id = await db.transaction(async (tx) => {
        await tx.all(db.sql.lockUser, [userId]);
        const n = await tx.all<{ n: number }>("SELECT COUNT(*) AS n FROM levels WHERE author_id = ? AND status = 'live'", [userId]);
        if (Number(n[0]!.n) >= MAX_LIVE_LEVELS_PER_USER) return null;
        const r = await tx.run(
          "INSERT INTO levels (author_id, title, story, spec, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'live', ?, ?)",
          [userId, v.spec.title, v.spec.story, JSON.stringify(v.spec), t, t],
        );
        return r.insertId;
      });
      if (id === null) return res.status(409).json({ error: 'limit' });
      res.status(201).json({ level: await summaryOf(db, id, userId) });
    }),
  );

  api.get(
    '/levels/:id',
    requireUser,
    levelsLimit,
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const id = idOf(req);
      const row = id === null ? undefined : await fetchLevel(db, id, userId);
      if (id === null || !visibleTo(row, userId)) return notFound(res);
      type ReviewRow = { user_id: number; stars: number; review: string | null; updated_at: number; name: string };
      const cols = 'SELECT r.user_id AS user_id, r.stars AS stars, r.review AS review, r.updated_at AS updated_at, u.name AS name FROM ratings r JOIN users u ON u.id = r.user_id WHERE r.level_id = ?';
      const texted = await db.all<ReviewRow>(`${cols} AND r.review IS NOT NULL AND r.review <> '' ORDER BY r.updated_at DESC, r.user_id DESC LIMIT 50`, [id]);
      if (!texted.some((r) => Number(r.user_id) === userId)) texted.push(...(await db.all<ReviewRow>(`${cols} AND r.user_id = ?`, [id, userId])));
      texted.sort((a, b) => Number(b.updated_at) - Number(a.updated_at) || Number(b.user_id) - Number(a.user_id));
      res.json({
        level: toSummary(row, userId),
        spec: JSON.parse(row.spec),
        reviews: texted.map((r) => ({ stars: Number(r.stars), review: r.review ?? '', author: displayName(r.name), at: Number(r.updated_at), mine: Number(r.user_id) === userId })),
      });
    }),
  );

  api.put(
    '/levels/:id',
    requireUser,
    levelWriteLimit,
    ...jsonBody,
    parseJson('300kb'),
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const id = idOf(req);
      const row = id === null ? undefined : await fetchLevel(db, id, userId);
      if (id === null || !row || Number(row.author_id) !== userId) return notFound(res);
      const v = verifySpec(specOf(req));
      if (!v.ok) return res.status(422).json({ error: 'issues', issues: v.issues });
      await db.run('UPDATE levels SET title = ?, story = ?, spec = ?, updated_at = ? WHERE id = ? AND author_id = ?', [
        v.spec.title,
        v.spec.story,
        JSON.stringify(v.spec),
        now(),
        id,
        userId,
      ]);
      res.json({ level: await summaryOf(db, id, userId) });
    }),
  );

  api.delete(
    '/levels/:id',
    requireUser,
    levelsLimit,
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const id = idOf(req);
      const row = id === null ? undefined : await fetchLevel(db, id, userId);
      if (id === null || !row || Number(row.author_id) !== userId) return notFound(res);
      await db.transaction(async (tx) => {
        await tx.run('DELETE FROM ratings WHERE level_id = ?', [id]);
        await clearOpenReports(tx, id, 'delete', null, now());
        await tx.run('DELETE FROM levels WHERE id = ?', [id]);
      });
      res.status(204).end();
    }),
  );

  api.put(
    '/levels/:id/rating',
    requireUser,
    levelsLimit,
    ...jsonBody,
    parseJson('16kb'),
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const body = (req.body ?? {}) as { stars?: unknown; review?: unknown };
      const stars = validateStars(body.stars);
      const review = validateReview(body.review);
      const id = idOf(req);
      const row = id === null ? undefined : await fetchLevel(db, id, userId);
      if (id === null || !visibleTo(row, userId)) return notFound(res);
      if (Number(row.author_id) === userId) return res.status(403).json({ error: 'own-level' });
      const done = await db.all(
        "SELECT 1 AS x FROM activity WHERE user_id = ? AND event = 'complete' AND level_key = ? LIMIT 1",
        [userId, `U${id}`],
      );
      // Activity is only kept for three months, so someone who already rated it may still edit their review.
      if (!done.length && row.my_stars === null) return res.status(403).json({ error: 'play-first' });
      const t = now();
      await db.run(db.sql.upsertRating, [id, userId, stars, review, t, t]);
      res.json({ level: await summaryOf(db, id, userId) });
    }),
  );

  api.delete(
    '/levels/:id/rating',
    requireUser,
    levelsLimit,
    wrap(async (req, res) => {
      const id = idOf(req);
      if (id === null) return notFound(res);
      await db.run('DELETE FROM ratings WHERE level_id = ? AND user_id = ?', [id, userOf(res).id]);
      res.status(204).end();
    }),
  );

  api.post(
    '/levels/:id/report',
    requireUser,
    levelsLimit,
    ...jsonBody,
    parseJson('16kb'),
    wrap(async (req, res) => {
      const userId = userOf(res).id;
      const reason = validateReason((req.body as { reason?: unknown } | undefined)?.reason);
      const id = idOf(req);
      const row = id === null ? undefined : await fetchLevel(db, id, userId);
      if (id === null || !visibleTo(row, userId)) return notFound(res);
      if (Number(row.author_id) === userId) return res.status(403).json({ error: 'own-level' });
      const played = await db.all("SELECT 1 AS x FROM activity WHERE user_id = ? AND event = 'complete' LIMIT 1", [userId]);
      if (!played.length) return res.status(403).json({ error: 'play-history' });
      await db.transaction(async (tx) => {
        // Serialise this user's reports so two simultaneous requests cannot both pass the open-report check.
        await tx.all(db.sql.lockUser, [userId]);
        const open = await tx.all('SELECT 1 AS x FROM level_reports WHERE level_id = ? AND user_id = ? AND cleared_at IS NULL LIMIT 1', [id, userId]);
        if (!open.length) await tx.run(db.sql.insertReport, [id, userId, reason, now(), row.title]);
      });
      res.status(204).end();
    }),
  );

  api.post(
    '/activity',
    requireUser,
    activityLimit,
    ...jsonBody,
    parseJson('64kb'),
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { event?: unknown; level?: unknown; stars?: unknown; solution?: unknown };
      if (b.event !== 'start' && b.event !== 'complete') throw new HttpError(400, '"event" must be "start" or "complete"');
      if (typeof b.level !== 'string' || !LEVEL_KEY_RE.test(b.level)) {
        throw new HttpError(400, '"level" must be L<n>, U<id>, C<id>, sandbox or editor');
      }
      let stars: number | null = null;
      if (b.event === 'complete') {
        if (typeof b.stars !== 'number' || !Number.isInteger(b.stars) || b.stars < 1 || b.stars > 3) {
          throw new HttpError(400, '"stars" must be an integer from 1 to 3 for a completed level');
        }
        stars = b.stars;
        // Finishing a community level only counts (and so only unlocks rating it) if the board really passes it.
        if (b.level.startsWith('U')) {
          const rl = solutionLimiter.hit(String(userOf(res).id));
          if (!rl.ok) { res.setHeader('Retry-After', String(rl.retryAfter)); return res.status(429).json({ error: 'Too many requests, slow down' }); }
          const row = await fetchLevel(db, Number(b.level.slice(1)), userOf(res).id);
          if (!visibleTo(row, userOf(res).id)) return notFound(res);
          let refused: string | null;
          try { refused = checkSolution(JSON.parse(row.spec) as CustomSpec, b.solution); } catch (e) { if (e instanceof HttpError) throw e; refused = 'That level could not be checked'; }
          if (refused !== null) return res.status(422).json({ error: 'solution', message: refused });
        }
      }
      await db.run('INSERT INTO activity (user_id, event, level_key, stars, created_at) VALUES (?, ?, ?, ?, ?)', [
        userOf(res).id,
        b.event,
        b.level,
        stars,
        now(),
      ]);
      res.status(204).end();
    }),
  );

  api.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use('/api', api);

  // ---- static site ----
  const root = resolve(config.staticDir);
  if (existsSync(root)) {
    const noCache = 'no-cache';
    app.use(
      express.static(root, {
        index: 'index.html',
        redirect: true,
        setHeaders(res, filePath) {
          const top = relative(root, filePath).split(sep)[0];
          res.setHeader(
            'Cache-Control',
            top === 'assets' ? 'public, max-age=31536000, immutable' : /\.html$|^sw\.js$|^manifest\.webmanifest$/.test(relative(root, filePath)) ? noCache : 'public, max-age=3600',
          );
        },
      }),
    );
  }
  const notFoundPage = join(root, '404.html');
  const hasNotFoundPage = existsSync(notFoundPage);
  app.use((_req, res, next) => {
    res.status(404);
    if (!hasNotFoundPage) return res.type('text/plain').send('Not found');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(notFoundPage, { dotfiles: 'allow' }, (err) => err && next(err));
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err); // too late for a JSON answer; let Express close the connection
    const e = err as { status?: number; type?: string; name?: string; code?: string };
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (e.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      return res.status(e.status).json({ error: e.type === 'entity.parse.failed' ? 'Request body is not valid JSON' : 'Bad request' });
    }
    log(`Unhandled error: ${e.name ?? 'Error'} ${e.code ?? ''}`.trim());
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
