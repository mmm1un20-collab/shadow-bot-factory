'use strict';
/**
 * services/backupService.js - نسخ احتياطي واستعادة لقاعدة البيانات.
 * النسخ عبر VACUUM INTO (لقطة متسقة بدون إيقاف الخدمة).
 */
const fs = require('fs');
const path = require('path');
const { openDatabase } = require('../database/driver');
const { AppError } = require('../utils/errors');

const BACKUP_RE = /^shadow-\d{8}-\d{6}\.db$/;
const RESTORE_TABLES = [
  'users',
  'bot_templates',
  'hosting_servers',
  'bots',
  'bot_instances',
  'bot_secrets',
  'creation_requests',
  'admin_settings',
  'subscriptions',
  'sessions',
];

function timestampName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `shadow-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.db`;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function create(db, backupsDir, databasePath) {
  if (!databasePath || databasePath === ':memory:') {
    throw new AppError('INTERNAL', 'لا يمكن أخذ نسخة احتياطية لقاعدة بيانات في الذاكرة.');
  }
  ensureDir(backupsDir);
  const name = timestampName();
  const target = path.join(backupsDir, name);
  // المسار مبني داخلياً وليس مدخلاً من المستخدم
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  const stat = fs.statSync(target);
  return { name, path: target, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
}

function list(backupsDir) {
  if (!fs.existsSync(backupsDir)) return [];
  return fs.readdirSync(backupsDir)
    .filter((name) => BACKUP_RE.test(name))
    .map((name) => {
      const full = path.join(backupsDir, name);
      const stat = fs.statSync(full);
      return { name, path: full, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

function resolveBackup(backupsDir, name) {
  if (!BACKUP_RE.test(String(name))) throw new AppError('VALIDATION', 'اسم ملف النسخة غير صالح.');
  const full = path.join(backupsDir, name);
  if (!fs.existsSync(full)) throw new AppError('NOT_FOUND', 'ملف النسخة الاحتياطية غير موجود.');
  return full;
}

/**
 * يستعيد محتوى النسخة داخل قاعدة البيانات الحالية.
 * تُمسح الجداول المستعادة ثم تُملأ من النسخة داخل معاملة واحدة.
 */
const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** أعمدة الجدول في قاعدة الوجهة (وليس في النسخة) — لمنع حقن SQL عبر أسماء أعمدة مزروعة */
function destinationColumns(db, table) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows.map((row) => row.name).filter((name) => SAFE_IDENTIFIER.test(name));
}

function restore(db, backupsDir, name, log = () => {}) {
  const full = resolveBackup(backupsDir, name);
  const source = openDatabase(full, 'auto');
  try {
    const tables = source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const table of RESTORE_TABLES) {
      if (!tables.includes(table)) {
        throw new AppError('VALIDATION', `النسخة الاحتياطية لا تحتوي جدول ${table}.`);
      }
    }
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.transaction(() => {
        for (const table of RESTORE_TABLES) {
          const allowed = destinationColumns(db, table);
          if (!allowed.length) throw new AppError('VALIDATION', `تعذر قراءة أعمدة الجدول ${table}.`);
          const rows = source.prepare(`SELECT * FROM ${table}`).all();
          db.prepare(`DELETE FROM ${table}`).run();
          const statement = db.prepare(
            `INSERT INTO ${table} (${allowed.join(', ')}) VALUES (${allowed.map(() => '?').join(', ')})`
          );
          for (const row of rows) {
            // نأخذ فقط الأعمدة المعروفة في قاعدة الوجهة، ونتجاهل أي عمود غريب في النسخة
            statement.run(...allowed.map((column) => (Object.prototype.hasOwnProperty.call(row, column) ? row[column] : null)));
          }
          log(`تم استعادة ${rows.length} سجلاً من ${table}`);
        }
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    return { restored: true, violations: violations.length };
  } finally {
    source.close();
  }
}

module.exports = { create, list, restore, resolveBackup, timestampName, BACKUP_RE };
