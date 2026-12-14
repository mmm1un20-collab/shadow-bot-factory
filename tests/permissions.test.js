'use strict';
/**
 * اختبارات الصلاحيات: الأدمن من الخادم، عزل المستخدمين، ومحدد المعدل.
 */
const test = require('node:test');
const assert = require('node:assert');
const { buildConfig } = require('../config');
const { isAdminId, sanitizeText, isInside, isValidBotToken } = require('../utils/validation');
const { RateLimiter } = require('../utils/rateLimiter');
const { redact } = require('../utils/logger');

const config = buildConfig({ ADMIN_ID: '111111,222222', BOT_TOKEN: '1:x', ENCRYPTION_KEY: 'k'.repeat(20) });

test('الأدمن يُحدد من ADMIN_ID فقط', () => {
  assert.equal(isAdminId(config, '111111'), true);
  assert.equal(isAdminId(config, '222222'), true);
  assert.equal(isAdminId(config, '333333'), false);
  assert.equal(isAdminId(config, ''), false);
  assert.equal(isAdminId(config, null), false);
});

test('تنظيف النصوص يمنع محارف التحكم والطول الزائد', () => {
  assert.equal(sanitizeText('  بوت  جديد ', { min: 2, max: 40 }), 'بوت جديد');
  assert.equal(sanitizeText('a\u0000b', { min: 1, max: 10 }), 'ab');
  assert.equal(sanitizeText('x', { min: 2, max: 40 }), null);
  assert.equal(sanitizeText('x'.repeat(100), { min: 2, max: 40 }), null);
});

test('منع الخروج من المسار', () => {
  assert.equal(isInside('/tmp/base', '/tmp/base/file.txt'), true);
  assert.equal(isInside('/tmp/base', '/tmp/base/../etc/passwd'), false);
  assert.equal(isInside('/tmp/base', '/etc/passwd'), false);
});

test('التحقق من صيغة التوكن', () => {
  assert.equal(isValidBotToken('123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi'), true);
  assert.equal(isValidBotToken('123456789'), false);
  assert.equal(isValidBotToken('abc:def'), false);
  assert.equal(isValidBotToken('123456789:short'), false);
});

test('محدد المعدل يمنع بعد الحد ويسمح بعد النافذة', () => {
  let now = 1000;
  const limiter = new RateLimiter({ limit: 2, windowMs: 1000, clock: () => now });
  assert.equal(limiter.check('u').allowed, true);
  assert.equal(limiter.check('u').allowed, true);
  const blocked = limiter.check('u');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  now += 1500;
  assert.equal(limiter.check('u').allowed, true);
});

test('المستخدمون المختلفون لهم حدود مستقلة', () => {
  const limiter = new RateLimiter({ limit: 1, windowMs: 1000, clock: () => 5000 });
  assert.equal(limiter.check('a').allowed, true);
  assert.equal(limiter.check('a').allowed, false);
  assert.equal(limiter.check('b').allowed, true);
});

test('تنقية السجلات تخفي التوكنات والمفاتيح', () => {
  const text = 'token 123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi and key sk-abcdefghijklmnop123456';
  const safe = redact(text);
  assert.ok(!safe.includes('AAaaBBbb'));
  assert.ok(!safe.includes('sk-abcdefghijklmnop'));
  assert.ok(safe.includes('REDACTED'));
});
