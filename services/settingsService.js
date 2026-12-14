'use strict';
/**
 * services/settingsService.js - إعدادات المنصة القابلة للتعديل من لوحة الأدمن.
 */

const DEFAULTS = {
  require_approval: '0',
  maintenance_mode: '0',
  allow_new_bots: '1',
  max_bots_per_user: '2',
  announcement: '',
  platform_name: 'SHADOW BOT FACTORY',
  support_contact: '',
  uploaded_code_enabled: '1',
};

function get(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM admin_settings WHERE key = ?').get(String(key));
  if (row) return row.value;
  if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) return DEFAULTS[key];
  return fallback;
}

function getBool(db, key) {
  return ['1', 'true', 'on', 'yes'].includes(String(get(db, key, '0')).toLowerCase());
}

function getInt(db, key, fallback = 0) {
  const n = parseInt(get(db, key, fallback), 10);
  return Number.isFinite(n) ? n : fallback;
}

function set(db, key, value) {
  db.prepare(
    'INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(String(key), String(value), new Date().toISOString());
  return String(value);
}

function all(db) {
  const rows = db.prepare('SELECT key, value FROM admin_settings').all();
  const map = { ...DEFAULTS };
  for (const row of rows) map[row.key] = row.value;
  return map;
}

module.exports = { DEFAULTS, get, getBool, getInt, set, all };
