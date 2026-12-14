'use strict';
/**
 * services/auditService.js - سجل إجراءات الأدمن (للتدقيق).
 */

function record(db, { actor = null, action, target = null, details = null }) {
  db.prepare('INSERT INTO audit_log (actor, action, target, details, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(actor === null ? null : String(actor), String(action), target === null ? null : String(target),
      details === null ? null : (typeof details === 'string' ? details : JSON.stringify(details)),
      new Date().toISOString());
}

function list(db, limit = 20) {
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(Math.min(100, Math.max(1, Number(limit) || 20)));
}

module.exports = { record, list };
