'use strict';
/**
 * services/logService.js - سجلات البوتات المستضافة (مع تنقية الأسرار).
 */
const { redact } = require('../utils/logger');

function append(db, instanceId, level, message) {
  const safeLevel = ['info', 'warn', 'error', 'system'].includes(level) ? level : 'info';
  const text = redact(String(message ?? '')).slice(0, 2000);
  if (!text.trim()) return null;
  const result = db.prepare(
    'INSERT INTO bot_logs (instance_id, level, message, created_at) VALUES (?, ?, ?, ?)'
  ).run(Number(instanceId), safeLevel, text, new Date().toISOString());
  return result.lastInsertRowid;
}

function list(db, instanceId, { limit = 15, level = null } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 15));
  if (level) {
    return db.prepare(
      'SELECT * FROM bot_logs WHERE instance_id = ? AND level = ? ORDER BY id DESC LIMIT ?'
    ).all(Number(instanceId), level, safeLimit);
  }
  return db.prepare('SELECT * FROM bot_logs WHERE instance_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(instanceId), safeLimit);
}

function countErrors(db, instanceId, sinceIso) {
  return Number(db.prepare(
    "SELECT COUNT(*) AS c FROM bot_logs WHERE instance_id = ? AND level = 'error' AND created_at >= ?"
  ).get(Number(instanceId), sinceIso).c);
}

/** يحتفظ بآخر N سطر لكل نسخة ويمنع تضخم القاعدة */
function prune(db, instanceId, maxLines = 500) {
  db.prepare(
    'DELETE FROM bot_logs WHERE instance_id = ? AND id NOT IN (SELECT id FROM bot_logs WHERE instance_id = ? ORDER BY id DESC LIMIT ?)'
  ).run(Number(instanceId), Number(instanceId), Number(maxLines));
}

function pruneAll(db, maxLines = 500) {
  const ids = db.prepare('SELECT DISTINCT instance_id FROM bot_logs').all();
  for (const row of ids) prune(db, row.instance_id, maxLines);
}

module.exports = { append, list, countErrors, prune, pruneAll };
