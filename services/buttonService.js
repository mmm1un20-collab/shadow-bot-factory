'use strict';
/**
 * services/buttonService.js - أزرار البوتات الجاهزة: الأدمن يرفع الملف ويسمّي الزر،
 * والمستخدم يضغط الزر ويضيف توكنه فقط.
 */
const fs = require('node:fs');
const path = require('node:path');
const { appError } = require('../utils/errors');

function nowIso() {
  return new Date().toISOString();
}

function create(db, { label, description = '', runtime, dir, entryFile, needsToken = true, createdBy = null, published = true }) {
  if (!['python', 'node', 'php'].includes(runtime)) throw appError('VALIDATION', 'نوع الملف غير مدعوم.');
  if (!fs.existsSync(path.join(dir, entryFile))) throw appError('VALIDATION', 'ملف التشغيل غير موجود.');
  const result = db.prepare(
    `INSERT INTO factory_buttons (label, description, runtime, dir, entry_file, needs_token, enabled, published, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
  ).run(String(label).slice(0, 60), String(description).slice(0, 200), runtime, dir, entryFile, needsToken ? 1 : 0, published ? 1 : 0, createdBy ? String(createdBy) : null, nowIso(), nowIso());
  return getById(db, result.lastInsertRowid);
}

function getById(db, id) {
  return db.prepare('SELECT * FROM factory_buttons WHERE id = ?').get(Number(id)) || null;
}

function listEnabled(db) {
  return db.prepare('SELECT * FROM factory_buttons WHERE enabled = 1 AND published = 1 ORDER BY id DESC').all();
}

/** أزرار ظاهرة للمستخدمين فقط (لا تشمل الأكواد الخاصة التي رفعها المستخدمون) */
function listPublished(db) {
  return listEnabled(db);
}

function listAll(db) {
  return db.prepare('SELECT * FROM factory_buttons ORDER BY id DESC').all();
}

function countEnabled(db) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM factory_buttons WHERE enabled = 1').get().c);
}

function setEnabled(db, id, enabled) {
  db.prepare('UPDATE factory_buttons SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nowIso(), Number(id));
  return getById(db, id);
}

function remove(db, id) {
  const button = getById(db, id);
  if (!button) throw appError('NOT_FOUND', 'الزر غير موجود.');
  db.prepare('DELETE FROM factory_buttons WHERE id = ?').run(Number(id));
  try { fs.rmSync(button.dir, { recursive: true, force: true }); } catch (_) { /* تجاهل */ }
  return true;
}

/** نوع الملف من الامتداد (وللـ zip يُحدَّد بعد الفك) */
function runtimeOfFile(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.py') return 'python';
  if (['.js', '.cjs', '.mjs'].includes(ext)) return 'node';
  if (ext === '.php') return 'php';
  if (ext === '.zip') return 'zip';
  return null;
}

module.exports = { listPublished, create, getById, listEnabled, listAll, countEnabled, setEnabled, remove, runtimeOfFile };
