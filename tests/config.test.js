'use strict';
/**
 * اختبارات الإعدادات: القيم الافتراضية، التحقق، ورسائل الأخطاء العربية.
 */
const test = require('node:test');
const assert = require('node:assert');
const { buildConfig, validateConfig } = require('../config');

const VALID_ENV = {
  BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
  ADMIN_ID: '123456789',
  ENCRYPTION_KEY: 'a-very-long-random-encryption-key-32ch',
};

test('يقرأ الإعدادات الأساسية من البيئة', () => {
  const config = buildConfig({ ...VALID_ENV, DATABASE_PATH: 'data/test.db' });
  assert.equal(config.botToken, VALID_ENV.BOT_TOKEN);
  assert.equal(config.adminId, '123456789');
  assert.equal(config.maxBotsPerUser, 2);
  assert.equal(config.defaultMemoryMb, 256);
  assert.ok(config.databasePath.endsWith('data/test.db'));
});

test('يقبل أكثر من أدمن مفصولين بفاصلة', () => {
  const config = buildConfig({ ...VALID_ENV, ADMIN_ID: '111111,222222' });
  assert.deepEqual(config.adminIds, ['111111', '222222']);
});

test('إعدادات صحيحة لا تعطي أخطاء', () => {
  const config = buildConfig({ ...VALID_ENV, DATABASE_PATH: ':memory:' });
  assert.deepEqual(validateConfig(config), []);
});

test('توكن مفقود أو غير صالح يظهر كخطأ واضح', () => {
  const missing = validateConfig(buildConfig({ ADMIN_ID: '1', ENCRYPTION_KEY: VALID_ENV.ENCRYPTION_KEY }));
  assert.ok(missing.some((e) => e.includes('BOT_TOKEN')));
  const invalid = validateConfig(buildConfig({ ...VALID_ENV, BOT_TOKEN: 'not-a-token' }));
  assert.ok(invalid.some((e) => e.includes('BOT_TOKEN') && e.includes('صالح')));
});

test('ADMIN_ID مطلوب ويجب أن يكون رقماً', () => {
  const errors = validateConfig(buildConfig({ ...VALID_ENV, ADMIN_ID: '@admin' }));
  assert.ok(errors.some((e) => e.includes('ADMIN_ID')));
});

test('مفتاح التشفير مطلوب ويجب أن يكون طويلاً', () => {
  const missing = validateConfig(buildConfig({ ...VALID_ENV, ENCRYPTION_KEY: '' }));
  assert.ok(missing.some((e) => e.includes('ENCRYPTION_KEY')));
  const short = validateConfig(buildConfig({ ...VALID_ENV, ENCRYPTION_KEY: 'short' }));
  assert.ok(short.some((e) => e.includes('ENCRYPTION_KEY')));
});

test('قيم غير مسموحة ترفض', () => {
  const errors = validateConfig(buildConfig({ ...VALID_ENV, HOSTING_MODE: 'weird', DB_DRIVER: 'weird' }));
  assert.ok(errors.some((e) => e.includes('HOSTING_MODE')));
  assert.ok(errors.some((e) => e.includes('DB_DRIVER')));
});
