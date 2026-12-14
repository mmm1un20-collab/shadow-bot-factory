'use strict';
/**
 * اختبارات المستخدمين والاشتراكات.
 */
const test = require('node:test');
const assert = require('node:assert');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const users = require('../services/userService');

function freshDb() {
  const db = openDatabase(':memory:', 'auto');
  applyMigrations(db);
  return db;
}

test('إنشاء مستخدم جديد مع اشتراك افتراضي', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const user = users.ensureUser(db, { telegramId: '1001', username: 'a', firstName: 'أحمد' });
  assert.equal(user.telegram_id, '1001');
  assert.equal(user.is_banned, 0);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(user.id);
  assert.equal(sub.plan, 'free');
  assert.equal(sub.status, 'active');
});

test('إعادة التسجيل تحدّث البيانات ولا تكرر المستخدم', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  users.ensureUser(db, { telegramId: '1001', username: 'old', firstName: 'أ' });
  users.ensureUser(db, { telegramId: '1001', username: 'new', firstName: 'ب' });
  assert.equal(users.count(db), 1);
  const user = users.getByTelegramId(db, '1001');
  assert.equal(user.username, 'new');
});

test('الحظر وإلغاء الحظر', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const user = users.ensureUser(db, { telegramId: '1002' });
  users.setBanned(db, user.id, true);
  assert.equal(users.getById(db, user.id).is_banned, 1);
  users.setBanned(db, user.id, false);
  assert.equal(users.getById(db, user.id).is_banned, 0);
});

test('حد البوتات يأتي من الاشتراك', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const user = users.ensureUser(db, { telegramId: '1003' });
  assert.equal(users.maxBotsFor(db, user.id, 2), 1);
  db.prepare('UPDATE subscriptions SET max_bots = 5 WHERE user_id = ?').run(user.id);
  assert.equal(users.maxBotsFor(db, user.id, 2), 5);
});

test('إعدادات المستخدم تُحفظ كـ JSON', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const user = users.ensureUser(db, { telegramId: '1004' });
  users.updateSettings(db, user.id, { notifications: false });
  const updated = users.getById(db, user.id);
  assert.deepEqual(users.getSettings(updated), { notifications: false });
});

test('ترقيم الصفحات محدود', (t) => {
  const db = freshDb();
  t.after(() => db.close());
  for (let i = 0; i < 15; i += 1) users.ensureUser(db, { telegramId: String(2000 + i) });
  assert.equal(users.list(db, { limit: 100 }).length, 15);
  assert.equal(users.list(db, { limit: 5 }).length, 5);
  assert.equal(users.list(db, { limit: 5, offset: 5 }).length, 5);
});
