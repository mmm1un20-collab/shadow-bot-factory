'use strict';
/**
 * اختبارات التحقق من التوكن عبر Telegram (بمزود وهمي، بدون شبكة).
 */
const test = require('node:test');
const assert = require('node:assert');
const { validateToken, assertCanLink } = require('../services/tokenService');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');

const TOKEN = '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi';

function mockHttp(responses) {
  let index = 0;
  return async () => {
    const response = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return response;
  };
}

test('توكن صالح يعيد بيانات البوت', async () => {
  const result = await validateToken(TOKEN, {
    httpGet: mockHttp([{ ok: true, status: 200, body: { ok: true, result: { id: 777, username: 'my_bot', first_name: 'My Bot' } } }]),
  });
  assert.equal(result.ok, true);
  assert.equal(result.bot.id, '777');
  assert.equal(result.bot.username, 'my_bot');
});

test('صيغة خاطئة لا تُرسل طلباً أصلاً', async () => {
  let called = false;
  const result = await validateToken('bad-token', { httpGet: async () => { called = true; return { ok: true, status: 200, body: { ok: true } }; } });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_TOKEN');
  assert.equal(called, false);
});

test('401 يعني توكن مرفوض', async () => {
  const result = await validateToken(TOKEN, { httpGet: mockHttp([{ ok: true, status: 401, body: { ok: false } }]) });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_TOKEN');
});

test('خطأ شبكة يُعاد مرة واحدة ثم يظهر كخدمة غير متاحة', async () => {
  let calls = 0;
  const result = await validateToken(TOKEN, {
    httpGet: async () => { calls += 1; return { ok: false, error: 'NETWORK', message: 'ECONNREFUSED' }; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TELEGRAM_UNAVAILABLE');
  assert.equal(calls, 2, 'محاولتان (الأصلية + إعادة محاولة)');
});

test('نجاح بعد فشل شبكة أول يعمل', async () => {
  let calls = 0;
  const result = await validateToken(TOKEN, {
    httpGet: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, error: 'TIMEOUT', message: 'TIMEOUT' };
      return { ok: true, status: 200, body: { ok: true, result: { id: 1, username: 'x' } } };
    },
  });
  assert.equal(result.ok, true);
});

test('منع ربط نفس البوت بحساب آخر', (t) => {
  const db = openDatabase(':memory:', 'auto');
  applyMigrations(db);
  t.after(() => db.close());
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO bot_templates (id, name, description, runtime, entry, created_at, updated_at) VALUES ('t1','ق','و','node','index.js',?,?)").run(ts, ts);
  db.prepare("INSERT INTO users (id, telegram_id, created_at, last_seen_at) VALUES (1,'111',?,?)").run(ts, ts);
  db.prepare("INSERT INTO users (id, telegram_id, created_at, last_seen_at) VALUES (2,'222',?,?)").run(ts, ts);
  db.prepare("INSERT INTO bots (user_id, template_id, name, telegram_bot_id, token_encrypted, token_fingerprint, created_at, updated_at) VALUES (1,'t1','ب','999','e','f',?,?)").run(ts, ts);

  assert.equal(assertCanLink(db, { telegramBotId: '999', userId: 1 }), true);
  assert.throws(() => assertCanLink(db, { telegramBotId: '999', userId: 2 }), /مربوط بحساب آخر/);
  assert.equal(assertCanLink(db, { telegramBotId: '1000', userId: 2 }), true);
});
