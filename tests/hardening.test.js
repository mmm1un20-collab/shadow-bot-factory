'use strict';
/**
 * اختبارات التحصين بعد المراجعة الدفاعية:
 *  - استعادة النسخة تتجاهل أي أعمدة غريبة (منع حقن SQL من نسخة مزروعة)
 *  - حذف البوت يحرّر التوكن لإعادة الاستخدام
 *  - حدود الموارد تُقيَّد بسقف المنصة
 *  - واجهة القالب ترمي OwnershipError
 *  - حد عدد العمليات يُفرض في المراقبة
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
const backups = require('../services/backupService');
const { createSecretBox } = require('../utils/crypto');
const { OwnershipError } = require('../utils/errors');
const { buildTemplateContext } = require('../core/templateContext');
const { ProcessManager } = require('../core/processManager');
const { ProcessDriver } = require('../core/drivers/processDriver');

const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-hard-'));
  const dbPath = path.join(dir, 'main.db');
  const db = openDatabase(dbPath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  return { dir, dbPath, db, backupsDir: path.join(dir, 'backups') };
}

test('استعادة نسخة بأعمدة مزروعة تتجاهلها ولا تُنفّذ SQL', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  users.ensureUser(env.db, { telegramId: '6001', firstName: 'سليم' });
  const backup = backups.create(env.db, env.backupsDir, env.dbPath);

  // نزرع عموداً باسم خطير داخل ملف النسخة نفسه
  const tampered = openDatabase(backup.path, 'auto');
  tampered.exec('ALTER TABLE users ADD COLUMN "x) ; DROP TABLE users; --" TEXT');
  tampered.prepare('UPDATE users SET "x) ; DROP TABLE users; --" = ?').run('boom');
  tampered.close();

  const result = backups.restore(env.db, env.backupsDir, backup.name);
  assert.equal(result.restored, true);
  assert.equal(result.violations, 0);
  const tables = env.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(tables.includes('users'), 'جدول المستخدمين ما زال موجوداً');
  const columns = env.db.prepare('PRAGMA table_info(users)').all().map((r) => r.name);
  assert.ok(!columns.some((c) => c.includes('DROP TABLE')), 'العمود المزروع لم يُنشأ في الوجهة');
  assert.equal(users.count(env.db), 1);
});

test('حذف البوت يحرّر التوكن لإعادة الاستخدام', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const user = users.ensureUser(env.db, { telegramId: '6002' });
  const box = createSecretBox(KEY);
  const params = {
    userId: user.id, templateId: 'python-hosting', name: 'بوت محذوف', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '313131', username: 'gone_bot',
  };
  const { bot } = bots.createBot(env.db, params);
  bots.softDelete(env.db, bot.id);
  const again = bots.createBot(env.db, { ...params, name: 'بوت جديد', tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '323232' });
  assert.ok(again.bot.id, 'أمكن إنشاء بوت جديد بنفس التوكن بعد الحذف');
});

test('حدود الموارد تُقيَّد بسقف المنصة', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const user = users.ensureUser(env.db, { telegramId: '6003' });
  const box = createSecretBox(KEY);
  const huge = bots.createBot(env.db, {
    userId: user.id, templateId: 'python-hosting', name: 'بوت ضخم', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '414141', username: 'huge_bot',
    memoryLimitMb: 999999, cpuLimit: 99, diskLimitMb: 999999,
  });
  const row = env.db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(huge.instance.id);
  assert.ok(row.memory_limit_mb <= 2048, `الذاكرة: ${row.memory_limit_mb}`);
  assert.ok(row.cpu_limit <= 4, `المعالج: ${row.cpu_limit}`);
  assert.ok(row.disk_limit_mb <= 8192, `التخزين: ${row.disk_limit_mb}`);

  const tiny = bots.createBot(env.db, {
    userId: user.id, templateId: 'python-hosting', name: 'بوت صغير', token: TOKEN + 'q',
    tokenEncrypted: box.encrypt(TOKEN + 'q'), telegramBotId: '424242', username: 'tiny_bot',
    memoryLimitMb: 1, cpuLimit: 0.001, diskLimitMb: 1,
  });
  const small = env.db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(tiny.instance.id);
  assert.ok(small.memory_limit_mb >= 64);
  assert.ok(small.cpu_limit >= 0.1);
  assert.ok(small.disk_limit_mb >= 32);
});

test('واجهة القالب ترمي OwnershipError عند مستخدم آخر', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-ctx2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ctx } = buildTemplateContext({
    instanceMeta: { id: 1, memoryLimitMb: 256 },
    botMeta: { id: 10, userId: 5, name: 'ب', username: 'u', templateId: 'ai', ownerTelegramId: '111' },
    config: { limits: { maxUploadMb: 20, ratePerMinute: 30 } },
    logger: silentLogger,
    dataDir: dir,
    instanceKey: KEY,
    secrets: {},
  });
  assert.equal(ctx.repos.bots.isOwner('111'), true);
  assert.throws(() => ctx.repos.bots.assertOwner('222'), OwnershipError);
  assert.equal(ctx.repos.users.getById(5).telegramId, '111');
  assert.equal(ctx.repos.users.getById(6), null);
  ctx.store.close();
});

test('حد عدد العمليات يُفرض في المراقبة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi', ADMIN_ID: '1', ENCRYPTION_KEY: KEY,
    DATABASE_PATH: env.dbPath, INSTANCES_DIR: path.join(env.dir, 'instances'), LOG_DIR: path.join(env.dir, 'logs'),
    LOG_LEVEL: 'error', HOSTING_MODE: 'process', DOCKER_ENABLED: 'false',
  });
  const user = users.ensureUser(env.db, { telegramId: '6004' });
  const box = createSecretBox(KEY);
  const { instance } = bots.createBot(env.db, {
    userId: user.id, templateId: 'python-hosting', name: 'بوت عمليات', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '515151', username: 'pids_bot',
  });
  env.db.prepare("UPDATE bot_instances SET status = 'running', pid = 12345 WHERE id = ?").run(instance.id);

  const pm = new ProcessManager({ db: env.db, config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' };
  pm.driver = {
    name: 'process',
    isAlive: () => true,
    stop: async () => true,
    dirSizeMb: () => 0,
    treeRssMb: () => 10,
    treePids: () => 500,
    stopAll: async () => {},
  };
  await pm.monitorOnce();
  const row = env.db.prepare('SELECT status, last_error FROM bot_instances WHERE id = ?').get(instance.id);
  assert.equal(row.status, 'error');
  assert.ok(String(row.last_error).includes('العمليات'));
});

test('treePids يحسب شجرة العمليات فعلياً', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-pids-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'parent.js');
  fs.writeFileSync(script, `
    const { spawn } = require('child_process');
    spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    setInterval(() => {}, 1000);
  `);
  const driver = new ProcessDriver({ config: { nodeBinary: process.execPath, stopGraceMs: 2000 }, logger: silentLogger });
  const { pid } = driver.start({
    instanceId: 77, runtime: 'node', entryPath: script, cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir }, onLine: () => {}, onExit: () => {},
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const count = driver.treePids(pid);
  assert.ok(count >= 2, `عدد العمليات: ${count}`);
  await driver.stop(77);
});
