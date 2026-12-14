'use strict';
/**
 * database/migrations.js - ترحيلات قاعدة البيانات (نسخة تلو الأخرى).
 * كل ترحيل يُطبّق مرة واحدة ويُسجّل في جدول schema_migrations.
 */

const migrations = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        telegram_id TEXT NOT NULL UNIQUE,
        username TEXT,
        first_name TEXT,
        language TEXT NOT NULL DEFAULT 'ar',
        is_banned INTEGER NOT NULL DEFAULT 0 CHECK (is_banned IN (0, 1)),
        settings TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_users_banned ON users (is_banned);

      CREATE TABLE IF NOT EXISTS bot_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        runtime TEXT NOT NULL CHECK (runtime IN ('node', 'python')),
        entry TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT '1.0.0',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        features TEXT NOT NULL DEFAULT '[]',
        commands TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hosting_servers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        driver TEXT NOT NULL CHECK (driver IN ('process', 'docker')),
        max_instances INTEGER NOT NULL DEFAULT 10 CHECK (max_instances > 0),
        max_memory_mb INTEGER NOT NULL DEFAULT 256 CHECK (max_memory_mb >= 64),
        status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline', 'maintenance')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        template_id TEXT NOT NULL REFERENCES bot_templates (id),
        name TEXT NOT NULL,
        username TEXT,
        telegram_bot_id TEXT,
        token_encrypted TEXT NOT NULL,
        token_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft'
          CHECK (status IN ('draft', 'running', 'stopped', 'error', 'deleted')),
        settings TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_bots_user ON bots (user_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_telegram_id ON bots (telegram_bot_id)
        WHERE telegram_bot_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_token_fp ON bots (token_fingerprint);

      CREATE TABLE IF NOT EXISTS bot_instances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id INTEGER NOT NULL UNIQUE REFERENCES bots (id) ON DELETE CASCADE,
        hosting_server_id INTEGER REFERENCES hosting_servers (id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'created'
          CHECK (status IN ('created', 'starting', 'running', 'stopped', 'crashed', 'error')),
        pid INTEGER,
        container_id TEXT,
        memory_limit_mb INTEGER NOT NULL DEFAULT 256 CHECK (memory_limit_mb >= 64),
        cpu_limit REAL NOT NULL DEFAULT 0.5 CHECK (cpu_limit > 0 AND cpu_limit <= 4),
        disk_limit_mb INTEGER NOT NULL DEFAULT 512 CHECK (disk_limit_mb >= 32),
        network_allowed INTEGER NOT NULL DEFAULT 1 CHECK (network_allowed IN (0, 1)),
        restart_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        started_at TEXT,
        stopped_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_instances_status ON bot_instances (status);

      CREATE TABLE IF NOT EXISTS bot_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id INTEGER NOT NULL REFERENCES bot_instances (id) ON DELETE CASCADE,
        level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error', 'system')),
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_logs_instance ON bot_logs (instance_id, id DESC);

      CREATE TABLE IF NOT EXISTS bot_secrets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id INTEGER NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        value_encrypted TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (bot_id, name)
      );

      CREATE TABLE IF NOT EXISTS creation_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        template_id TEXT NOT NULL REFERENCES bot_templates (id),
        bot_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        admin_note TEXT,
        reviewed_by TEXT,
        reviewed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_requests_status ON creation_requests (status, id DESC);

      CREATE TABLE IF NOT EXISTS admin_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        plan TEXT NOT NULL DEFAULT 'free',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'canceled')),
        max_bots INTEGER NOT NULL DEFAULT 1,
        max_memory_mb INTEGER NOT NULL DEFAULT 256,
        started_at TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_active
        ON subscriptions (user_id) WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS sessions (
        chat_id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT,
        action TEXT NOT NULL,
        target TEXT,
        details TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (id DESC);
    `,
  },
  {
    version: 2,
    name: 'instance_health_columns',
    sql: `
      ALTER TABLE bot_instances ADD COLUMN memory_rss_mb REAL NOT NULL DEFAULT 0;
      ALTER TABLE bot_instances ADD COLUMN last_health_check TEXT;
      ALTER TABLE bot_instances ADD COLUMN last_exit_code INTEGER;
    `,
  },
  {
    version: 3,
    name: 'factory_buttons',
    sql: `
      CREATE TABLE IF NOT EXISTS factory_buttons (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        label TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        runtime TEXT NOT NULL CHECK (runtime IN ('python', 'node', 'php')),
        dir TEXT NOT NULL,
        entry_file TEXT NOT NULL,
        needs_token INTEGER NOT NULL DEFAULT 1 CHECK (needs_token IN (0, 1)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_factory_buttons_enabled ON factory_buttons (enabled);
      ALTER TABLE bots ADD COLUMN button_id INTEGER REFERENCES factory_buttons (id) ON DELETE SET NULL;
    `,
  },
  {
    version: 4,
    name: 'factory_buttons_published',
    sql: `
      ALTER TABLE factory_buttons ADD COLUMN published INTEGER NOT NULL DEFAULT 1;
    `,
  },
];

function applyMigrations(conn, log = () => {}) {
  conn.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );`);
  const applied = new Set(conn.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version)));
  let count = 0;
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    const now = new Date().toISOString();
    conn.transaction(() => {
      conn.exec(migration.sql);
      conn.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, now);
    });
    count += 1;
    log(`تم تطبيق الترحيل ${migration.version} - ${migration.name}`);
  }
  return count;
}

module.exports = { migrations, applyMigrations };
