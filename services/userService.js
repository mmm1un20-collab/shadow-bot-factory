'use strict';
/**
 * services/userService.js - إدارة المستخدمين.
 */
const { appError } = require('../utils/errors');

function nowIso() {
  return new Date().toISOString();
}

function ensureUser(db, profile) {
  const telegramId = String(profile.telegramId ?? '').trim();
  if (!telegramId) throw appError('VALIDATION', 'رقم تيليجرام مطلوب');
  const username = profile.username ? String(profile.username).slice(0, 64) : null;
  const firstName = profile.firstName ? String(profile.firstName).slice(0, 128) : null;
  const ts = nowIso();

  const existing = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  if (existing) {
    db.prepare('UPDATE users SET username = ?, first_name = ?, last_seen_at = ? WHERE id = ?')
      .run(username, firstName, ts, existing.id);
    return { ...existing, username, first_name: firstName, last_seen_at: ts };
  }

  const result = db.prepare(
    'INSERT INTO users (telegram_id, username, first_name, language, is_banned, settings, created_at, last_seen_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)'
  ).run(telegramId, username, firstName, 'ar', '{}', ts, ts);

  db.prepare('INSERT INTO subscriptions (user_id, plan, status, max_bots, max_memory_mb, started_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(result.lastInsertRowid, 'free', 'active', 1, 256, ts);

  return db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
}

function getById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) || null;
}

function getByTelegramId(db, telegramId) {
  return db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(String(telegramId)) || null;
}

function count(db) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM users').get().c);
}

function list(db, { limit = 10, offset = 0, search = '' } = {}) {
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const safeOffset = Math.max(0, Number(offset) || 0);
  if (search) {
    const like = `%${String(search).slice(0, 40)}%`;
    return db.prepare(
      'SELECT * FROM users WHERE telegram_id LIKE ? OR username LIKE ? OR first_name LIKE ? ORDER BY id DESC LIMIT ? OFFSET ?'
    ).all(like, like, like, safeLimit, safeOffset);
  }
  return db.prepare('SELECT * FROM users ORDER BY id DESC LIMIT ? OFFSET ?').all(safeLimit, safeOffset);
}

function setBanned(db, userId, banned) {
  const user = getById(db, userId);
  if (!user) throw appError('NOT_FOUND', 'المستخدم غير موجود');
  db.prepare('UPDATE users SET is_banned = ? WHERE id = ?').run(banned ? 1 : 0, user.id);
  return { ...user, is_banned: banned ? 1 : 0 };
}

function updateSettings(db, userId, patch) {
  const user = getById(db, userId);
  if (!user) throw appError('NOT_FOUND', 'المستخدم غير موجود');
  let current = {};
  try { current = JSON.parse(user.settings || '{}'); } catch (_) { current = {}; }
  const next = { ...current, ...patch };
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(next), user.id);
  return next;
}

function getSettings(user) {
  try {
    return JSON.parse((user && user.settings) || '{}');
  } catch (_) {
    return {};
  }
}

/** الحد الأقصى للبوتات: من الاشتراك النشط أو الإعداد العام */
function maxBotsFor(db, userId, fallback) {
  const sub = db.prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1"
  ).get(Number(userId));
  if (sub && Number(sub.max_bots) > 0) return Number(sub.max_bots);
  return Number(fallback) || 1;
}

module.exports = { ensureUser, getById, getByTelegramId, count, list, setBanned, updateSettings, getSettings, maxBotsFor };
