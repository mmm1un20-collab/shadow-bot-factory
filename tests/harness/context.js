'use strict';
/**
 * tests/harness/context.js - يبني كائن ctx كاملاً حسب عقد القوالب، بدون شبكة وبدون توكن.
 *
 *   const ctx = createTestContext();
 *   // ctx = { instance, logger, config, db, store, repos, crypto }
 *
 * كل repos مربوطة بالنسخة: أي محاولة وصول لنسخة أو مستخدم آخر ترمي OwnershipError.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDatabase } = require('../../database/driver');
const { OwnershipError } = require('../../utils/errors');
const fixtures = require('./fixtures');

const SILENT_LOGGER = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child() { return SILENT_LOGGER; },
};

function createTestContext(overrides = {}) {
  const instance = { ...fixtures.INSTANCE, ...(overrides.instance || {}) };
  const bot = { ...fixtures.BOT, ...(overrides.bot || {}) };
  const owner = { ...fixtures.OWNER, ...(overrides.owner || {}) };

  const dataDir = overrides.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ctx-'));
  fs.mkdirSync(dataDir, { recursive: true });

  const db = openDatabase(overrides.dbPath || ':memory:', 'auto');
  const settingsMap = new Map();
  const logs = [];

  const repos = {
    users: {
      getById(id) {
        if (Number(id) !== Number(owner.id)) throw new OwnershipError('لا يمكن الوصول لمستخدم آخر');
        return { id: owner.id, telegramId: owner.telegramId, username: owner.username, firstName: owner.firstName };
      },
      ensure(profile = {}) {
        if (!profile.telegramId) return null;
        return {
          telegramId: String(profile.telegramId),
          username: profile.username || null,
          firstName: profile.firstName || null,
        };
      },
    },
    bots: {
      getById(id) {
        if (id !== undefined && id !== null && Number(id) !== Number(bot.id)) {
          throw new OwnershipError('لا يمكن الوصول لبوت آخر');
        }
        return { ...bot };
      },
      assertOwner(telegramId) {
        if (String(telegramId) !== String(owner.telegramId)) throw new OwnershipError('هذا الإجراء لمالك البوت فقط');
        return true;
      },
      isOwner(telegramId) {
        return String(telegramId) === String(owner.telegramId);
      },
    },
    settings: {
      get(key, fallback = null) {
        return settingsMap.has(key) ? settingsMap.get(key) : fallback;
      },
      set(key, value) {
        settingsMap.set(key, value);
        return value;
      },
      all() {
        return Object.fromEntries(settingsMap.entries());
      },
    },
    logs: {
      append(level, message) {
        logs.push({ level, message: String(message) });
        return logs.length;
      },
    },
  };

  const store = {
    get(collection, key, fallback = null) {
      const row = db.prepare('SELECT value FROM docs WHERE collection = ? AND key = ?').get(String(collection), String(key));
      return row ? JSON.parse(row.value) : fallback;
    },
    set(collection, key, value) {
      db.prepare(
        'INSERT INTO docs (collection, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (collection, key) DO UPDATE SET value = excluded.value'
      ).run(String(collection), String(key), JSON.stringify(value ?? null), new Date().toISOString());
      return value;
    },
    delete(collection, key) {
      db.prepare('DELETE FROM docs WHERE collection = ? AND key = ?').run(String(collection), String(key));
    },
    list(collection) {
      return db.prepare('SELECT key, value FROM docs WHERE collection = ?').all(String(collection))
        .map((row) => ({ key: row.key, value: JSON.parse(row.value) }));
    },
    values(collection) {
      return this.list(collection).map((row) => row.value);
    },
    clear(collection) {
      db.prepare('DELETE FROM docs WHERE collection = ?').run(String(collection));
    },
  };

  db.exec(`CREATE TABLE IF NOT EXISTS docs (
    collection TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (collection, key)
  )`);

  const ctx = {
    instance: { ...instance, dataDir },
    logger: overrides.logger || SILENT_LOGGER,
    config: { ...fixtures.PLATFORM_CONFIG, ...(overrides.config || {}) },
    db: {
      get: (sql, ...params) => {
        const row = db.prepare(String(sql)).get(...params);
        return row === undefined ? null : { ...row };
      },
      all: (sql, ...params) => db.prepare(String(sql)).all(...params).map((row) => ({ ...row })),
      run: (sql, ...params) => db.prepare(String(sql)).run(...params),
      exec: (sql) => db.exec(String(sql)),
    },
    store,
    repos,
    secrets: {
      get(name, fallback = null) {
        const map = overrides.secrets || {};
        return Object.prototype.hasOwnProperty.call(map, String(name)) ? map[String(name)] : fallback;
      },
      has(name) {
        return Object.prototype.hasOwnProperty.call(overrides.secrets || {}, String(name));
      },
    },
    crypto: {
      encrypt: (value) => `test:${Buffer.from(String(value)).toString('base64')}`,
      decrypt: (value) => Buffer.from(String(value).replace(/^test:/, ''), 'base64').toString('utf8'),
      hash: (value) => require('crypto').createHash('sha256').update(String(value)).digest('hex'),
    },
    // أدوات للاختبار
    __testOverrides: overrides.hostOverrides || null,
    __settings: settingsMap,
    __logs: logs,
    __db: db,
    __cleanup: () => {
      try { db.close(); } catch (_) { /* تجاهل */ }
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) { /* تجاهل */ }
    },
  };

  return ctx;
}

module.exports = { createTestContext, SILENT_LOGGER, fixtures };
