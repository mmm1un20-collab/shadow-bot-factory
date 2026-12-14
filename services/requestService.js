'use strict';
/**
 * services/requestService.js - طلبات إنشاء البوتات (عند تفعيل موافقة الأدمن).
 */

function create(db, { userId, templateId, botName }) {
  const result = db.prepare(
    'INSERT INTO creation_requests (user_id, template_id, bot_name, status, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(Number(userId), String(templateId), String(botName), 'pending', new Date().toISOString());
  return db.prepare('SELECT * FROM creation_requests WHERE id = ?').get(result.lastInsertRowid);
}

function listPending(db, limit = 10) {
  return db.prepare(
    `SELECT r.*, u.telegram_id AS owner_telegram_id, u.username AS owner_username, t.name AS template_name
       FROM creation_requests r JOIN users u ON u.id = r.user_id JOIN bot_templates t ON t.id = r.template_id
      WHERE r.status = 'pending' ORDER BY r.id ASC LIMIT ?`
  ).all(Math.min(50, Math.max(1, Number(limit) || 10)));
}

function countPending(db) {
  return Number(db.prepare("SELECT COUNT(*) AS c FROM creation_requests WHERE status = 'pending'").get().c);
}

function getById(db, id) {
  return db.prepare('SELECT * FROM creation_requests WHERE id = ?').get(Number(id)) || null;
}

function markReviewed(db, id, status, reviewedBy, note = null) {
  db.prepare('UPDATE creation_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, admin_note = ? WHERE id = ?')
    .run(status, String(reviewedBy), new Date().toISOString(), note, Number(id));
  return getById(db, id);
}

module.exports = { create, listPending, countPending, getById, markReviewed };
