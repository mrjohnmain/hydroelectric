/** Idempotent, versioned migrations. Add new versions to the end of MIGRATIONS; never edit old ones. */
import type { Db, Dialect } from './db.js';

export interface Migration {
  version: number;
  statements: Record<Dialect, string[]>;
}

const MYSQL_TABLE_OPTS = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
const BIN = 'CHARACTER SET utf8mb4 COLLATE utf8mb4_bin';

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: {
      sqlite: [
        `CREATE TABLE IF NOT EXISTS users (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           sub TEXT NOT NULL UNIQUE,
           email TEXT NOT NULL,
           name TEXT NOT NULL,
           picture TEXT,
           created_at INTEGER NOT NULL,
           last_login INTEGER NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS sessions (
           token_hash TEXT PRIMARY KEY,
           user_id INTEGER NOT NULL,
           created_at INTEGER NOT NULL,
           expires_at INTEGER NOT NULL)`,
        'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
        'CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires_at)',
        `CREATE TABLE IF NOT EXISTS saves (
           user_id INTEGER NOT NULL,
           save_key TEXT NOT NULL,
           save_value TEXT,
           updated_at INTEGER NOT NULL,
           PRIMARY KEY (user_id, save_key))`,
      ],
      mysql: [
        `CREATE TABLE IF NOT EXISTS users (
           id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           sub VARCHAR(255) ${BIN} NOT NULL,
           email VARCHAR(320) NOT NULL,
           name VARCHAR(255) NOT NULL,
           picture VARCHAR(2048) NULL,
           created_at BIGINT NOT NULL,
           last_login BIGINT NOT NULL,
           UNIQUE KEY users_sub (sub)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS sessions (
           token_hash CHAR(64) ${BIN} NOT NULL PRIMARY KEY,
           user_id BIGINT NOT NULL,
           created_at BIGINT NOT NULL,
           expires_at BIGINT NOT NULL,
           KEY sessions_user (user_id),
           KEY sessions_expires (expires_at)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS saves (
           user_id BIGINT NOT NULL,
           save_key VARCHAR(80) ${BIN} NOT NULL,
           save_value MEDIUMTEXT NULL,
           updated_at BIGINT NOT NULL,
           PRIMARY KEY (user_id, save_key)) ${MYSQL_TABLE_OPTS}`,
      ],
    },
  },
  {
    version: 2,
    statements: {
      sqlite: [
        `CREATE TABLE IF NOT EXISTS levels (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           author_id INTEGER NOT NULL,
           title TEXT NOT NULL,
           story TEXT NOT NULL,
           spec TEXT NOT NULL,
           status TEXT NOT NULL DEFAULT 'live',
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL)`,
        'CREATE INDEX IF NOT EXISTS levels_status_created ON levels (status, created_at)',
        'CREATE INDEX IF NOT EXISTS levels_author ON levels (author_id)',
        `CREATE TABLE IF NOT EXISTS ratings (
           level_id INTEGER NOT NULL,
           user_id INTEGER NOT NULL,
           stars INTEGER NOT NULL,
           review TEXT,
           created_at INTEGER NOT NULL,
           updated_at INTEGER NOT NULL,
           PRIMARY KEY (level_id, user_id))`,
        'CREATE INDEX IF NOT EXISTS ratings_user ON ratings (user_id)',
        `CREATE TABLE IF NOT EXISTS reports (
           level_id INTEGER NOT NULL,
           user_id INTEGER NOT NULL,
           reason TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           PRIMARY KEY (level_id, user_id))`,
        'CREATE INDEX IF NOT EXISTS reports_user ON reports (user_id)',
        `CREATE TABLE IF NOT EXISTS activity (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           event TEXT NOT NULL,
           level_key TEXT NOT NULL,
           stars INTEGER,
           created_at INTEGER NOT NULL)`,
        'CREATE INDEX IF NOT EXISTS activity_user_time ON activity (user_id, created_at)',
        'CREATE INDEX IF NOT EXISTS activity_level ON activity (level_key, event, user_id)',
      ],
      mysql: [
        `CREATE TABLE IF NOT EXISTS levels (
           id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           author_id BIGINT NOT NULL,
           title VARCHAR(255) NOT NULL,
           story TEXT NOT NULL,
           spec MEDIUMTEXT NOT NULL,
           status VARCHAR(10) ${BIN} NOT NULL DEFAULT 'live',
           created_at BIGINT NOT NULL,
           updated_at BIGINT NOT NULL,
           KEY levels_status_created (status, created_at),
           KEY levels_author (author_id)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS ratings (
           level_id BIGINT NOT NULL,
           user_id BIGINT NOT NULL,
           stars TINYINT NOT NULL,
           review TEXT NULL,
           created_at BIGINT NOT NULL,
           updated_at BIGINT NOT NULL,
           PRIMARY KEY (level_id, user_id),
           KEY ratings_user (user_id)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS reports (
           level_id BIGINT NOT NULL,
           user_id BIGINT NOT NULL,
           reason VARCHAR(200) NOT NULL,
           created_at BIGINT NOT NULL,
           PRIMARY KEY (level_id, user_id),
           KEY reports_user (user_id)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS activity (
           id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           user_id BIGINT NOT NULL,
           event VARCHAR(10) ${BIN} NOT NULL,
           level_key VARCHAR(24) ${BIN} NOT NULL,
           stars TINYINT NULL,
           created_at BIGINT NOT NULL,
           KEY activity_user_time (user_id, created_at),
           KEY activity_level (level_key, event, user_id)) ${MYSQL_TABLE_OPTS}`,
      ],
    },
  },
  {
    version: 3,
    statements: {
      sqlite: [
        `CREATE TABLE IF NOT EXISTS admin_log (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           admin_id INTEGER NOT NULL,
           action TEXT NOT NULL,
           target TEXT NOT NULL,
           detail TEXT NOT NULL,
           created_at INTEGER NOT NULL)`,
        'CREATE INDEX IF NOT EXISTS admin_log_created ON admin_log (created_at)',
        'CREATE INDEX IF NOT EXISTS activity_created ON activity (created_at)',
      ],
      mysql: [
        // admin_id is a plain number (no foreign key): deleting an account never erases the audit trail.
        `CREATE TABLE IF NOT EXISTS admin_log (
           id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           admin_id BIGINT NOT NULL,
           action VARCHAR(40) ${BIN} NOT NULL,
           target VARCHAR(80) ${BIN} NOT NULL,
           detail VARCHAR(500) NOT NULL,
           created_at BIGINT NOT NULL,
           KEY admin_log_created (created_at)) ${MYSQL_TABLE_OPTS}`,
        // MySQL has no CREATE INDEX IF NOT EXISTS: add the index only when it is missing.
        "SET @hydro_sql = (SELECT IF(COUNT(*) = 0, 'ALTER TABLE activity ADD KEY activity_created (created_at)', 'DO 0') FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'activity' AND index_name = 'activity_created')",
        'PREPARE hydro_stmt FROM @hydro_sql',
        'EXECUTE hydro_stmt',
        'DEALLOCATE PREPARE hydro_stmt',
      ],
    },
  },
  {
    version: 4,
    // Reports are kept as history: `level_reports` replaces `reports` (PK level+user). Every statement is safe to run twice.
    statements: {
      sqlite: [
        `CREATE TABLE IF NOT EXISTS level_reports (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           level_id INTEGER NOT NULL,
           user_id INTEGER NOT NULL,
           reason TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           level_title TEXT NOT NULL,
           cleared_at INTEGER,
           cleared_action TEXT,
           cleared_by INTEGER)`,
        'CREATE INDEX IF NOT EXISTS level_reports_level ON level_reports (level_id)',
        'CREATE INDEX IF NOT EXISTS level_reports_user ON level_reports (user_id)',
        'CREATE INDEX IF NOT EXISTS level_reports_cleared ON level_reports (cleared_at)',
        // Recreate the old table empty when it is already gone so the copy and the drop below always succeed.
        `CREATE TABLE IF NOT EXISTS reports (
           level_id INTEGER NOT NULL,
           user_id INTEGER NOT NULL,
           reason TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           PRIMARY KEY (level_id, user_id))`,
        `INSERT INTO level_reports (level_id, user_id, reason, created_at, level_title)
           SELECT r.level_id, r.user_id, r.reason, r.created_at, l.title FROM reports r JOIN levels l ON l.id = r.level_id
           WHERE NOT EXISTS (SELECT 1 FROM level_reports x WHERE x.level_id = r.level_id AND x.user_id = r.user_id AND x.created_at = r.created_at)`,
        'DROP TABLE reports',
      ],
      mysql: [
        `CREATE TABLE IF NOT EXISTS level_reports (
           id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
           level_id BIGINT NOT NULL,
           user_id BIGINT NOT NULL,
           reason VARCHAR(200) NOT NULL,
           created_at BIGINT NOT NULL,
           level_title VARCHAR(255) NOT NULL,
           cleared_at BIGINT NULL,
           cleared_action VARCHAR(10) ${BIN} NULL,
           cleared_by BIGINT NULL,
           KEY level_reports_level (level_id),
           KEY level_reports_user (user_id),
           KEY level_reports_cleared (cleared_at)) ${MYSQL_TABLE_OPTS}`,
        `CREATE TABLE IF NOT EXISTS reports (
           level_id BIGINT NOT NULL,
           user_id BIGINT NOT NULL,
           reason VARCHAR(200) NOT NULL,
           created_at BIGINT NOT NULL,
           PRIMARY KEY (level_id, user_id),
           KEY reports_user (user_id)) ${MYSQL_TABLE_OPTS}`,
        `INSERT INTO level_reports (level_id, user_id, reason, created_at, level_title)
           SELECT r.level_id, r.user_id, r.reason, r.created_at, l.title FROM reports r JOIN levels l ON l.id = r.level_id
           WHERE NOT EXISTS (SELECT 1 FROM level_reports x WHERE x.level_id = r.level_id AND x.user_id = r.user_id AND x.created_at = r.created_at)`,
        'DROP TABLE reports',
      ],
    },
  },
];

/** Applies every migration newer than the recorded schema version. Safe to call on every start. */
export async function migrate(db: Db, migrations: Migration[] = MIGRATIONS, now: number = Date.now()): Promise<number> {
  await db.run('CREATE TABLE IF NOT EXISTS schema_version (version INT NOT NULL PRIMARY KEY, applied_at BIGINT NOT NULL)');
  const rows = await db.all<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_version');
  let current = Number(rows[0]!.v ?? 0);
  for (const m of migrations) {
    if (m.version <= current) continue;
    await db.transaction(async (tx) => {
      for (const stmt of m.statements[db.dialect]) await tx.run(stmt);
      // IGNORE: two instances starting together must not crash on the duplicate row (the DDL above is idempotent).
      await tx.run(`${db.dialect === 'mysql' ? 'INSERT IGNORE' : 'INSERT OR IGNORE'} INTO schema_version (version, applied_at) VALUES (?, ?)`, [m.version, now]);
    });
    current = m.version;
  }
  return current;
}
