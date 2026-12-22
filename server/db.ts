/**
 * A tiny async database interface with two implementations (node:sqlite and mysql2).
 * Only a handful of statements differ per dialect; they live in `Db.sql`.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';
import mysql from 'mysql2/promise';

// Loaded via require: Vite/Vitest's resolver does not know the newer `node:sqlite` builtin and would strip the prefix.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType };

export type Param = string | number | null;
export type Dialect = 'sqlite' | 'mysql';

export interface RunResult {
  changes: number;
  insertId: number;
}

export interface Queryable {
  all<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T[]>;
  run(sql: string, params?: Param[]): Promise<RunResult>;
}

/** Statements that differ between dialects. All use `?` placeholders. */
export interface DialectSql {
  /** params: sub, email, name, picture, created_at, last_login */
  upsertUser: string;
  /** Last-write-wins: only replaces a row whose updated_at is strictly lower. params: user_id, save_key, save_value, updated_at */
  upsertSave: string;
  /** Serialises writers of one user's saves (row lock on MySQL). params: user_id */
  lockUser: string;
  /** Insert or replace a rating, keeping created_at. params: level_id, user_id, stars, review, created_at, updated_at */
  upsertRating: string;
  /** Insert an open report (the caller checks for an earlier open one). params: level_id, user_id, reason, created_at, level_title */
  insertReport: string;
}

export interface Db extends Queryable {
  readonly dialect: Dialect;
  readonly sql: DialectSql;
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SQLITE_SQL: DialectSql = {
  upsertUser:
    'INSERT INTO users (sub, email, name, picture, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(sub) DO UPDATE SET email = excluded.email, name = excluded.name, ' +
    'picture = excluded.picture, last_login = excluded.last_login',
  upsertSave:
    'INSERT INTO saves (user_id, save_key, save_value, updated_at) VALUES (?, ?, ?, ?) ' +
    'ON CONFLICT(user_id, save_key) DO UPDATE SET save_value = excluded.save_value, updated_at = excluded.updated_at ' +
    'WHERE excluded.updated_at > saves.updated_at',
  lockUser: 'SELECT id FROM users WHERE id = ?',
  upsertRating:
    'INSERT INTO ratings (level_id, user_id, stars, review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(level_id, user_id) DO UPDATE SET stars = excluded.stars, review = excluded.review, updated_at = excluded.updated_at',
  insertReport:
    'INSERT INTO level_reports (level_id, user_id, reason, created_at, level_title) VALUES (?, ?, ?, ?, ?)',
};

// MySQL evaluates the SET list left to right, so save_value sees the *old* updated_at.
const MYSQL_SQL: DialectSql = {
  upsertUser:
    'INSERT INTO users (sub, email, name, picture, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON DUPLICATE KEY UPDATE email = VALUES(email), name = VALUES(name), ' +
    'picture = VALUES(picture), last_login = VALUES(last_login)',
  upsertSave:
    'INSERT INTO saves (user_id, save_key, save_value, updated_at) VALUES (?, ?, ?, ?) ' +
    'ON DUPLICATE KEY UPDATE save_value = IF(VALUES(updated_at) > updated_at, VALUES(save_value), save_value), ' +
    'updated_at = GREATEST(updated_at, VALUES(updated_at))',
  lockUser: 'SELECT id FROM users WHERE id = ? FOR UPDATE',
  upsertRating:
    'INSERT INTO ratings (level_id, user_id, stars, review, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON DUPLICATE KEY UPDATE stars = VALUES(stars), review = VALUES(review), updated_at = VALUES(updated_at)',
  insertReport:
    'INSERT INTO level_reports (level_id, user_id, reason, created_at, level_title) VALUES (?, ?, ?, ?, ?)',
};

/** Open (creating parent directories for) a SQLite database; ':memory:' works too. */
export function openSqlite(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const handle = new DatabaseSync(path);
  if (path !== ':memory:') handle.exec('PRAGMA journal_mode = WAL');
  handle.exec('PRAGMA busy_timeout = 5000');

  const raw: Queryable = {
    async all<T>(sql: string, params: Param[] = []) {
      return handle.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
    async run(sql: string, params: Param[] = []) {
      const r = handle.prepare(sql).run(...(params as SQLInputValue[]));
      return { changes: Number(r.changes), insertId: Number(r.lastInsertRowid) };
    },
  };

  // One connection, many async callers: queue everything so a transaction is never interleaved.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = tail.then(fn);
    tail = p.catch(() => undefined);
    return p;
  };

  return {
    dialect: 'sqlite',
    sql: SQLITE_SQL,
    all: (sql, params) => exclusive(() => raw.all(sql, params)),
    run: (sql, params) => exclusive(() => raw.run(sql, params)),
    transaction: (fn) =>
      exclusive(async () => {
        handle.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(raw);
          handle.exec('COMMIT');
          return result;
        } catch (e) {
          handle.exec('ROLLBACK');
          throw e;
        }
      }),
    close: () => exclusive(async () => handle.close()),
  } as Db;
}

/** The slice of a mysql2/promise Pool / PoolConnection that we use (lets tests pass a fake). */
export interface MysqlConnLike {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}
export interface MysqlPoolLike {
  query(sql: string, params?: unknown[]): Promise<[unknown, unknown]>;
  getConnection(): Promise<MysqlConnLike>;
  end(): Promise<void>;
}

function mysqlQueryable(target: { query(sql: string, params?: unknown[]): Promise<[unknown, unknown]> }): Queryable {
  return {
    async all<T>(sql: string, params: Param[] = []) {
      const [rows] = await target.query(sql, params);
      return rows as T[];
    },
    async run(sql: string, params: Param[] = []) {
      const [res] = await target.query(sql, params);
      const h = res as { affectedRows: number; insertId: number };
      return { changes: Number(h.affectedRows), insertId: Number(h.insertId) };
    },
  };
}

/** Open MySQL/MariaDB from a mysql:// URL (a lazy pool; nothing connects until the first query) or an existing pool. */
export function openMysql(urlOrPool: string | MysqlPoolLike): Db {
  const pool: MysqlPoolLike =
    typeof urlOrPool === 'string'
      ? (mysql.createPool({ uri: urlOrPool, charset: 'utf8mb4', connectionLimit: 10 }) as unknown as MysqlPoolLike)
      : urlOrPool;
  const direct = mysqlQueryable(pool);
  return {
    dialect: 'mysql',
    sql: MYSQL_SQL,
    all: direct.all,
    run: direct.run,
    async transaction<T>(fn: (tx: Queryable) => Promise<T>) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(mysqlQueryable(conn));
        await conn.commit();
        return result;
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          // the original error is the interesting one
        }
        throw e;
      } finally {
        conn.release();
      }
    },
    close: () => pool.end(),
  };
}
