// @vitest-environment node
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openMysql, openSqlite, type MysqlConnLike, type MysqlPoolLike } from '../../server/db.js';
import { MIGRATIONS, migrate, type Migration } from '../../server/schema.js';

describe('sqlite', () => {
  it('runs queries with ? placeholders and reports changes / insertId', async () => {
    const db = openSqlite(':memory:');
    await db.run('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)');
    expect(await db.run('INSERT INTO t (v) VALUES (?), (?)', ['a', null])).toEqual({ changes: 2, insertId: 2 });
    expect(await db.all('SELECT v FROM t ORDER BY id')).toEqual([{ v: 'a' }, { v: null }]);
    expect(await db.all('SELECT v FROM t WHERE id = ?', [1])).toEqual([{ v: 'a' }]);
    expect(db.dialect).toBe('sqlite');
    await db.close();
  });

  it('creates parent directories for file databases, uses WAL and persists across reopen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hydro-db-'));
    try {
      const file = join(dir, 'nested', 'deeper', 'h.sqlite');
      const db = openSqlite(file);
      expect(existsSync(join(dir, 'nested', 'deeper'))).toBe(true);
      expect(await db.all('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }]);
      await migrate(db);
      await db.run('INSERT INTO users (sub, email, name, created_at, last_login) VALUES (?, ?, ?, ?, ?)', ['s', 'e', 'n', 1, 1]);
      await db.close();
      const again = openSqlite(file);
      expect(await migrate(again)).toBe(4);
      expect(await again.all('SELECT sub FROM users')).toEqual([{ sub: 's' }]);
      await again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('commits a transaction and rolls back (and rethrows) on error', async () => {
    const db = openSqlite(':memory:');
    await db.run('CREATE TABLE t (v INTEGER)');
    expect(await db.transaction(async (tx) => { await tx.run('INSERT INTO t VALUES (1)'); return tx.all('SELECT v FROM t'); })).toEqual([{ v: 1 }]);
    await expect(db.transaction(async (tx) => { await tx.run('INSERT INTO t VALUES (2)'); throw new Error('nope'); })).rejects.toThrow('nope');
    expect(await db.all('SELECT v FROM t')).toEqual([{ v: 1 }]);
    await db.close();
  });

  it('serialises concurrent transactions and survives failed statements in the queue', async () => {
    const db = openSqlite(':memory:');
    await db.run('CREATE TABLE t (v INTEGER)');
    const order: string[] = [];
    const slow = db.transaction(async (tx) => {
      order.push('a-start');
      await tx.run('INSERT INTO t VALUES (1)');
      await new Promise((r) => setTimeout(r, 20));
      await tx.run('INSERT INTO t VALUES (2)');
      order.push('a-end');
    });
    const bad = db.run('INSERT INTO nope VALUES (1)');
    const fast = db.transaction(async (tx) => { order.push('b'); await tx.run('INSERT INTO t VALUES (3)'); });
    const read = db.all('SELECT v FROM t ORDER BY v');
    await expect(bad).rejects.toThrow(/no such table/);
    await Promise.all([slow, fast]);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
    expect(await read).toEqual([{ v: 1 }, { v: 2 }, { v: 3 }]); // queued behind both transactions, never sees a half-done one
    expect(await db.all('SELECT v FROM t ORDER BY v')).toEqual([{ v: 1 }, { v: 2 }, { v: 3 }]);
    await db.close();
  });

  it('the upsert statements implement last-write-wins and refresh users by sub', async () => {
    const db = openSqlite(':memory:');
    await migrate(db);
    await db.run(db.sql.upsertUser, ['s', 'e1', 'n1', null, 1, 1]);
    await db.run(db.sql.upsertUser, ['s', 'e2', 'n2', 'p', 9, 9]);
    expect(await db.all('SELECT id, email, name, picture, created_at, last_login FROM users')).toEqual([{ id: 1, email: 'e2', name: 'n2', picture: 'p', created_at: 1, last_login: 9 }]);
    for (const [v, t] of [['a', 10], ['b', 5], ['c', 10], ['d', 11], [null, 12]] as const) await db.run(db.sql.upsertSave, [1, 'hydro.k', v, t]);
    expect(await db.all('SELECT save_value, updated_at FROM saves')).toEqual([{ save_value: null, updated_at: 12 }]);
    expect(await db.all(db.sql.lockUser, [1])).toEqual([{ id: 1 }]);
    await db.close();
  });
});

type Call = { target: 'pool' | 'conn'; sql: string; params?: unknown[] };
function fakePool(opts: { fail?: RegExp; rollbackFails?: boolean; rows?: (sql: string) => unknown } = {}) {
  const calls: Call[] = [];
  const events: string[] = [];
  const query = (target: 'pool' | 'conn') => async (sql: string, params?: unknown[]): Promise<[unknown, unknown]> => {
    calls.push({ target, sql, params });
    if (opts.fail?.test(sql)) throw new Error('driver failure');
    if (/^(SELECT|SHOW)/i.test(sql)) return [opts.rows ? opts.rows(sql) : [], []];
    return [{ affectedRows: 3, insertId: 42 }, undefined];
  };
  const conn: MysqlConnLike = {
    query: query('conn'),
    beginTransaction: async () => { events.push('begin'); },
    commit: async () => { events.push('commit'); },
    rollback: async () => { events.push('rollback'); if (opts.rollbackFails) throw new Error('rollback failed'); },
    release: () => { events.push('release'); },
  };
  const pool: MysqlPoolLike = {
    query: query('pool'),
    getConnection: async () => { events.push('getConnection'); return conn; },
    end: async () => { events.push('end'); },
  };
  return { pool, calls, events };
}

describe('mysql driver (fake pool)', () => {
  it('all() returns rows and run() maps affectedRows / insertId', async () => {
    const f = fakePool({ rows: () => [{ a: 1 }] });
    const db = openMysql(f.pool);
    expect(db.dialect).toBe('mysql');
    expect(await db.all('SELECT a FROM t WHERE x = ?', ['q'])).toEqual([{ a: 1 }]);
    expect(await db.all('SELECT a FROM t')).toEqual([{ a: 1 }]);
    expect(await db.run('UPDATE t SET a = ?', [1])).toEqual({ changes: 3, insertId: 42 });
    expect(await db.run('DELETE FROM t')).toEqual({ changes: 3, insertId: 42 });
    expect(f.calls).toEqual([
      { target: 'pool', sql: 'SELECT a FROM t WHERE x = ?', params: ['q'] },
      { target: 'pool', sql: 'SELECT a FROM t', params: [] },
      { target: 'pool', sql: 'UPDATE t SET a = ?', params: [1] },
      { target: 'pool', sql: 'DELETE FROM t', params: [] },
    ]);
  });

  it('transaction: one connection, begin -> statements -> commit -> release', async () => {
    const f = fakePool({ rows: () => [{ n: 1 }] });
    const db = openMysql(f.pool);
    const r = await db.transaction(async (tx) => { await tx.run('INSERT INTO t VALUES (?)', [1]); return tx.all('SELECT n FROM t'); });
    expect(r).toEqual([{ n: 1 }]);
    expect(f.events).toEqual(['getConnection', 'begin', 'commit', 'release']);
    expect(f.calls.map((c) => c.target)).toEqual(['conn', 'conn']);
  });

  it('transaction: rolls back, releases and rethrows the original error', async () => {
    const f = fakePool({ fail: /^INSERT/ });
    await expect(openMysql(f.pool).transaction((tx) => tx.run('INSERT INTO t VALUES (1)'))).rejects.toThrow('driver failure');
    expect(f.events).toEqual(['getConnection', 'begin', 'rollback', 'release']);
  });

  it('transaction: a failing rollback does not mask the original error', async () => {
    const f = fakePool({ rollbackFails: true });
    await expect(openMysql(f.pool).transaction(async () => { throw new Error('original'); })).rejects.toThrow('original');
    expect(f.events).toEqual(['getConnection', 'begin', 'rollback', 'release']);
  });

  it('close() ends the pool', async () => {
    const f = fakePool();
    await openMysql(f.pool).close();
    expect(f.events).toEqual(['end']);
  });

  it('builds a lazy pool from a mysql:// URL without connecting', async () => {
    const db = openMysql('mysql://user:pw@127.0.0.1:1/nodb');
    await expect(db.all('SELECT 1')).rejects.toThrow();
    await db.close();
  });

  it('uses the MySQL upsert / lock syntax with matching placeholder counts', () => {
    const { sql } = openMysql(fakePool().pool);
    const count = (s: string) => s.split('?').length - 1;
    expect(sql.upsertUser).toMatch(/ON DUPLICATE KEY UPDATE email = VALUES\(email\)/);
    expect(sql.upsertSave).toMatch(/ON DUPLICATE KEY UPDATE save_value = IF\(VALUES\(updated_at\) > updated_at, VALUES\(save_value\), save_value\), updated_at = GREATEST\(updated_at, VALUES\(updated_at\)\)/);
    expect(sql.lockUser).toMatch(/FOR UPDATE$/);
    expect([count(sql.upsertUser), count(sql.upsertSave), count(sql.lockUser)]).toEqual([6, 4, 1]);
    for (const s of Object.values(sql)) expect(s).not.toMatch(/ON CONFLICT|excluded\./);
  });
});

describe('sqlite SQL differs from MySQL only where it must', () => {
  it('uses ON CONFLICT upserts', () => {
    const { sql } = openSqlite(':memory:');
    expect(sql.upsertUser).toMatch(/ON CONFLICT\(sub\) DO UPDATE/);
    expect(sql.upsertSave).toMatch(/ON CONFLICT\(user_id, save_key\) DO UPDATE .* WHERE excluded\.updated_at > saves\.updated_at/);
    expect(sql.lockUser).not.toMatch(/FOR UPDATE/);
  });
});

describe('migrate', () => {
  it('creates the schema, records the version and is idempotent', async () => {
    const db = openSqlite(':memory:');
    expect(await migrate(db, MIGRATIONS, 123)).toBe(4);
    expect(await migrate(db)).toBe(4);
    expect(await db.all('SELECT version, applied_at FROM schema_version ORDER BY version')).toEqual([1, 2, 3, 4].map((version) => ({ version, applied_at: 123 })));
    const tables = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => r.name);
    expect(tables).toEqual(['activity', 'admin_log', 'level_reports', 'levels', 'ratings', 'saves', 'schema_version', 'sessions', 'users']);
    await db.close();
  });

  it('v4 moves reports into level_reports (title snapshot, uncleared), drops orphans and can be re-run safely', async () => {
    const db = openSqlite(':memory:');
    await migrate(db, MIGRATIONS.slice(0, 3));
    await db.run("INSERT INTO levels (id, author_id, title, story, spec, status, created_at, updated_at) VALUES (7, 1, 'Seven', 's', '{}', 'live', 1, 1)");
    await db.run("INSERT INTO reports (level_id, user_id, reason, created_at) VALUES (7, 2, 'spam', 50), (7, 3, 'bad', 60), (99, 2, 'orphan', 70)");
    expect(await migrate(db)).toBe(4);
    const expected = [
      { id: 1, level_id: 7, user_id: 2, reason: 'spam', created_at: 50, level_title: 'Seven', cleared_at: null, cleared_action: null, cleared_by: null },
      { id: 2, level_id: 7, user_id: 3, reason: 'bad', created_at: 60, level_title: 'Seven', cleared_at: null, cleared_action: null, cleared_by: null },
    ];
    expect(await db.all('SELECT * FROM level_reports ORDER BY id')).toEqual(expected);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'reports'")).toEqual([]);
    const idx = (await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'level_reports' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((r) => r.name);
    expect(idx).toEqual(['level_reports_cleared', 'level_reports_level', 'level_reports_user']);
    // running the v4 statements a second time changes nothing
    for (const stmt of MIGRATIONS[3]!.statements.sqlite) await db.run(stmt);
    expect(await db.all('SELECT * FROM level_reports ORDER BY id')).toEqual(expected);
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'reports'")).toEqual([]);
    await db.close();
  });

  it('applies only newer migrations, in order, each once', async () => {
    const db = openSqlite(':memory:');
    await migrate(db);
    const v4: Migration = { version: 5, statements: { sqlite: ['ALTER TABLE users ADD COLUMN extra TEXT'], mysql: [] } };
    const v5: Migration = { version: 6, statements: { sqlite: ['CREATE TABLE extra4 (x INTEGER)'], mysql: [] } };
    expect(await migrate(db, [...MIGRATIONS, v4, v5], 7)).toBe(6);
    expect(await migrate(db, [...MIGRATIONS, v4, v5], 8)).toBe(6);
    expect((await db.all<{ version: number }>('SELECT version FROM schema_version ORDER BY version')).map((r) => r.version)).toEqual([1, 2, 3, 4, 5, 6]);
    await db.close();
  });

  it('a failing migration leaves no partial change and no version row', async () => {
    const db = openSqlite(':memory:');
    await migrate(db);
    const bad: Migration = { version: 5, statements: { sqlite: ['CREATE TABLE half (x INTEGER)', 'THIS IS NOT SQL'], mysql: [] } };
    await expect(migrate(db, [...MIGRATIONS, bad])).rejects.toThrow();
    expect(await db.all("SELECT name FROM sqlite_master WHERE name = 'half'")).toEqual([]);
    expect(await db.all('SELECT MAX(version) AS v FROM schema_version')).toEqual([{ v: 4 }]);
    await db.close();
  });

  it('emits utf8mb4 InnoDB DDL with sensible key sizes for MySQL', async () => {
    const f = fakePool({ rows: () => [{ v: null }] });
    const db = openMysql(f.pool);
    expect(await migrate(db, MIGRATIONS, 5)).toBe(4);
    const sqls = f.calls.map((c) => c.sql);
    expect(sqls[0]).toMatch(/CREATE TABLE IF NOT EXISTS schema_version/);
    const ddl = sqls.filter((s) => /^CREATE TABLE IF NOT EXISTS (users|sessions|saves|levels|ratings|reports|level_reports|activity|admin_log)/.test(s));
    expect(ddl).toHaveLength(10); // v4 re-creates `reports` (so its drop always works) beside the new table
    for (const s of ddl) expect(s).toMatch(/ENGINE=InnoDB DEFAULT CHARSET=utf8mb4/);
    const saves = ddl.find((s) => s.includes('saves'))!;
    expect(saves).toMatch(/save_key VARCHAR\(80\)/);
    expect(saves).toMatch(/save_value MEDIUMTEXT NULL/);
    expect(saves).toMatch(/updated_at BIGINT NOT NULL/);
    expect(saves).toMatch(/PRIMARY KEY \(user_id, save_key\)/);
    expect(ddl.find((s) => s.includes('sessions'))).toMatch(/token_hash CHAR\(64\)/);
    expect(ddl.find((s) => s.includes('users'))).toMatch(/UNIQUE KEY users_sub \(sub\)/);
    const lv = ddl.find((s) => s.includes('levels'))!;
    expect(lv).toMatch(/spec MEDIUMTEXT NOT NULL/);
    expect(lv).toMatch(/KEY levels_status_created \(status, created_at\)/);
    expect(ddl.find((s) => s.includes('ratings'))).toMatch(/PRIMARY KEY \(level_id, user_id\)/);
    const lr = ddl.find((s) => s.includes('level_reports (') && s.includes('level_title'))!;
    expect(lr).toMatch(/id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY/);
    expect(lr).toMatch(/reason VARCHAR\(200\) NOT NULL/);
    expect(lr).toMatch(/level_title VARCHAR\(255\) NOT NULL/);
    expect(lr).toMatch(/cleared_at BIGINT NULL/);
    expect(lr).toMatch(/cleared_action VARCHAR\(10\)/);
    expect(lr).toMatch(/cleared_by BIGINT NULL/);
    for (const k of ['level_reports_level \\(level_id\\)', 'level_reports_user \\(user_id\\)', 'level_reports_cleared \\(cleared_at\\)']) expect(lr).toMatch(new RegExp(`KEY ${k}`));
    expect(sqls).toContain('DROP TABLE reports');
    const act = ddl.find((s) => s.includes('activity'))!;
    expect(act).toMatch(/level_key VARCHAR\(24\)/);
    expect(act).toMatch(/KEY activity_level \(level_key, event, user_id\)/);
    expect(f.calls.filter((c) => c.sql.startsWith('INSERT IGNORE INTO schema_version')).map((c) => c.params)).toEqual([[1, 5], [2, 5], [3, 5], [4, 5]]);
    const adm = ddl.find((s) => s.includes('admin_log'))!;
    expect(adm).toMatch(/action VARCHAR\(40\)/);
    expect(adm).toMatch(/target VARCHAR\(80\)/);
    expect(adm).toMatch(/detail VARCHAR\(500\) NOT NULL/);
    expect(adm).toMatch(/KEY admin_log_created \(created_at\)/);
    expect(adm).toMatch(/ENGINE=InnoDB DEFAULT CHARSET=utf8mb4/);
    expect(sqls.filter((x) => /activity_created/.test(x))).toHaveLength(1);
    expect(sqls).toContain('EXECUTE hydro_stmt');
  });

  it('skips MySQL migrations already recorded (version arrives as a string/number from the driver)', async () => {
    const f = fakePool({ rows: () => [{ v: '1' }] });
    expect(await migrate(openMysql(f.pool))).toBe(4);
    expect(f.calls.filter((c) => /^(CREATE|INSERT)/.test(c.sql) && !c.sql.includes('schema_version'))).toHaveLength(8); // only the v2, v3 and v4 statements
    const f2 = fakePool({ rows: () => [{ v: '4' }] });
    expect(await migrate(openMysql(f2.pool))).toBe(4);
    expect(f2.calls).toHaveLength(2);
  });
});
