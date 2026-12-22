// @vitest-environment node
/**
 * Runs the app against a real MySQL / MariaDB. Skipped unless TEST_MYSQL_URL is set, e.g.
 *   TEST_MYSQL_URL=mysql://hydro_test:pw@127.0.0.1:33307/hydro_test npx vitest run test/server/mysql.integration.test.ts
 * The tables are DROPPED first, so the database name must contain "test".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { openMysql } from '../../server/db.js';
import { migrate } from '../../server/schema.js';
import { alice, bob, entry, goodSolution, goodSpec, startApp, type Harness } from './helpers.js';
import { MIGRATIONS } from '../../server/schema.js';

const carol = { sub: 'sub-carol', email: 'carol@school.org', email_verified: true, name: 'Carol Q. Public' };
const dave = { sub: 'sub-dave', email: 'dave@school.org', email_verified: true, name: 'Dave' };
const url = process.env.TEST_MYSQL_URL;
const KEY = 'hydro.progress';
let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function fresh(): Promise<Harness> {
  const dbName = new URL(url!).pathname.slice(1);
  if (!/test/i.test(dbName)) throw new Error(`refusing to drop tables in database "${dbName}": its name must contain "test"`);
  const db = openMysql(url!);
  for (const t of ['admin_log', 'activity', 'reports', 'level_reports', 'ratings', 'levels']) await db.run(`DROP TABLE IF EXISTS ${t}`);
  await db.run('DROP TABLE IF EXISTS saves');
  await db.run('DROP TABLE IF EXISTS sessions');
  await db.run('DROP TABLE IF EXISTS users');
  await db.run('DROP TABLE IF EXISTS schema_version');
  h = await startApp({ db, env: { ADMIN_EMAILS: 'alice@school.org' }, identities: { alice, bob, carol, dave } });
  return h;
}

describe.skipIf(!url)('real MySQL', () => {
  it('migrates idempotently with utf8mb4 tables and MEDIUMTEXT values', async () => {
    const x = await fresh();
    expect(await migrate(x.db)).toBe(4);
    expect(await migrate(x.db)).toBe(4);
    expect(await x.db.all('SELECT version FROM schema_version ORDER BY version')).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }]);
    expect(await x.db.all("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'reports'")).toHaveLength(0);
    const [lg] = await x.db.all<Record<string, string>>('SHOW CREATE TABLE admin_log');
    expect(lg!['Create Table']).toMatch(/utf8mb4/i);
    expect(lg!['Create Table']).toMatch(/KEY `admin_log_created` \(`created_at`\)/);
    expect(lg!['Create Table']).toMatch(/`detail` varchar\(500\)/);
    const idx = await x.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'activity' AND index_name = 'activity_created'");
    expect(Number(idx[0]!.n)).toBe(1);
    const [t] = await x.db.all<Record<string, string>>('SHOW CREATE TABLE saves');
    const ddl = t!['Create Table']!;
    expect(ddl).toMatch(/utf8mb4/i);
    expect(ddl).toMatch(/mediumtext/i);
    expect(ddl).toMatch(/`updated_at` bigint/i);
    expect(ddl).toMatch(/PRIMARY KEY \(`user_id`,`save_key`\)/);
  });

  it('v4 converts reports to level_reports and can be re-run', async () => {
    const dbName = new URL(url!).pathname.slice(1);
    if (!/test/i.test(dbName)) throw new Error(`refusing to drop tables in database "${dbName}"`);
    const db = openMysql(url!);
    for (const t of ['admin_log', 'activity', 'reports', 'level_reports', 'ratings', 'levels', 'saves', 'sessions', 'users', 'schema_version']) await db.run(`DROP TABLE IF EXISTS ${t}`);
    try {
      await migrate(db, MIGRATIONS.slice(0, 3));
      await db.run("INSERT INTO levels (id, author_id, title, story, spec, status, created_at, updated_at) VALUES (7, 1, 'Sev\u00e9n', 's', '{}', 'live', 1, 1)");
      await db.run("INSERT INTO reports (level_id, user_id, reason, created_at) VALUES (7, 2, 'spam', 50), (7, 3, 'bad', 60), (99, 2, 'orphan', 70)");
      expect(await migrate(db)).toBe(4);
      const want = [
        { level_id: 7, user_id: 2, reason: 'spam', created_at: 50, level_title: 'Sev\u00e9n', cleared_at: null, cleared_action: null, cleared_by: null },
        { level_id: 7, user_id: 3, reason: 'bad', created_at: 60, level_title: 'Sev\u00e9n', cleared_at: null, cleared_action: null, cleared_by: null },
      ];
      const read = async () => (await db.all<Record<string, unknown>>('SELECT level_id, user_id, reason, created_at, level_title, cleared_at, cleared_action, cleared_by FROM level_reports ORDER BY id')).map((r) => ({ ...r, level_id: Number(r.level_id), user_id: Number(r.user_id), created_at: Number(r.created_at) }));
      expect(await read()).toEqual(want);
      const idx = await db.all<{ n: string }>("SELECT index_name AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'level_reports' AND index_name <> 'PRIMARY' ORDER BY index_name");
      expect(idx.map((i) => i.n)).toEqual(['level_reports_cleared', 'level_reports_level', 'level_reports_user']);
      // running the v4 statements again (a crashed or concurrent start) changes nothing
      for (let i = 0; i < 2; i++) for (const stmt of MIGRATIONS[3]!.statements.mysql) await db.run(stmt);
      expect(await read()).toEqual(want);
      expect(await db.all("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'reports'")).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it('signs in, upserts the user by sub and keeps names with emoji', async () => {
    const x = await fresh();
    const a = await x.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(a.status).toBe(200);
    expect(typeof a.json.user.id).toBe('number');
    const again = await x.call('POST', '/api/auth/google', { body: { credential: 'alice' } });
    expect(again.json.user.id).toBe(a.json.user.id);
    expect(await x.db.all('SELECT 1 FROM users')).toHaveLength(1);
    expect(await x.db.all('SELECT 1 FROM sessions')).toHaveLength(2);
    const cookie = a.cookies[0]!.split(';')[0]!;
    expect((await x.call('GET', '/api/me', { cookie })).json.user.email).toBe('alice@school.org');
    x.clock.t += 31 * 86400_000;
    expect((await x.call('GET', '/api/me', { cookie })).status).toBe(401);
  });

  it('last-write-wins, tombstones, unicode and 200k values behave as on SQLite', async () => {
    const x = await fresh();
    const cookie = await x.login();
    const put = (key: string, v: string | null, t: number) => x.call('PUT', '/api/saves', { cookie, body: { saves: { [key]: entry(v, t) } } });
    expect((await put(KEY, 'v100', 100)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put(KEY, 'older', 99)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put(KEY, 'same', 100)).json.saves[KEY]).toEqual(entry('v100', 100));
    expect((await put(KEY, 'newer', 101)).json.saves[KEY]).toEqual(entry('newer', 101));
    expect((await put(KEY, null, 200)).json.saves[KEY]).toEqual({ value: null, updatedAt: 200 });
    expect((await put(KEY, 'stale', 150)).json.saves[KEY]).toEqual({ value: null, updatedAt: 200 });
    const odd = 'Zażółć 🌊⚡ "q" \\ \n end';
    const big = 'é🌊'.repeat(66_666);
    const r = await x.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.odd': entry(odd, 1), 'hydro.big': entry(big, 1) } } });
    expect(r.status).toBe(200);
    const got = (await x.call('GET', '/api/saves', { cookie })).json.saves;
    expect(got['hydro.odd'].value).toBe(odd);
    expect(got['hydro.big'].value).toBe(big);
    expect(typeof got[KEY].updatedAt).toBe('number');
    // keys differing only in case are different keys (binary collation)
    await put('hydro.Case', 'upper', 1);
    await put('hydro.case', 'lower', 1);
    const both = (await x.call('GET', '/api/saves', { cookie })).json.saves;
    expect([both['hydro.Case'].value, both['hydro.case'].value]).toEqual(['upper', 'lower']);
  });

  it('parallel PUTs converge on the newest write and respect the 300-key cap', async () => {
    const x = await fresh();
    const cookie = await x.login();
    const stamps = [5, 42, 17, 99, 3, 98, 60, 49, 1, 77];
    await Promise.all(stamps.map((t) => x.call('PUT', '/api/saves', { cookie, body: { saves: { [KEY]: entry(`v${t}`, t) } } })));
    expect((await x.call('GET', '/api/saves', { cookie })).json.saves[KEY]).toEqual(entry('v99', 99));
    await x.call('DELETE', '/api/me', { cookie });
    const cookie2 = await x.login();
    const mk = (p: string) => ({ saves: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`hydro.${p}${i}`, entry('v', 1)])) });
    const rs = await Promise.all('abcde'.split('').map((p) => x.call('PUT', '/api/saves', { cookie: cookie2, body: mk(p) })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(3);
    expect(rs.filter((r) => r.status === 400)).toHaveLength(2);
    expect(await x.db.all('SELECT 1 FROM saves')).toHaveLength(300);
  });

  it('a failure part-way through a PUT rolls everything back', async () => {
    const x = await fresh();
    const cookie = await x.login();
    await x.call('PUT', '/api/saves', { cookie, body: { saves: { 'hydro.keep': entry('k', 1) } } });
    // value larger than MEDIUMTEXT-safe packet limits is not reachable via the API, so force a failure inside a transaction directly
    await expect(
      x.db.transaction(async (tx) => {
        await tx.run(x.db.sql.upsertSave, [1, 'hydro.tx', 'v', 1]);
        await tx.run('INSERT INTO no_such_table VALUES (1)');
      }),
    ).rejects.toThrow();
    expect((await x.call('GET', '/api/saves', { cookie })).json.saves).toEqual({ 'hydro.keep': entry('k', 1) });
  });

  it('logout and account deletion remove the rows', async () => {
    const x = await fresh();
    const c1 = await x.login('alice');
    const c2 = await x.login('bob');
    await x.call('PUT', '/api/saves', { cookie: c1, body: { saves: { [KEY]: entry('a', 1) } } });
    await x.call('PUT', '/api/saves', { cookie: c2, body: { saves: { [KEY]: entry('b', 1) } } });
    expect((await x.call('POST', '/api/auth/logout', { cookie: c2 })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM sessions')).toHaveLength(1);
    expect((await x.call('DELETE', '/api/me', { cookie: c1 })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM sessions')).toHaveLength(0);
    expect(await x.db.all('SELECT save_value FROM saves')).toEqual([{ save_value: 'b' }]);
    expect(await x.db.all('SELECT sub FROM users')).toEqual([{ sub: 'sub-bob' }]);
  });

  it('community levels: v2 tables are utf8mb4, verification, ordering, ratings, reports and cascades work', async () => {
    const x = await fresh();
    for (const [table, re] of [['levels', /mediumtext/i], ['ratings', /tinyint/i], ['level_reports', /varchar\(200\)/i], ['activity', /varchar\(24\)/i]] as const) {
      const [t] = await x.db.all<Record<string, string>>(`SHOW CREATE TABLE ${table}`);
      expect(t!['Create Table']).toMatch(/utf8mb4/i);
      expect(t!['Create Table']).toMatch(re);
    }
    const [a, b, c, d] = [await x.login('alice'), await x.login('bob'), await x.login('carol'), await x.login('dave')];
    const pub = async (cookie: string, title: string) => {
      x.clock.t += 1000;
      const r = await x.call('POST', '/api/levels', { cookie, body: { spec: goodSpec({ title, story: 'Zażółć 🌊' }) } });
      expect(r.status, r.text).toBe(201);
      return r.json.level.id as number;
    };
    const act = (cookie: string, event: string, level: string, stars?: number) => x.call('POST', '/api/activity', { cookie, body: { event, level, stars, ...(event === 'complete' && level.startsWith('U') ? { solution: goodSolution() } : {}) } });
    const l1 = await pub(a, 'one 🌊'), l2 = await pub(a, 'two'), l3 = await pub(a, 'three'), l4 = await pub(a, 'four');
    for (const u of [b, c, d]) await act(u, 'start', `U${l1}`);
    await act(d, 'complete', 'L1', 1); // play history: needed to report
    await act(b, 'start', `U${l1}`);
    for (const u of [b, c]) { await act(u, 'start', `U${l2}`); await act(u, 'complete', `U${l2}`, 3); }
    await act(b, 'start', `U${l3}`); await act(b, 'complete', `U${l3}`, 1); await act(c, 'start', `U${l3}`);
    await act(c, 'start', `U${l4}`); await act(c, 'complete', `U${l4}`, 2); await act(b, 'start', `U${l4}`);
    expect((await x.call('PUT', `/api/levels/${l3}/rating`, { cookie: b, body: { stars: 5, review: 'Świetny 🌊' } })).json.level.ratingAvg).toBe(5);
    await x.call('PUT', `/api/levels/${l4}/rating`, { cookie: c, body: { stars: 3 } });
    await x.call('PUT', `/api/levels/${l4}/rating`, { cookie: c, body: { stars: 4 } }); // upsert
    const ids = async (q: string) => (await x.call('GET', `/api/levels${q}`, { cookie: d })).json.levels.map((l: any) => l.id);
    expect(await ids('')).toEqual([l1, l2, l3, l4]);
    expect(await ids('?sort=new')).toEqual([l4, l3, l2, l1]);
    expect(await ids('?sort=rating')).toEqual([l3, l4, l1, l2]);
    expect(await ids('?limit=2&offset=1')).toEqual([l2, l3]);
    const one = (await x.call('GET', `/api/levels/${l3}`, { cookie: d })).json;
    expect(one.level).toMatchObject({ title: 'three', author: 'Alice A.', plays: 2, completions: 1, ratingAvg: 5, ratingCount: 1, parts: 3, goals: 3, mine: false, myStars: null });
    expect(one.reviews).toEqual([{ stars: 5, review: 'Świetny 🌊', author: 'Bob B.', at: expect.any(Number), mine: false }]);
    expect((await x.call('GET', `/api/levels/${l1}`, { cookie: d })).json.level.title).toBe('one 🌊');
    expect((await x.call('PUT', `/api/levels/${l1}`, { cookie: a, body: { spec: goodSpec({ title: 'uno' }) } })).json.level.title).toBe('uno');
    // reports never hide a level; a repeat by the same reporter is ignored while the first is open
    for (const u of [b, c, d]) expect((await x.call('POST', `/api/levels/${l2}/report`, { cookie: u, body: { reason: 'bad' } })).status).toBe(204);
    await x.call('POST', `/api/levels/${l2}/report`, { cookie: d, body: { reason: 'dup' } });
    expect(await x.db.all('SELECT 1 FROM level_reports WHERE level_id = ?', [l2])).toHaveLength(3);
    expect(await ids('')).toEqual([l1, l2, l3, l4]);
    expect((await x.call('POST', `/api/levels/${l1}/report`, { cookie: a, body: { reason: 'own' } })).json).toEqual({ error: 'own-level' });
    await x.call('POST', `/api/levels/${l4}/report`, { cookie: b, body: { reason: 'bad' } });
    // delete a level, then delete accounts
    expect((await x.call('DELETE', `/api/levels/${l4}`, { cookie: a })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM ratings WHERE level_id = ?', [l4])).toHaveLength(0);
    expect(await x.db.all('SELECT level_title, cleared_action, cleared_by FROM level_reports WHERE level_id = ?', [l4])).toEqual([{ level_title: 'four', cleared_action: 'delete', cleared_by: null }]);
    expect(await x.db.all('SELECT 1 FROM activity WHERE level_key = ?', [`U${l4}`])).toHaveLength(3);
    expect((await x.call('DELETE', '/api/me', { cookie: b })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM ratings WHERE user_id = 2')).toHaveLength(0);
    expect(await x.db.all('SELECT 1 FROM level_reports WHERE user_id = 2')).toHaveLength(0);
    expect(await x.db.all('SELECT 1 FROM activity WHERE user_id = 2')).toHaveLength(0);
    expect((await x.call('DELETE', '/api/me', { cookie: a })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM levels')).toHaveLength(0);
    expect(await x.db.all('SELECT 1 FROM level_reports')).toHaveLength(0);
    expect(await x.db.all('SELECT 1 FROM ratings')).toHaveLength(0);
    expect((await x.db.all<{ user_id: number }>('SELECT DISTINCT user_id FROM activity')).map((r) => Number(r.user_id)).sort()).toEqual([3, 4]);
  });

  it('admin API: stats, levels, moderation, users, activity CSV and the audit log', async () => {
    const x = await fresh();
    const [a, b, c, d] = [await x.login('alice'), await x.login('bob'), await x.login('carol'), await x.login('dave')];
    expect((await x.call('GET', '/api/me', { cookie: a })).json.user.isAdmin).toBe(true);
    expect((await x.call('GET', '/api/admin/stats', { cookie: b })).status).toBe(403);
    expect((await x.call('GET', '/api/admin/stats')).status).toBe(401);
    const adm = (m: string, p: string, cookie = a, body?: unknown) => x.call(m, `/api/admin${p}`, { cookie, body });
    const lv = async (cookie: string, title: string) => {
      x.clock.t += 1000;
      return (await x.call('POST', '/api/levels', { cookie, body: { spec: goodSpec({ title }) } })).json.level.id as number;
    };
    const act = (cookie: string, event: string, level: string, stars?: number) => x.call('POST', '/api/activity', { cookie, body: { event, level, stars, ...(event === 'complete' && level.startsWith('U') ? { solution: goodSolution() } : {}) } });
    const l1 = await lv(b, 'Zażółć 🌊'), l2 = await lv(b, 'two'), l3 = await lv(c, 'three');
    for (const u of [a, c, d]) await act(u, 'start', `U${l1}`);
    await act(c, 'complete', `U${l1}`, 3);
    await act(a, 'start', 'L1');
    await act(a, 'complete', 'L1', 1);
    await act(d, 'complete', 'L1', 1);
    await x.call('PUT', `/api/levels/${l1}/rating`, { cookie: c, body: { stars: 4, review: 'ok 🌊' } });
    for (const u of [a, c, d]) await x.call('POST', `/api/levels/${l2}/report`, { cookie: u, body: { reason: 'bad' } });
    await x.call('POST', `/api/levels/${l3}/report`, { cookie: d, body: { reason: 'meh' } });

    const s = (await adm('GET', '/stats')).json;
    expect(s).toMatchObject({ users: 4, levelsLive: 3, levelsHidden: 0, ratings: 1, reportsOpen: 2, last24h: { starts: 4, completes: 3, activeUsers: 3 } });
    expect(s.daily).toHaveLength(30);
    expect(s.daily[29]).toMatchObject({ starts: 4, completes: 3, users: 3 });
    expect(s.topLevels[0]).toEqual({ level: `U${l1}`, starts: 3, completes: 1, players: 3 });

    const list = (await adm('GET', '/levels?status=reported')).json;
    expect(list.total).toBe(2);
    expect(list.levels.map((l: any) => [l.id, l.reportCount])).toEqual([[l2, 3], [l3, 1]]);
    expect((await adm('GET', '/levels?limit=1&offset=1')).json.levels.map((l: any) => l.id)).toEqual([l2]);
    const one = (await adm('GET', `/levels/${l1}`)).json;
    expect(one.level).toMatchObject({ title: 'Zażółć 🌊', plays: 3, completions: 1, ratingAvg: 4, ratingCount: 1, author: { name: 'Bob B', email: 'bob@other.com' } });
    expect(one.ratings).toEqual([{ userId: 3, name: 'Carol Q. Public', email: 'carol@school.org', stars: 4, review: 'ok 🌊', at: expect.any(Number) }]);
    expect((await adm('GET', `/levels/${l2}`)).json.reports).toHaveLength(3);

    expect((await adm('GET', '/reports?state=all')).json.total).toBe(4);
    expect((await adm('POST', `/levels/${l3}/reports/resolve`, a, { action: 'bogus' })).status).toBe(400);
    const hide = await adm('POST', `/levels/${l2}/reports/resolve`, a, { action: 'hide' });
    expect(hide.json.level).toMatchObject({ status: 'hidden', reportCount: 0 });
    expect((await adm('POST', `/levels/${l2}/reports/resolve`, a, { action: 'hide' })).json).toEqual({ error: 'no-open-reports' });
    const hist = (await adm('GET', '/reports?state=cleared')).json;
    expect(hist.total).toBe(3);
    expect(hist.reports[0]).toMatchObject({ levelId: l2, levelTitle: 'two', levelStatus: 'hidden', clearedAction: 'hide', clearedByName: 'Alice A' });
    expect((await adm('GET', `/levels/${l2}`)).json.reports.map((r: any) => r.clearedAction)).toEqual(['hide', 'hide', 'hide']);
    expect((await adm('GET', '/levels?status=reported')).json.levels.map((l: any) => l.id)).toEqual([l3]);

    const users = (await adm('GET', '/users?q=CAROL')).json;
    expect(users.users).toEqual([expect.objectContaining({ id: 3, isAdmin: false, levelsPublished: 1, starts: 1, completes: 1 })]);
    expect((await adm('GET', '/users?q=%25')).json.total).toBe(0);
    expect((await adm('GET', '/users?q=a_ice')).json.total).toBe(0);
    expect((await adm('GET', '/users?q=A_B')).json.total).toBe(0);
    expect((await adm('GET', '/users')).json.users.find((u: any) => u.id === 1).isAdmin).toBe(true);

    const acts = (await adm('GET', `/activity?level=U${l1}&event=start`)).json;
    expect(acts.total).toBe(3);
    expect(acts.rows[0]).toMatchObject({ event: 'start', level: `U${l1}`, stars: null });
    const csv = await adm('GET', '/activity?format=csv');
    expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(csv.text.split('\r\n')[0]).toBe('id,userId,name,email,event,level,stars,at');
    expect(csv.text.split('\r\n')).toHaveLength(9);

    expect((await adm('DELETE', `/levels/${l1}/ratings/3`)).status).toBe(204);
    expect((await adm('DELETE', `/levels/${l1}/ratings/3`)).status).toBe(404);
    expect((await adm('DELETE', `/levels/${l1}`)).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM activity WHERE level_key = ?', [`U${l1}`])).toHaveLength(4);
    expect((await adm('DELETE', '/users/1')).json).toEqual({ error: 'self' });
    expect((await adm('DELETE', '/users/3')).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM levels WHERE author_id = 3')).toHaveLength(0);
    expect(await x.db.all('SELECT 1 FROM activity WHERE user_id = 3')).toHaveLength(0);
    expect(await x.db.all('SELECT user_id FROM level_reports ORDER BY user_id')).toEqual([{ user_id: 1 }, { user_id: 4 }]); // carol's report and the report on her level are gone

    const log = (await adm('GET', '/log')).json;
    expect(log.total).toBe(4);
    expect(log.entries.map((e: any) => [e.action, e.target, e.detail])).toEqual([
      ['user.delete', 'user:3', 'deleted carol@school.org'],
      ['level.delete', `level:${l1}`, '"Zażółć 🌊" by bob@other.com'],
      ['rating.delete', `level:${l1}`, 'rating by user:3'],
      ['level.reports', `level:${l2}`, 'hide; 3 reports cleared'],
    ]);
    expect(log.entries[0]).toMatchObject({ adminId: 1, adminName: 'Alice A', adminEmail: 'alice@school.org' });
    // the admin deleting their own account keeps their log rows
    expect((await x.call('DELETE', '/api/me', { cookie: a })).status).toBe(204);
    expect(await x.db.all('SELECT 1 FROM admin_log')).toHaveLength(4);
    expect(MIGRATIONS.at(-1)!.version).toBe(4);
  });
});
