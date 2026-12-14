'use strict';
/**
 * اختبارات مدير العمليات: التشغيل والإيقاف وإعادة التشغيل، منع نسختين،
 * وتحديث الحالة في قاعدة البيانات (بمشغّل وهمي، بدون بوت حقيقي).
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
const users = require('../services/userService');
const bots = require('../services/botService');
const { createSecretBox } = require('../utils/crypto');
const { ProcessManager } = require('../core/processManager');

const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-pm-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: '123456789',
    ENCRYPTION_KEY: KEY,
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    BACKUPS_DIR: path.join(dir, 'backups'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
    HOSTING_MODE: 'process',
    DOCKER_ENABLED: 'false',
    MONITOR_INTERVAL_MS: '60000',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '9001' });
  const box = createSecretBox(KEY);
  const { bot, instance } = bots.createBot(db, {
    userId: user.id,
    templateId: 'python-hosting',
    name: 'بوت مدير العمليات',
    token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN),
    telegramBotId: '424242',
    username: 'pm_test_bot',
  });
  return { dir, config, db, user, bot, instance };
}

function fakeDriver() {
  let alive = false;
  return {
    name: 'process',
    start(spec) { alive = true; spec.onLine('stdout', 'بدأ التشغيل'); return { pid: 98765 }; },
    async stop() { alive = false; return true; },
    isAlive() { return alive; },
    dirSizeMb() { return 0; },
    async stopAll() { alive = false; },
  };
}

const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function makeManager(env) {
  const pm = new ProcessManager({ db: env.db, config: env.config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' };
  pm.server = { id: 1, name: 'test' };
  pm.driver = fakeDriver();
  return pm;
}

test('التشغيل يحدّث حالة النسخة والبوت', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  const result = await pm.start(env.instance.id, { actor: 'test' });
  assert.equal(result.ok, true);
  assert.equal(env.db.prepare('SELECT status FROM bot_instances WHERE id = ?').get(env.instance.id).status, 'running');
  assert.equal(env.db.prepare('SELECT status FROM bots WHERE id = ?').get(env.bot.id).status, 'running');
  const logs = env.db.prepare('SELECT * FROM bot_logs WHERE instance_id = ?').all(env.instance.id);
  assert.ok(logs.some((l) => String(l.message).includes('بدأ التشغيل')));
});

test('منع تشغيل نسختين من نفس البوت', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  await pm.start(env.instance.id, { actor: 'test' });
  await assert.rejects(() => pm.start(env.instance.id, { actor: 'test' }), /يعمل بالفعل/);
});

test('ملف القفل يمنع التشغيل المزدوج حتى بعد إعادة تشغيل المنصة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  const lockDir = path.join(env.config.instanceDir, String(env.bot.id));
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, '.running.lock'), String(process.pid));
  await assert.rejects(() => pm.start(env.instance.id, { actor: 'test' }), /يعمل بالفعل/);
});

test('الإيقاف يحدّث الحالة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  await pm.start(env.instance.id, { actor: 'test' });
  await pm.stop(env.instance.id, { actor: 'test' });
  assert.equal(env.db.prepare('SELECT status FROM bot_instances WHERE id = ?').get(env.instance.id).status, 'stopped');
  assert.equal(env.db.prepare('SELECT status FROM bots WHERE id = ?').get(env.bot.id).status, 'stopped');
});

test('إعادة التشغيل تعيد الحالة إلى يعمل', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  await pm.start(env.instance.id, { actor: 'test' });
  const result = await pm.restart(env.instance.id, { actor: 'test' });
  assert.equal(result.ok, true);
  const status = await pm.status(env.instance.id);
  assert.equal(status.status, 'running');
  assert.equal(status.alive, true);
});

test('التشغيل يرفض عندما تكون الاستضافة غير متاحة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  pm.hosting = { available: false, driver: null, runtimes: {}, reason: 'لا يوجد مشغّل' };
  pm.driver = null;
  await assert.rejects(() => pm.start(env.instance.id, { actor: 'test' }), /غير متاحة/);
});

test('تسجيل الخروج غير المتوقع يعيد التشغيل تلقائياً', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const pm = makeManager(env);
  await pm.start(env.instance.id, { actor: 'test' });
  pm.handleExit(env.instance.id, { code: 1, signal: null });
  const row = env.db.prepare('SELECT status, last_error FROM bot_instances WHERE id = ?').get(env.instance.id);
  assert.equal(row.status, 'crashed');
  assert.ok(String(row.last_error).includes('1'));
});

test('المطابقة عند الإقلاع تحول النسخ الميتة إلى متوقفة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  env.db.prepare("UPDATE bot_instances SET status = 'running', pid = 999999 WHERE id = ?").run(env.instance.id);
  const pm = makeManager(env);
  const result = await pm.reconcile();
  assert.equal(result.length, 1);
  assert.equal(env.db.prepare('SELECT status FROM bot_instances WHERE id = ?').get(env.instance.id).status, 'stopped');
});
