'use strict';
/**
 * اختبارات إنشاء البوتات: الحصص، منع تكرار التوكن، الملكية، والحذف الآمن.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const users = require('../services/userService');
const bots = require('../services/botService');
const { createSecretBox, fingerprint } = require('../utils/crypto');

const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi';

function setup() {
  const db = openDatabase(':memory:', 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '5001', username: 'owner' });
  return { db, user };
}

function createParams(user, overrides = {}) {
  const box = createSecretBox(KEY);
  return {
    userId: user.id,
    templateId: 'python-hosting',
    name: 'بوت اختبار',
    token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN),
    telegramBotId: '777777',
    username: 'test_bot',
    ...overrides,
  };
}

test('إنشاء بوت ينشئ سجلاً ونسخة استضافة', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  const { bot, instance } = bots.createBot(db, createParams(user));
  assert.equal(bot.name, 'بوت اختبار');
  assert.equal(bot.status, 'stopped');
  assert.ok(bot.token_encrypted.startsWith('encv1.'));
  assert.ok(!bot.token_encrypted.includes(TOKEN), 'التوكن مشفّر');
  const row = db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(instance.id);
  assert.equal(row.status, 'created');
  assert.equal(row.memory_limit_mb, 256);
});

test('نفس التوكن لا يُقبل مرتين', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  bots.createBot(db, createParams(user));
  assert.throws(() => bots.createBot(db, createParams(user, { telegramBotId: '888888' })), /مربوط بحساب آخر/);
});

test('نفس بوت تيليجرام لا يُقبل مرتين', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  bots.createBot(db, createParams(user));
  const box = createSecretBox(KEY);
  assert.throws(
    () => bots.createBot(db, createParams(user, { token: TOKEN + 'x', tokenEncrypted: box.encrypt(TOKEN + 'x') })),
    /مربوط بحساب آخر/
  );
});

test('توكن غير مشفر مرفوض', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  assert.throws(() => bots.createBot(db, createParams(user, { tokenEncrypted: '' })), /مشفر/);
});

test('اسم غير صالح مرفوض', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  assert.throws(() => bots.createBot(db, createParams(user, { name: 'x' })), /اسم البوت/);
});

test('قالب غير موجود مرفوض', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  assert.throws(() => bots.createBot(db, createParams(user, { templateId: 'ghost' })), /غير موجود/);
});

test('assertOwner يمنع غير المالك', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  const other = users.ensureUser(db, { telegramId: '5002' });
  const { bot } = bots.createBot(db, createParams(user));
  assert.equal(bots.assertOwner(db, bot.id, user.id).id, bot.id);
  assert.throws(() => bots.assertOwner(db, bot.id, other.id), /ليس ملكك/);
  assert.throws(() => bots.assertOwner(db, 9999, user.id), /غير موجود/);
});

test('الحذف الناعم يحرر التوكن ويحذف النسخة', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  const { bot } = bots.createBot(db, createParams(user));
  bots.softDelete(db, bot.id);
  const after = bots.getById(db, bot.id);
  assert.equal(after.status, 'deleted');
  assert.equal(after.token_encrypted, '');
  assert.equal(after.telegram_bot_id, null);
  assert.equal(db.prepare('SELECT * FROM bot_instances WHERE bot_id = ?').get(bot.id), undefined);
  assert.throws(() => bots.assertOwner(db, bot.id, user.id), /غير موجود/);
});

test('الأسرار تُخزَّن مشفرة وتُقرأ', (t) => {
  const { db, user } = setup();
  t.after(() => db.close());
  const box = createSecretBox(KEY);
  const { bot } = bots.createBot(db, createParams(user));
  bots.setSecret(db, bot.id, 'AI_API_KEY', box.encrypt('sk-test'));
  const secrets = bots.getSecrets(db, bot.id);
  assert.equal(secrets.length, 1);
  assert.equal(box.decrypt(secrets[0].value_encrypted), 'sk-test');
});

test('بصمة التوكن لا تكشف التوكن', () => {
  const fp = fingerprint(TOKEN);
  assert.ok(!fp.includes('AAaa'));
  assert.equal(fp.length, 24);
});
