'use strict';
/**
 * اختبارات قاعدة البيانات: الترحيلات، الجداول المطلوبة، القيود، والمفاتيح الخارجية.
 */
const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');

const REQUIRED_TABLES = [
  'users', 'bots', 'bot_templates', 'bot_instances', 'hosting_servers',
  'bot_logs', 'creation_requests', 'admin_settings', 'subscriptions',
];

function freshDb() {
  const db = openDatabase(':memory:', 'auto');
  applyMigrations(db);
  return db;
}

test('يطبق الترحيلات وينشئ الجداول المطلوبة', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  for (const table of REQUIRED_TABLES) {
    assert.ok(tables.includes(table), `الجدول ${table} موجود`);
  }
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
  assert.ok(versions.length >= 1);
});

test('الترحيلات آمنة عند التكرار', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const applied = applyMigrations(db);
  assert.equal(applied, 0, 'لا ترحيلات جديدة عند إعادة التشغيل');
});

test('المفاتيح الخارجية تعمل', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  assert.throws(() => {
    db.prepare("INSERT INTO bots (user_id, template_id, name, token_encrypted, token_fingerprint, created_at, updated_at) VALUES (999, 'x', 'n', 'e', 'f', 't', 't')").run();
  });
});

test('منع تكرار التوكن والبوت لتيليجرام', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO bot_templates (id, name, description, runtime, entry, created_at, updated_at) VALUES ('t1','ق','و','node','index.js',?,?)").run(ts, ts);
  db.prepare("INSERT INTO users (telegram_id, created_at, last_seen_at) VALUES ('1',?,?)").run(ts, ts);
  const insert = () => db.prepare(
    "INSERT INTO bots (user_id, template_id, name, telegram_bot_id, token_encrypted, token_fingerprint, created_at, updated_at) VALUES (1,'t1','بوت','55','enc','fp1',?,?)"
  ).run(ts, ts);
  insert();
  assert.throws(insert, /UNIQUE|constraint/i);
});

test('نسخة واحدة فقط لكل بوت (منع تشغيل نسختين)', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO bot_templates (id, name, description, runtime, entry, created_at, updated_at) VALUES ('t1','ق','و','node','index.js',?,?)").run(ts, ts);
  db.prepare("INSERT INTO users (telegram_id, created_at, last_seen_at) VALUES ('1',?,?)").run(ts, ts);
  db.prepare("INSERT INTO bots (id, user_id, template_id, name, token_encrypted, token_fingerprint, created_at, updated_at) VALUES (5,1,'t1','ب','e','f',?,?)").run(ts, ts);
  db.prepare("INSERT INTO bot_instances (bot_id, created_at, updated_at) VALUES (5,?,?)").run(ts, ts);
  assert.throws(() => db.prepare("INSERT INTO bot_instances (bot_id, created_at, updated_at) VALUES (5,?,?)").run(ts, ts), /UNIQUE|constraint/i);
});

test('حالة النسخة مقيدة بقيم معروفة', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO bot_templates (id, name, description, runtime, entry, created_at, updated_at) VALUES ('t1','ق','و','node','index.js',?,?)").run(ts, ts);
  db.prepare("INSERT INTO users (telegram_id, created_at, last_seen_at) VALUES ('1',?,?)").run(ts, ts);
  db.prepare("INSERT INTO bots (id, user_id, template_id, name, token_encrypted, token_fingerprint, created_at, updated_at) VALUES (7,1,'t1','ب','e','f',?,?)").run(ts, ts);
  assert.throws(() => db.prepare("INSERT INTO bot_instances (bot_id, status, created_at, updated_at) VALUES (7,'weird',?,?)").run(ts, ts));
});
