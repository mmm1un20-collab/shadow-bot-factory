'use strict';
/**
 * services/botService.js - إنشاء وإدارة البوتات مع التحقق من الملكية والحصص.
 */
const { appError, AppError } = require('../utils/errors');
const { fingerprint } = require('../utils/crypto');
const { sanitizeText, looksLikeName } = require('../utils/validation');

function nowIso() {
  return new Date().toISOString();
}

function getById(db, id) {
  return db.prepare('SELECT * FROM bots WHERE id = ?').get(Number(id)) || null;
}

function getInstance(db, botId) {
  return db.prepare('SELECT * FROM bot_instances WHERE bot_id = ?').get(Number(botId)) || null;
}

function listByUser(db, userId) {
  return db.prepare(
    `SELECT b.*, i.id AS instance_id, i.status AS instance_status, i.memory_rss_mb
       FROM bots b LEFT JOIN bot_instances i ON i.bot_id = b.id
      WHERE b.user_id = ? AND b.status != 'deleted'
      ORDER BY b.id DESC`
  ).all(Number(userId));
}

function countByUser(db, userId) {
  return Number(db.prepare("SELECT COUNT(*) AS c FROM bots WHERE user_id = ? AND status != 'deleted'").get(Number(userId)).c);
}

function listAll(db, { limit = 10, offset = 0, status = null } = {}) {
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const safeOffset = Math.max(0, Number(offset) || 0);
  if (status) {
    return db.prepare(
      `SELECT b.*, i.status AS instance_status, u.telegram_id AS owner_telegram_id
         FROM bots b LEFT JOIN bot_instances i ON i.bot_id = b.id JOIN users u ON u.id = b.user_id
        WHERE b.status = ? ORDER BY b.id DESC LIMIT ? OFFSET ?`
    ).all(status, safeLimit, safeOffset);
  }
  return db.prepare(
    `SELECT b.*, i.status AS instance_status, u.telegram_id AS owner_telegram_id
       FROM bots b LEFT JOIN bot_instances i ON i.bot_id = b.id JOIN users u ON u.id = b.user_id
      WHERE b.status != 'deleted' ORDER BY b.id DESC LIMIT ? OFFSET ?`
  ).all(safeLimit, safeOffset);
}

function countAll(db, { status = null } = {}) {
  if (status) {
    return Number(db.prepare('SELECT COUNT(*) AS c FROM bots WHERE status = ?').get(status).c);
  }
  return Number(db.prepare("SELECT COUNT(*) AS c FROM bots WHERE status != 'deleted'").get().c);
}

/** تحقق الملكية - يُستخدم في كل عملية على البوت */
function assertOwner(db, botId, userId) {
  const bot = getById(db, botId);
  if (!bot || bot.status === 'deleted') throw appError('NOT_FOUND', 'البوت غير موجود.');
  if (Number(bot.user_id) !== Number(userId)) {
    throw new AppError('FORBIDDEN', 'هذا البوت ليس ملكك.');
  }
  return bot;
}

function validateNewBotInput({ name, templateId }) {
  const cleanName = sanitizeText(name, { min: 2, max: 40 });
  if (!cleanName || !looksLikeName(cleanName)) {
    throw appError('VALIDATION', 'اسم البوت يجب أن يكون بين حرفين و40 حرفاً ويحتوي حروفاً.');
  }
  if (!templateId) throw appError('VALIDATION', 'اختر نوع البوت أولاً.');
  return { name: cleanName, templateId: String(templateId) };
}

/**
 * ينشئ سجل بوت + نسخة استضافة داخل معاملة واحدة.
 * لا يحفظ التوكن نصاً صريحاً أبداً.
 */
function createBot(db, params) {
  const {
    userId,
    templateId,
    name,
    token,
    tokenEncrypted,
    telegramBotId,
    username,
    settings = {},
    memoryLimitMb = 256,
    cpuLimit = 0.5,
    diskLimitMb = 512,
    hostingServerId = null,
  } = params;

  if (!tokenEncrypted) throw appError('VALIDATION', 'التوكن غير مشفر - رفض الحفظ.');
  if (!telegramBotId) throw appError('VALIDATION', 'معرّف البوت غير معروف - تحقق من التوكن أولاً.');
  const { name: cleanName, templateId: cleanTemplate } = validateNewBotInput({ name, templateId });

  const template = db.prepare('SELECT * FROM bot_templates WHERE id = ?').get(cleanTemplate);
  if (!template) throw appError('NOT_FOUND', 'قالب البوت غير موجود.');
  if (!template.enabled) throw appError('FORBIDDEN', 'هذا القالب معطّل حالياً.');

  const fp = fingerprint(token);
  const existingByToken = db.prepare('SELECT id, user_id FROM bots WHERE token_fingerprint = ?').get(fp);
  if (existingByToken) {
    throw new AppError('TOKEN_IN_USE', 'هذا البوت مربوط بحساب آخر في المنصة بالفعل.');
  }
  const existingByBotId = db.prepare('SELECT id, user_id FROM bots WHERE telegram_bot_id = ?').get(String(telegramBotId));
  if (existingByBotId) {
    throw new AppError('TOKEN_IN_USE', 'هذا البوت مربوط بحساب آخر في المنصة بالفعل.');
  }

  const ts = nowIso();
  // سقف الموارد: لا تُقبل قيم من المستدعي تتجاوز حدود المنصة
  const memory = Math.min(Math.max(Number(memoryLimitMb) || 256, 64), 2048);
  const cpu = Math.min(Math.max(Number(cpuLimit) || 0.5, 0.1), 4);
  const disk = Math.min(Math.max(Number(diskLimitMb) || 512, 32), 8192);

  return db.transaction(() => {
    const botResult = db.prepare(
      `INSERT INTO bots (user_id, template_id, name, username, telegram_bot_id, token_encrypted, token_fingerprint, status, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?, ?)`
    ).run(Number(userId), cleanTemplate, cleanName, username || null, String(telegramBotId), tokenEncrypted, fp, JSON.stringify(settings), ts, ts);

    const botId = botResult.lastInsertRowid;
    const instanceResult = db.prepare(
      `INSERT INTO bot_instances (bot_id, hosting_server_id, status, memory_limit_mb, cpu_limit, disk_limit_mb, network_allowed, restart_count, created_at, updated_at)
       VALUES (?, ?, 'created', ?, ?, ?, 1, 0, ?, ?)`
    ).run(botId, hostingServerId, memory, cpu, disk, ts, ts);

    return { bot: getById(db, botId), instance: { id: instanceResult.lastInsertRowid } };
  });
}

function setStatus(db, botId, status) {
  db.prepare('UPDATE bots SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), Number(botId));
}

function updateSettings(db, botId, patch) {
  const bot = getById(db, botId);
  if (!bot) throw appError('NOT_FOUND', 'البوت غير موجود.');
  let current = {};
  try { current = JSON.parse(bot.settings || '{}'); } catch (_) { current = {}; }
  const next = { ...current, ...patch };
  db.prepare('UPDATE bots SET settings = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), nowIso(), bot.id);
  return next;
}

function getSettings(bot) {
  try { return JSON.parse((bot && bot.settings) || '{}'); } catch (_) { return {}; }
}

/** حذف ناعم: يحفظ السجل للتدقيق ويحرر التوكن */
function softDelete(db, botId) {
  const bot = getById(db, botId);
  if (!bot) throw appError('NOT_FOUND', 'البوت غير موجود.');
  const ts = nowIso();
  db.transaction(() => {
    // بصمة مميزة بدل بصمة التوكن الحقيقية: تحرير التوكن لإعادة الاستخدام مع بقاء سجل التدقيق
    db.prepare("UPDATE bots SET status = 'deleted', token_encrypted = '', telegram_bot_id = NULL, token_fingerprint = ?, updated_at = ? WHERE id = ?")
      .run(`deleted:${bot.id}:${Date.now()}`, ts, bot.id);
    db.prepare('DELETE FROM bot_instances WHERE bot_id = ?').run(bot.id);
    db.prepare('DELETE FROM bot_secrets WHERE bot_id = ?').run(bot.id);
  });
  return true;
}

function setSecret(db, botId, name, valueEncrypted) {
  db.prepare(
    `INSERT INTO bot_secrets (bot_id, name, value_encrypted, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (bot_id, name) DO UPDATE SET value_encrypted = excluded.value_encrypted`
  ).run(Number(botId), String(name), String(valueEncrypted), nowIso());
}

function getSecrets(db, botId) {
  return db.prepare('SELECT name, value_encrypted FROM bot_secrets WHERE bot_id = ?').all(Number(botId));
}

module.exports = {
  getById,
  getInstance,
  listByUser,
  countByUser,
  listAll,
  countAll,
  assertOwner,
  createBot,
  setStatus,
  updateSettings,
  getSettings,
  softDelete,
  setSecret,
  getSecrets,
  validateNewBotInput,
};
