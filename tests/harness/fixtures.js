'use strict';
/**
 * tests/harness/fixtures.js - بيانات ثابتة للاختبارات وللقوالب.
 * لا توكنات حقيقية ولا شبكة.
 */

const OWNER = { id: 101, telegramId: '100000001', username: 'owner_user', firstName: 'مالك' };
const OTHER_USER = { id: 102, telegramId: '100000002', username: 'other_user', firstName: 'مستخدم آخر' };
const ADMIN = { id: 103, telegramId: '100000003', username: 'admin_user', firstName: 'أدمن' };

const INSTANCE = {
  id: 1,
  botId: 10,
  userId: OWNER.id,
  templateId: 'python-hosting',
  dataDir: '/tmp/shadow-test-instance',
};

const BOT = {
  id: 10,
  userId: OWNER.id,
  templateId: 'python-hosting',
  name: 'بوت اختبار',
  username: 'shadow_test_bot',
  status: 'running',
};

const PLATFORM_CONFIG = {
  publicBaseUrl: 'https://example.invalid',
  limits: { maxUploadMb: 5, ratePerMinute: 30 },
};

module.exports = { OWNER, OTHER_USER, ADMIN, INSTANCE, BOT, PLATFORM_CONFIG };
