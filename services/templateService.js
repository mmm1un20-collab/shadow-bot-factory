'use strict';
/**
 * services/templateService.js - اكتشاف القوالب من مجلد templates/ ومزامنتها مع القاعدة.
 * اسم المجلد يجب أن يساوي id القالب تماماً.
 */
const fs = require('fs');
const path = require('path');

const REQUIRED_FIELDS = ['id', 'name', 'description', 'version'];

function readTemplateMeta(dir) {
  const metaPath = path.join(dir, 'template.json');
  if (!fs.existsSync(metaPath)) return { ok: false, reason: 'template.json غير موجود' };
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch (err) {
    return { ok: false, reason: `template.json غير صالح: ${err.message}` };
  }
  for (const field of REQUIRED_FIELDS) {
    if (!meta[field]) return { ok: false, reason: `الحقل ${field} مفقود في template.json` };
  }
  const folder = path.basename(dir);
  if (meta.id !== folder) {
    return { ok: false, reason: `id القالب (${meta.id}) لا يساوي اسم المجلد (${folder})` };
  }
  const entry = meta.entry || 'index.js';
  if (!fs.existsSync(path.join(dir, entry))) {
    return { ok: false, reason: `ملف الدخول ${entry} غير موجود` };
  }
  if (!['node', 'python'].includes(meta.runtime || 'node')) {
    return { ok: false, reason: `runtime غير مدعوم: ${meta.runtime}` };
  }
  return { ok: true, meta: { ...meta, runtime: meta.runtime || 'node', entry, needsToken: meta.needsToken !== false } };
}

function discoverTemplates(templatesDir) {
  const found = [];
  const rejected = [];
  if (!fs.existsSync(templatesDir)) return { found, rejected };
  const entries = fs.readdirSync(templatesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
  for (const name of entries) {
    const dir = path.join(templatesDir, name);
    const result = readTemplateMeta(dir);
    if (result.ok) found.push({ dir, ...result.meta });
    else rejected.push({ folder: name, reason: result.reason });
  }
  return { found, rejected };
}

function syncTemplates(db, templatesDir, log = () => {}) {
  const { found, rejected } = discoverTemplates(templatesDir);
  const ts = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  for (const meta of found) {
    const existing = db.prepare('SELECT id FROM bot_templates WHERE id = ?').get(meta.id);
    const features = JSON.stringify(meta.features || []);
    const commands = JSON.stringify(meta.commands || []);
    if (existing) {
      db.prepare(
        'UPDATE bot_templates SET name = ?, description = ?, runtime = ?, entry = ?, version = ?, features = ?, commands = ?, updated_at = ? WHERE id = ?'
      ).run(meta.name, meta.description, meta.runtime, meta.entry, String(meta.version), features, commands, ts, meta.id);
      updated += 1;
    } else {
      db.prepare(
        'INSERT INTO bot_templates (id, name, description, runtime, entry, version, enabled, features, commands, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)'
      ).run(meta.id, meta.name, meta.description, meta.runtime, meta.entry, String(meta.version), features, commands, ts, ts);
      inserted += 1;
    }
  }
  for (const bad of rejected) log(`قالب مرفوض (${bad.folder}): ${bad.reason}`);
  return { inserted, updated, rejected, found };
}

/** قالب داخلي: بوت من زر رفعَه الأدمن (ملف الأدمن نفسه هو البوت) */
function ensureBuiltinTemplates(db) {
  const ts = new Date().toISOString();
  const existing = db.prepare('SELECT id FROM bot_templates WHERE id = ?').get('factory-button');
  if (!existing) {
    db.prepare(
      'INSERT INTO bot_templates (id, name, description, runtime, entry, version, enabled, features, commands, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)'
    ).run(
      'factory-button',
      'بوت جاهز (زر من الأدمن)',
      'بوت ينفّذ الملف الذي رفعه الأدمن كزر جاهز، ويستخدم توكن المستخدم نفسه.',
      'node', 'index.js', '1.0.0',
      JSON.stringify(['سلوك جاهز من الأدمن', 'المستخدم يضيف توكنه فقط', 'عزل كامل لكل مستخدم']),
      JSON.stringify([]), ts, ts
    );
  }
  return 'factory-button';
}

function listEnabled(db) {
  return db.prepare('SELECT * FROM bot_templates WHERE enabled = 1 ORDER BY name').all();
}

function listAll(db) {
  return db.prepare('SELECT * FROM bot_templates ORDER BY name').all();
}

function getById(db, id) {
  return db.prepare('SELECT * FROM bot_templates WHERE id = ?').get(String(id)) || null;
}

function setEnabled(db, id, enabled) {
  db.prepare('UPDATE bot_templates SET enabled = ?, updated_at = ? WHERE id = ?')
    .run(enabled ? 1 : 0, new Date().toISOString(), String(id));
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

module.exports = { discoverTemplates, syncTemplates, ensureBuiltinTemplates, listEnabled, listAll, getById, setEnabled, parseJsonArray, readTemplateMeta };
