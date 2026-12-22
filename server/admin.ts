/**
 * Admin API (`/api/admin/*`): moderation of community levels and management of users and activity.
 * Mounted by app.ts behind the session check, `requireAdmin` and a per-user rate limit; the global CSRF/Origin
 * rules already ran for mutating requests. Admins are decided on every request from ADMIN_EMAILS (no database flag).
 */
import express, { type Request, type RequestHandler, type Response } from 'express';
import type { SessionUser } from './auth.js';
import type { Config } from './config.js';
import type { Db, Queryable } from './db.js';
import { LEVEL_KEY_RE } from './levels.js';
import { HttpError, intParam } from './validate.js';

export const isAdminEmail = (config: Pick<Config, 'adminEmails'>, email: string): boolean => config.adminEmails.includes(email.trim().toLowerCase());

export const requireAdmin = (config: Config): RequestHandler => (_req, res, next) => {
  if (!isAdminEmail(config, (res.locals.user as SessionUser).email)) return res.status(403).json({ error: 'Admin only' });
  next();
};

const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Host header names this machine ("localhost:3000", "[::1]:3000"); anything else is a DNS-rebinding page or a proxy. */
const isLocalHostHeader = (host: string | undefined): boolean => host !== undefined && LOCAL_HOSTNAMES.has(host.toLowerCase().replace(/:\d+$/, ''));
/** A request that really came from this machine's own browser/tools: loopback socket, loopback Host, no proxy headers. */
export const isLocalRequest = (req: Request): boolean =>
  LOCAL_ADDRESSES.has(req.socket.remoteAddress ?? '') &&
  isLocalHostHeader(req.headers.host) &&
  !req.headers['x-forwarded-for'] &&
  !req.headers['x-real-ip'] &&
  !req.headers.forwarded;

/**
 * Development: with config.adminDev, local requests act as a built-in admin (id 0) with no sign-in. Everything
 * else, and every request when adminDev is off, goes through the session and ADMIN_EMAILS checks.
 */
export const adminGate = (config: Config, requireUser: RequestHandler): RequestHandler => {
  const real = requireAdmin(config);
  return (req, res, next) => {
    if (config.adminDev && isLocalRequest(req)) {
      res.locals.user = { id: 0, name: 'Dev admin', email: 'dev@localhost', picture: null } satisfies SessionUser;
      return next();
    }
    requireUser(req, res, (err?: unknown) => (err ? next(err) : real(req, res, next)));
  };
};

/** Everything an account owns, exactly as `DELETE /api/me` removes it. admin_log is deliberately left alone. */
export async function deleteUserData(tx: Queryable, id: number): Promise<void> {
  await tx.run('DELETE FROM ratings WHERE level_id IN (SELECT id FROM levels WHERE author_id = ?)', [id]);
  await tx.run('DELETE FROM level_reports WHERE level_id IN (SELECT id FROM levels WHERE author_id = ?)', [id]);
  await tx.run('DELETE FROM levels WHERE author_id = ?', [id]);
  await tx.run('DELETE FROM ratings WHERE user_id = ?', [id]);
  await tx.run('DELETE FROM level_reports WHERE user_id = ?', [id]);
  await tx.run('DELETE FROM activity WHERE user_id = ?', [id]);
  await tx.run('DELETE FROM saves WHERE user_id = ?', [id]);
  await tx.run('DELETE FROM sessions WHERE user_id = ?', [id]);
  await tx.run('DELETE FROM users WHERE id = ?', [id]);
}

/**
 * Marks every open report of a level cleared (they are history, never deleted). `by` is the admin id, or null when
 * the author removed their own level. Returns how many reports were cleared. Call inside the transaction that changes the level.
 */
export async function clearOpenReports(tx: Queryable, levelId: number, action: 'hide' | 'delete' | 'ignore', by: number | null, at: number): Promise<number> {
  return (
    await tx.run('UPDATE level_reports SET cleared_at = ?, cleared_action = ?, cleared_by = ? WHERE level_id = ? AND cleared_at IS NULL', [at, action, by, levelId])
  ).changes;
}

const DAY = 86_400_000;
export const CSV_MAX_ROWS = 50_000;

const LEVEL_FILTERS = ['all', 'live', 'hidden', 'reported'] as const;
const LEVEL_WHERE: Record<(typeof LEVEL_FILTERS)[number], string> = {
  all: '1 = 1',
  live: "l.status = 'live'",
  hidden: "l.status = 'hidden'",
  reported: 'EXISTS (SELECT 1 FROM level_reports rp WHERE rp.level_id = l.id AND rp.cleared_at IS NULL)',
};

const ADMIN_LEVEL_SELECT =
  'SELECT l.id AS id, l.title AS title, l.story AS story, l.status AS status, l.created_at AS created_at, l.author_id AS author_id, ' +
  'u.name AS author_name, u.email AS author_email, ' +
  "(SELECT COUNT(DISTINCT a.user_id) FROM activity a WHERE a.level_key = CONCAT('U', l.id) AND a.event = 'start') AS plays, " +
  "(SELECT COUNT(DISTINCT a.user_id) FROM activity a WHERE a.level_key = CONCAT('U', l.id) AND a.event = 'complete') AS completions, " +
  '(SELECT AVG(r.stars) FROM ratings r WHERE r.level_id = l.id) AS rating_avg, ' +
  '(SELECT COUNT(*) FROM ratings r WHERE r.level_id = l.id) AS rating_count, ' +
  '(SELECT COUNT(*) FROM level_reports rp WHERE rp.level_id = l.id AND rp.cleared_at IS NULL) AS report_count ' +
  'FROM levels l JOIN users u ON u.id = l.author_id';

interface AdminLevelRow {
  id: number;
  title: string;
  story: string;
  status: string;
  created_at: number;
  author_id: number;
  author_name: string;
  author_email: string;
  plays: number;
  completions: number;
  rating_avg: number | string | null;
  rating_count: number;
  report_count: number;
}

const adminLevel = (r: AdminLevelRow) => ({
  id: Number(r.id),
  title: r.title,
  story: r.story,
  status: r.status,
  createdAt: Number(r.created_at),
  author: { id: Number(r.author_id), name: r.author_name, email: r.author_email },
  plays: Number(r.plays),
  completions: Number(r.completions),
  ratingAvg: r.rating_avg === null ? null : Math.round(Number(r.rating_avg) * 10) / 10,
  ratingCount: Number(r.rating_count),
  reportCount: Number(r.report_count),
});

const REPORT_SELECT =
  'SELECT rp.id AS id, rp.level_id AS level_id, rp.level_title AS snapshot_title, l.title AS live_title, l.status AS level_status, ' +
  'rp.user_id AS user_id, u.name AS name, u.email AS email, rp.reason AS reason, rp.created_at AS created_at, ' +
  'rp.cleared_at AS cleared_at, rp.cleared_action AS cleared_action, rp.cleared_by AS cleared_by, cb.name AS cleared_by_name ' +
  'FROM level_reports rp LEFT JOIN levels l ON l.id = rp.level_id LEFT JOIN users u ON u.id = rp.user_id LEFT JOIN users cb ON cb.id = rp.cleared_by';

interface ReportRow {
  id: number;
  level_id: number;
  snapshot_title: string;
  live_title: string | null;
  level_status: string | null;
  user_id: number;
  name: string | null;
  email: string | null;
  reason: string;
  created_at: number;
  cleared_at: number | null;
  cleared_action: string | null;
  cleared_by: number | null;
  cleared_by_name: string | null;
}

const clearedFields = (x: ReportRow) => ({
  clearedAt: x.cleared_at === null ? null : Number(x.cleared_at),
  clearedAction: x.cleared_action,
  clearedByName: x.cleared_by_name,
});

const count = async (q: Queryable, sql: string, params: Array<string | number> = []): Promise<number> =>
  Number((await q.all<{ n: number }>(sql, params))[0]!.n);

/** Escapes LIKE wildcards with `!` (used with ESCAPE '!', which behaves the same in SQLite and MySQL). */
export const likeEscape = (s: string): string => s.replace(/[!%_]/g, (c) => `!${c}`);

/** CSV cell: neutralises spreadsheet formulas (= + - @, tab, CR) with a leading single quote, quotes when needed. */
export function csvCell(v: string | number | null): string {
  if (v === null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const dayString = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface AdminDeps {
  db: Db;
  config: Config;
  now: () => number;
  jsonBody: RequestHandler[];
  parseJson: (size: string) => RequestHandler;
}

export function adminRouter({ db, config, now, jsonBody, parseJson }: AdminDeps): express.Router {
  const r = express.Router();
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler => (req, res, next) => {
    fn(req, res).catch(next);
  };
  const adminOf = (res: Response): SessionUser => res.locals.user as SessionUser;
  const idParam = (v: unknown, name: string): number => {
    if (typeof v !== 'string' || !/^[0-9]{1,12}$/.test(v)) throw new HttpError(400, `"${name}" must be an integer id`);
    return Number(v);
  };
  const audit = (q: Queryable, admin: SessionUser, action: string, target: string, detail: string) =>
    q.run('INSERT INTO admin_log (admin_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)', [
      admin.id,
      action,
      target,
      detail.slice(0, 500),
      now(),
    ]);
  const paging = (req: Request, def: number, max: number) => ({
    limit: intParam(req.query.limit, 'limit', def, 1, max, false),
    offset: intParam(req.query.offset, 'offset', 0, 0, 100_000_000, false),
  });
  const fetchLevel = async (q: Queryable, id: number): Promise<AdminLevelRow | undefined> =>
    (await q.all<AdminLevelRow>(`${ADMIN_LEVEL_SELECT} WHERE l.id = ?`, [id]))[0];
  /** Admin delete: the level and its ratings go, its reports stay as cleared history. Returns the reports cleared. */
  const removeLevel = async (tx: Queryable, id: number, adminId: number): Promise<number> => {
    await tx.run('DELETE FROM ratings WHERE level_id = ?', [id]);
    const n = await clearOpenReports(tx, id, 'delete', adminId, now());
    await tx.run('DELETE FROM levels WHERE id = ?', [id]);
    return n;
  };
  const levelNotFound = (res: Response) => res.status(404).json({ error: 'Level not found' });

  r.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  r.get(
    '/stats',
    wrap(async (_req, res) => {
      const t = now();
      const dayStart = t - (t % DAY);
      const windowStart = dayStart - 29 * DAY;
      const [users, levelsLive, levelsHidden, ratings, reportsOpen] = await Promise.all([
        count(db, 'SELECT COUNT(*) AS n FROM users'),
        count(db, "SELECT COUNT(*) AS n FROM levels WHERE status = 'live'"),
        count(db, "SELECT COUNT(*) AS n FROM levels WHERE status = 'hidden'"),
        count(db, 'SELECT COUNT(*) AS n FROM ratings'),
        count(db, "SELECT COUNT(DISTINCT r.level_id) AS n FROM level_reports r JOIN levels l ON l.id = r.level_id WHERE r.cleared_at IS NULL"),
      ]);
      const last = (
        await db.all<{ starts: number | null; completes: number | null; users: number }>(
          "SELECT SUM(CASE WHEN event = 'start' THEN 1 ELSE 0 END) AS starts, SUM(CASE WHEN event = 'complete' THEN 1 ELSE 0 END) AS completes, COUNT(DISTINCT user_id) AS users FROM activity WHERE created_at >= ?",
          [t - DAY],
        )
      )[0]!;
      const days = await db.all<{ day: number; starts: number; completes: number; users: number }>(
        "SELECT created_at - (created_at % 86400000) AS day, SUM(CASE WHEN event = 'start' THEN 1 ELSE 0 END) AS starts, SUM(CASE WHEN event = 'complete' THEN 1 ELSE 0 END) AS completes, COUNT(DISTINCT user_id) AS users FROM activity WHERE created_at >= ? GROUP BY day",
        [windowStart],
      );
      const byDay = new Map(days.map((d) => [Number(d.day), d]));
      const daily = Array.from({ length: 30 }, (_, i) => {
        const ms = windowStart + i * DAY;
        const d = byDay.get(ms);
        return { day: dayString(ms), starts: Number(d?.starts ?? 0), completes: Number(d?.completes ?? 0), users: Number(d?.users ?? 0) };
      });
      const top = await db.all<{ level_key: string; starts: number; completes: number; players: number }>(
        "SELECT level_key, SUM(CASE WHEN event = 'start' THEN 1 ELSE 0 END) AS starts, SUM(CASE WHEN event = 'complete' THEN 1 ELSE 0 END) AS completes, COUNT(DISTINCT CASE WHEN event = 'start' THEN user_id END) AS players FROM activity GROUP BY level_key ORDER BY players DESC, starts DESC, level_key ASC LIMIT 20",
      );
      res.json({
        users,
        levelsLive,
        levelsHidden,
        ratings,
        reportsOpen,
        last24h: { starts: Number(last.starts ?? 0), completes: Number(last.completes ?? 0), activeUsers: Number(last.users) },
        daily,
        topLevels: top.map((x) => ({ level: x.level_key, starts: Number(x.starts), completes: Number(x.completes), players: Number(x.players) })),
      });
    }),
  );

  r.get(
    '/levels',
    wrap(async (req, res) => {
      const status = req.query.status ?? 'all';
      if (typeof status !== 'string' || !(LEVEL_FILTERS as readonly string[]).includes(status)) {
        throw new HttpError(400, `"status" must be one of ${LEVEL_FILTERS.join(', ')}`);
      }
      const { limit, offset } = paging(req, 50, 100);
      const where = LEVEL_WHERE[status as (typeof LEVEL_FILTERS)[number]];
      const order = status === 'reported' ? 'report_count DESC, l.created_at DESC, l.id DESC' : 'l.created_at DESC, l.id DESC';
      const rows = await db.all<AdminLevelRow>(`${ADMIN_LEVEL_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, [limit, offset]);
      res.json({ levels: rows.map(adminLevel), total: await count(db, `SELECT COUNT(*) AS n FROM levels l WHERE ${where}`) });
    }),
  );

  r.get(
    '/levels/:id',
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const row = await fetchLevel(db, id);
      if (!row) return levelNotFound(res);
      const spec = (await db.all<{ spec: string }>('SELECT spec FROM levels WHERE id = ?', [id]))[0]!.spec;
      const ratings = await db.all<{ user_id: number; name: string; email: string; stars: number; review: string | null; updated_at: number }>(
        'SELECT r.user_id AS user_id, u.name AS name, u.email AS email, r.stars AS stars, r.review AS review, r.updated_at AS updated_at FROM ratings r JOIN users u ON u.id = r.user_id WHERE r.level_id = ? ORDER BY r.updated_at DESC, r.user_id DESC',
        [id],
      );
      const reports = await db.all<ReportRow>(
        `${REPORT_SELECT} WHERE rp.level_id = ? ORDER BY CASE WHEN rp.cleared_at IS NULL THEN 0 ELSE 1 END, rp.cleared_at DESC, rp.created_at DESC, rp.id DESC`,
        [id],
      );
      res.json({
        level: adminLevel(row),
        spec: JSON.parse(spec),
        ratings: ratings.map((x) => ({ userId: Number(x.user_id), name: x.name, email: x.email, stars: Number(x.stars), review: x.review ?? '', at: Number(x.updated_at) })),
        reports: reports.map((x) => ({
          id: Number(x.id),
          userId: Number(x.user_id),
          name: x.name,
          email: x.email,
          reason: x.reason,
          at: Number(x.created_at),
          ...clearedFields(x),
          clearedBy: x.cleared_by === null ? null : Number(x.cleared_by),
        })),
      });
    }),
  );

  r.post(
    '/levels/:id/status',
    ...jsonBody,
    parseJson('4kb'),
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const b = req.body as { status?: unknown } | undefined;
      if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new HttpError(400, 'Body must be a JSON object');
      if (b.status !== 'live' && b.status !== 'hidden') throw new HttpError(400, '"status" must be "live" or "hidden"');
      if (!(await fetchLevel(db, id))) return levelNotFound(res);
      await db.transaction(async (tx) => {
        await tx.run('UPDATE levels SET status = ? WHERE id = ?', [b.status as string, id]);
        const cleared = b.status === 'hidden' ? await clearOpenReports(tx, id, 'hide', adminOf(res).id, now()) : 0;
        await audit(tx, adminOf(res), 'level.status', `level:${id}`, `${b.status === 'hidden' ? 'hidden' : 'live'}${cleared ? '; reports cleared' : ''}`);
      });
      res.json({ level: adminLevel((await fetchLevel(db, id))!) });
    }),
  );

  r.delete(
    '/levels/:id',
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const row = await fetchLevel(db, id);
      if (!row) return levelNotFound(res);
      await db.transaction(async (tx) => {
        await removeLevel(tx, id, adminOf(res).id);
        await audit(tx, adminOf(res), 'level.delete', `level:${id}`, `"${row.title}" by ${row.author_email}`);
      });
      res.status(204).end();
    }),
  );

  r.post(
    '/levels/:id/reports/resolve',
    ...jsonBody,
    parseJson('4kb'),
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const b = req.body as { action?: unknown } | undefined;
      if (typeof b !== 'object' || b === null || Array.isArray(b)) throw new HttpError(400, 'Body must be a JSON object');
      const action = b.action;
      if (action !== 'hide' && action !== 'delete' && action !== 'ignore') throw new HttpError(400, '"action" must be "hide", "delete" or "ignore"');
      const row = await fetchLevel(db, id);
      if (!row) return levelNotFound(res);
      const admin = adminOf(res);
      const ok = await db.transaction(async (tx) => {
        if (!(await count(tx, 'SELECT COUNT(*) AS n FROM level_reports WHERE level_id = ? AND cleared_at IS NULL', [id]))) return false;
        let n: number;
        if (action === 'delete') n = await removeLevel(tx, id, admin.id);
        else {
          if (action === 'hide') await tx.run("UPDATE levels SET status = 'hidden' WHERE id = ?", [id]);
          n = await clearOpenReports(tx, id, action, admin.id, now());
        }
        await audit(tx, admin, 'level.reports', `level:${id}`, `${action}; ${n} report${n === 1 ? '' : 's'} cleared${action === 'delete' ? `; "${row.title}" by ${row.author_email}` : ''}`);
        return true;
      });
      if (!ok) return res.status(409).json({ error: 'no-open-reports' });
      if (action === 'delete') return res.status(204).end();
      res.json({ level: adminLevel((await fetchLevel(db, id))!) });
    }),
  );

  r.get(
    '/reports',
    wrap(async (req, res) => {
      const state = req.query.state ?? 'open';
      if (state !== 'open' && state !== 'cleared' && state !== 'all') throw new HttpError(400, '"state" must be one of open, cleared, all');
      const { limit, offset } = paging(req, 50, 100);
      const where = state === 'open' ? 'WHERE rp.cleared_at IS NULL' : state === 'cleared' ? 'WHERE rp.cleared_at IS NOT NULL' : '';
      const rows = await db.all<ReportRow>(`${REPORT_SELECT} ${where} ORDER BY rp.created_at DESC, rp.id DESC LIMIT ? OFFSET ?`, [limit, offset]);
      res.json({
        reports: rows.map((x) => ({
          id: Number(x.id),
          levelId: Number(x.level_id),
          levelTitle: x.live_title ?? x.snapshot_title,
          levelStatus: x.level_status === 'live' || x.level_status === 'hidden' ? x.level_status : 'deleted',
          userId: Number(x.user_id),
          name: x.name,
          email: x.email,
          reason: x.reason,
          at: Number(x.created_at),
          ...clearedFields(x),
        })),
        total: await count(db, `SELECT COUNT(*) AS n FROM level_reports rp ${where}`),
      });
    }),
  );

  r.delete(
    '/levels/:id/ratings/:userId',
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const userId = idParam(req.params.userId, 'userId');
      const removed = await db.transaction(async (tx) => {
        const n = (await tx.run('DELETE FROM ratings WHERE level_id = ? AND user_id = ?', [id, userId])).changes;
        if (n > 0) await audit(tx, adminOf(res), 'rating.delete', `level:${id}`, `rating by user:${userId}`);
        return n > 0;
      });
      if (!removed) return res.status(404).json({ error: 'Rating not found' });
      res.status(204).end();
    }),
  );

  r.get(
    '/users',
    wrap(async (req, res) => {
      const q = req.query.q ?? '';
      if (typeof q !== 'string' || q.length > 100) throw new HttpError(400, '"q" must be a string of at most 100 characters');
      const { limit, offset } = paging(req, 50, 100);
      const term = q.trim().toLowerCase();
      const where = term ? "WHERE (LOWER(u.name) LIKE ? ESCAPE '!' OR LOWER(u.email) LIKE ? ESCAPE '!')" : '';
      const like = term ? [`%${likeEscape(term)}%`, `%${likeEscape(term)}%`] : [];
      const rows = await db.all<{ id: number; name: string; email: string; created_at: number; last_login: number; levels_published: number; starts: number; completes: number }>(
        'SELECT u.id AS id, u.name AS name, u.email AS email, u.created_at AS created_at, u.last_login AS last_login, ' +
          '(SELECT COUNT(*) FROM levels l WHERE l.author_id = u.id) AS levels_published, ' +
          "(SELECT COUNT(*) FROM activity a WHERE a.user_id = u.id AND a.event = 'start') AS starts, " +
          "(SELECT COUNT(*) FROM activity a WHERE a.user_id = u.id AND a.event = 'complete') AS completes " +
          `FROM users u ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
        [...like, limit, offset],
      );
      res.json({
        users: rows.map((u) => ({
          id: Number(u.id),
          name: u.name,
          email: u.email,
          createdAt: Number(u.created_at),
          lastLogin: Number(u.last_login),
          isAdmin: isAdminEmail(config, u.email),
          levelsPublished: Number(u.levels_published),
          starts: Number(u.starts),
          completes: Number(u.completes),
        })),
        total: await count(db, `SELECT COUNT(*) AS n FROM users u ${where}`, like),
      });
    }),
  );

  r.delete(
    '/users/:id',
    wrap(async (req, res) => {
      const id = idParam(req.params.id, 'id');
      const admin = adminOf(res);
      if (id === admin.id) return res.status(400).json({ error: 'self' });
      const u = (await db.all<{ email: string; name: string }>('SELECT email, name FROM users WHERE id = ?', [id]))[0];
      if (!u) return res.status(404).json({ error: 'User not found' });
      if (isAdminEmail(config, u.email)) return res.status(403).json({ error: 'Cannot delete another admin' });
      await db.transaction(async (tx) => {
        await deleteUserData(tx, id);
        await audit(tx, admin, 'user.delete', `user:${id}`, `deleted ${u.email}`);
      });
      res.status(204).end();
    }),
  );

  r.get(
    '/activity',
    wrap(async (req, res) => {
      const q = req.query;
      const format = q.format ?? 'json';
      if (format !== 'json' && format !== 'csv') throw new HttpError(400, '"format" must be json or csv');
      const csv = format === 'csv';
      const paged = paging(req, 100, 500);
      const limit = csv ? CSV_MAX_ROWS : paged.limit;
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (q.user !== undefined) {
        where.push('a.user_id = ?');
        params.push(idParam(q.user, 'user'));
      }
      if (q.level !== undefined) {
        if (typeof q.level !== 'string' || !LEVEL_KEY_RE.test(q.level)) throw new HttpError(400, '"level" must be L<n>, U<id>, C<id>, sandbox or editor');
        where.push('a.level_key = ?');
        params.push(q.level);
      }
      if (q.event !== undefined) {
        if (q.event !== 'start' && q.event !== 'complete') throw new HttpError(400, '"event" must be "start" or "complete"');
        where.push('a.event = ?');
        params.push(q.event);
      }
      if (q.from !== undefined) {
        where.push('a.created_at >= ?');
        params.push(intParam(q.from, 'from', 0, 0, Number.MAX_SAFE_INTEGER, false));
      }
      if (q.to !== undefined) {
        where.push('a.created_at <= ?');
        params.push(intParam(q.to, 'to', 0, 0, Number.MAX_SAFE_INTEGER, false));
      }
      const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const rows = await db.all<{ id: number; user_id: number; name: string | null; email: string | null; event: string; level_key: string; stars: number | null; created_at: number }>(
        'SELECT a.id AS id, a.user_id AS user_id, u.name AS name, u.email AS email, a.event AS event, a.level_key AS level_key, a.stars AS stars, a.created_at AS created_at ' +
          `FROM activity a LEFT JOIN users u ON u.id = a.user_id ${clause} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, paged.offset],
      );
      const out = rows.map((x) => ({
        id: Number(x.id),
        userId: Number(x.user_id),
        name: x.name,
        email: x.email,
        event: x.event,
        level: x.level_key,
        stars: x.stars === null ? null : Number(x.stars),
        at: Number(x.created_at),
      }));
      if (csv) {
        const head = 'id,userId,name,email,event,level,stars,at';
        const lines = out.map((o) => [o.id, o.userId, o.name, o.email, o.event, o.level, o.stars, o.at].map(csvCell).join(','));
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="hydro-activity.csv"');
        return res.send(`${[head, ...lines].join('\r\n')}\r\n`);
      }
      res.json({ rows: out, total: await count(db, `SELECT COUNT(*) AS n FROM activity a ${clause}`, params) });
    }),
  );

  r.get(
    '/log',
    wrap(async (req, res) => {
      const { limit, offset } = paging(req, 50, 200);
      const rows = await db.all<{ id: number; admin_id: number; name: string | null; email: string | null; action: string; target: string; detail: string; created_at: number }>(
        'SELECT g.id AS id, g.admin_id AS admin_id, u.name AS name, u.email AS email, g.action AS action, g.target AS target, g.detail AS detail, g.created_at AS created_at ' +
          'FROM admin_log g LEFT JOIN users u ON u.id = g.admin_id ORDER BY g.id DESC LIMIT ? OFFSET ?',
        [limit, offset],
      );
      res.json({
        entries: rows.map((g) => ({
          id: Number(g.id),
          adminId: Number(g.admin_id),
          adminName: g.name,
          adminEmail: g.email,
          action: g.action,
          target: g.target,
          detail: g.detail,
          at: Number(g.created_at),
        })),
        total: await count(db, 'SELECT COUNT(*) AS n FROM admin_log'),
      });
    }),
  );

  return r;
}
