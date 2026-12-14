'use strict';
/**
 * core/templateContext.js - الواجهة المحدودة (facade) التي يحصل عليها القالب.
 *
 * مبادئ العزل:
 *  - القالب لا يحصل على توكن البوت ولا على مفتاح تشفير المنصة.
 *  - كل مرجع (repos) مبني من بيانات هذه النسخة فقط، ويأتي عبر متغيرات بيئة مُمرَّرة من المحرك.
 *  - لا اتصال بقاعدة بيانات المنصة إطلاقاً: القالب يرى قاعدة بيانات نسخته فقط.
 *  - السجلات تُكتب إلى stdout بصيغة JSON ويحفظها المحرك (لا كتابة مباشرة في قاعدة المنصة).
 */
const path = require('path');
const { openDatabase } = require('../database/driver');
const { createSecretBox } = require('../utils/crypto');
const { OwnershipError } = require('../utils/errors');

/** قاعدة بيانات صغيرة خاصة بكل نسخة (docs key/value) بدون SQL حر للقوالب */
function createInstanceDb(file) {
  const conn = openDatabase(file, 'auto');
  conn.exec(`CREATE TABLE IF NOT EXISTS docs (
    collection TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (collection, key)
  )`);
  const stGet = conn.prepare('SELECT value FROM docs WHERE collection = ? AND key = ?');
  const stSet = conn.prepare(
    'INSERT INTO docs (collection, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (collection, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  );
  const stDel = conn.prepare('DELETE FROM docs WHERE collection = ? AND key = ?');
  const stList = conn.prepare('SELECT key, value FROM docs WHERE collection = ? ORDER BY key');
  const stClear = conn.prepare('DELETE FROM docs WHERE collection = ?');

  const parse = (raw) => {
    try { return JSON.parse(raw); } catch (_) { return null; }
  };

  return {
    get(collection, key, fallback = null) {
      const row = stGet.get(String(collection), String(key));
      return row ? parse(row.value) : fallback;
    },
    set(collection, key, value) {
      stSet.run(String(collection), String(key), JSON.stringify(value ?? null), new Date().toISOString());
      return value;
    },
    delete(collection, key) {
      stDel.run(String(collection), String(key));
    },
    list(collection) {
      return stList.all(String(collection)).map((row) => ({ key: row.key, value: parse(row.value) }));
    },
    values(collection) {
      return stList.all(String(collection)).map((row) => parse(row.value));
    },
    clear(collection) {
      stClear.run(String(collection));
    },
    update(collection, key, updater) {
      const current = this.get(collection, key, null);
      const next = updater(current);
      if (next === undefined) return current;
      this.set(collection, key, next);
      return next;
    },
    raw: conn,
    close() {
      conn.close();
    },
  };
}

/**
 * @param {object} params
 * @param {object} params.instanceMeta { id, memoryLimitMb, cpuLimit, diskLimitMb }
 * @param {object} params.botMeta { id, userId, name, username, templateId, ownerTelegramId }
 * @param {object} params.config { publicBaseUrl, limits: { maxUploadMb, ratePerMinute }, uploadedCodeEnabled }
 * @param {object} params.logger
 * @param {string} params.dataDir
 * @param {string} params.instanceKey مفتاح مشتق خاص بهذه النسخة (لا يفتح أسرار المنصة)
 * @param {object} params.secrets أسرار القالب فقط (مثل AI_API_KEY) بعد فكّها في المحرك
 */
function buildTemplateContext({ instanceMeta, botMeta, config, logger, dataDir, instanceKey, secrets = {} }) {
  const instanceId = Number(instanceMeta.id);
  const botId = Number(botMeta.id);
  const userId = Number(botMeta.userId);
  const ownerTelegramId = botMeta.ownerTelegramId ? String(botMeta.ownerTelegramId) : null;
  const instanceDb = createInstanceDb(path.join(dataDir, 'instance.db'));
  const box = createSecretBox(instanceKey);

  // قاعدة بيانات النسخة فقط: لا وصول لقاعدة المنصة
  const instanceSql = {
    get: (sql, ...params) => {
      const row = instanceDb.raw.prepare(String(sql)).get(...params);
      return row === undefined ? null : { ...row };
    },
    all: (sql, ...params) => instanceDb.raw.prepare(String(sql)).all(...params).map((row) => ({ ...row })),
    run: (sql, ...params) => instanceDb.raw.prepare(String(sql)).run(...params),
    exec: (sql) => instanceDb.raw.exec(String(sql)),
    transaction: (fn) => instanceDb.raw.transaction(fn),
  };

  const repos = {
    users: {
      /** يعيد بيانات مالك هذه النسخة فقط؛ أي معرّف آخر يعيد null */
      getById(id) {
        if (Number(id) !== userId) return null;
        return { id: userId, telegramId: ownerTelegramId, username: botMeta.ownerUsername || null, firstName: botMeta.ownerFirstName || null };
      },
      /** يسجّل مستخدمي هذا البوت داخل قاعدة النسخة فقط */
      ensure(profile = {}) {
        const telegramId = String(profile.telegramId || '');
        if (!telegramId) return null;
        const key = `user:${telegramId}`;
        const existing = instanceDb.get('users', key, null);
        const record = {
          telegramId,
          username: profile.username || (existing && existing.username) || null,
          firstName: profile.firstName || (existing && existing.firstName) || null,
          createdAt: (existing && existing.createdAt) || new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
        };
        instanceDb.set('users', key, record);
        return record;
      },
    },
    bots: {
      /** بوت هذه النسخة فقط؛ أي معرّف آخر يعيد null */
      getById(id) {
        if (id !== undefined && id !== null && Number(id) !== botId) return null;
        return { id: botId, userId, templateId: botMeta.templateId, name: botMeta.name, username: botMeta.username };
      },
      assertOwner(telegramId) {
        const isOwner = Boolean(ownerTelegramId && String(ownerTelegramId) === String(telegramId));
        if (!isOwner) {
          throw new OwnershipError('هذا الإجراء متاح لمالك البوت فقط.');
        }
        return true;
      },
      isOwner(telegramId) {
        return Boolean(ownerTelegramId && String(ownerTelegramId) === String(telegramId));
      },
    },
    settings: {
      get(key, fallback = null) {
        return instanceDb.get('settings', String(key), fallback);
      },
      set(key, value) {
        return instanceDb.set('settings', String(key), value);
      },
      all() {
        const map = {};
        for (const row of instanceDb.list('settings')) map[row.key] = row.value;
        return map;
      },
    },
    logs: {
      /** يُكتب السجل كسطر JSON ويجمعه المحرك في قاعدة المنصة */
      append(level, message) {
        const safeLevel = ['info', 'warn', 'error', 'system'].includes(level) ? level : 'info';
        try {
          process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: safeLevel, scope: 'template', msg: String(message).slice(0, 2000) }) + '\n');
        } catch (_) { /* تجاهل */ }
      },
    },
  };

  const ctx = {
    instance: {
      id: instanceId,
      botId,
      userId,
      templateId: botMeta.templateId,
      dataDir,
    },
    logger,
    config: {
      publicBaseUrl: config.publicBaseUrl || '',
      limits: {
        maxUploadMb: Number(config.limits && config.limits.maxUploadMb) || 20,
        ratePerMinute: Number(config.limits && config.limits.ratePerMinute) || 30,
        maxProjectMemoryMb: Number(config.limits && config.limits.maxProjectMemoryMb) || 256,
      },
      uploadedCodeEnabled: config.uploadedCodeEnabled !== false,
    },
    repos,
    db: instanceSql,
    store: instanceDb,
    // أسرار القالب فقط (مثل مفتاح مزود AI) تُفكّ في المحرك وتُمرَّر هنا
    secrets: {
      get(name, fallback = null) {
        const key = String(name);
        return Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : fallback;
      },
      has(name) {
        return Object.prototype.hasOwnProperty.call(secrets, String(name));
      },
    },
    // مفتاح مشتق خاص بالنسخة: لا يمكنه فك أسرار المنصة أو توكنات بوتات أخرى
    crypto: {
      encrypt: (value) => box.encrypt(value),
      decrypt: (value) => box.decrypt(value),
      hash: (value) => require('crypto').createHash('sha256').update(String(value)).digest('hex'),
    },
    platform: {
      instanceDbPath: path.join(dataDir, 'instance.db'),
      startedAt: new Date().toISOString(),
    },
  };

  return { ctx, instanceDb };
}

module.exports = { buildTemplateContext, createInstanceDb };
