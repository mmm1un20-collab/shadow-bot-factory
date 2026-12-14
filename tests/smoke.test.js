'use strict';
/**
 * اختبار ربط كامل: تحميل كل الوحدات وبناء البوت الرئيسي بدون تشغيل الشبكة.
 * يكشف أي require مفقود أو تصدير ناقص قبل التشغيل الحقيقي.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../config');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const { createMainBot } = require('../core/bot');

const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function stubPm() {
  return {
    hosting: { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' },
    server: { id: 1 },
    isAvailable: () => true,
    start: async () => ({ ok: true, status: 'running', message: 'ok', instanceId: 1 }),
    stop: async () => ({ ok: true, status: 'stopped' }),
    restart: async () => ({ ok: true, status: 'running' }),
    status: () => ({ status: 'stopped', alive: false, rssMb: 0, uptimeMs: 0, restartCount: 0 }),
  };
}

test('كل ملفات المشروع تحمّل بدون أخطاء صياغة', () => {
  const roots = ['core', 'core/drivers', 'handlers', 'services', 'admin', 'utils', 'database'];
  let count = 0;
  for (const dir of roots) {
    const full = path.join(__dirname, '..', dir);
    for (const file of fs.readdirSync(full).filter((f) => f.endsWith('.js'))) {
      require(path.join(full, file));
      count += 1;
    }
  }
  assert.ok(count > 20, `تم تحميل ${count} ملفاً`);
});

test('البوت الرئيسي يُبنى ويسجّل كل الأزرار والأوامر', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-smoke-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: '123456789',
    ENCRYPTION_KEY: 'test-key-0123456789-abcdefghijklmnop',
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  t.after(() => {
    try { db.close(); } catch (_) { /* تجاهل */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const { bot, router, deps } = createMainBot({ db, config, logger: silentLogger, pm: stubPm() });
  assert.ok(bot, 'البوت أُنشئ');
  assert.ok(router.routes.size >= 30, `عدد المسارات: ${router.routes.size}`);
  assert.ok(router.navHandlers.size >= 6, 'مسارات الرجوع مسجلة');
  assert.ok(deps.textSteps.size >= 3, 'خطوات النص مسجلة');
  // كل نطاق في القائمة له معالج فعلي
  for (const scope of ['menu', 'create', 'mybot', 'adm', 'tpl', 'usr']) {
    const has = Array.from(router.routes.keys()).some((key) => key.startsWith(`${scope}:`));
    assert.ok(has, `النطاق ${scope} له معالج`);
  }
});
