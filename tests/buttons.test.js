'use strict';
/**
 * اختبارات "إضافة زر": الأدمن يسمّي الزر ويرفع الملف، الزر يُنشر للمستخدمين،
 * والمستخدم يضيف توكنه فيعمل بنسخته هو — مع تحقق الصلاحيات وربط ملف التشغيل الصحيح.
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
const buttons = require('../services/buttonService');
const { createSecretBox } = require('../utils/crypto');
const { ProcessManager } = require('../core/processManager');

const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-btn-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP', ADMIN_ID: '1', ENCRYPTION_KEY: KEY,
    DATABASE_PATH: path.join(dir, 'test.db'), INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'), LOG_LEVEL: 'error', HOSTING_MODE: 'process', DOCKER_ENABLED: 'false',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  templateService.ensureBuiltinTemplates(db);
  return { dir, config, db };
}

function makeButton(env, { label = 'بوت مرحبا', runtime = 'node', fileName = 'index.js', source = 'console.log(1)' } = {}) {
  const dir = path.join(env.dir, 'buttons', String(Date.now()));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), source);
  return buttons.create(env.db, { label, runtime, dir, entryFile: fileName, createdBy: '1' });
}

test('الأدمن ينشئ زراً ويُنشر للمستخدمين', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const button = makeButton(env);
  assert.equal(button.label, 'بوت مرحبا');
  assert.equal(button.enabled, 1);
  assert.equal(buttons.listEnabled(env.db).length, 1);
  assert.equal(buttons.countEnabled(env.db), 1);

  buttons.setEnabled(env.db, button.id, false);
  assert.equal(buttons.listEnabled(env.db).length, 0, 'الزر الموقوف لا يظهر');
});

test('زر بملف بايثون أو PHP يُخزَّن بنوعه الصحيح', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const py = makeButton(env, { label: 'بوت بايثون', runtime: 'python', fileName: 'main.py', source: 'print(1)' });
  const php = makeButton(env, { label: 'بوت php', runtime: 'php', fileName: 'index.php', source: '<?php echo 1;' });
  assert.equal(py.runtime, 'python');
  assert.equal(php.runtime, 'php');
  assert.equal(buttons.runtimeOfFile('bot.php'), 'php');
  assert.equal(buttons.runtimeOfFile('bot.py'), 'python');
  assert.equal(buttons.runtimeOfFile('bundle.zip'), 'zip');
  assert.equal(buttons.runtimeOfFile('virus.exe'), null);
});

test('مستخدم يضيف الزر فيُنشأ بوت مربوط بالزر ويعمل بملفه', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const button = makeButton(env, { label: 'بوت مرحبا', runtime: 'node', fileName: 'index.js', source: 'console.log("مرحبا")' });
  const user = users.ensureUser(env.db, { telegramId: '9901' });
  const box = createSecretBox(KEY);
  const { bot, instance } = bots.createBot(env.db, {
    userId: user.id, templateId: 'factory-button', name: 'مرحبا الخاص بي', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '121212', username: 'hello_owner_bot',
    settings: { buttonId: button.id },
  });
  assert.equal(bots.getSettings(bot).buttonId, button.id);

  // المحرك يجب أن يشغّل ملف الزر نفسه، وليس قالباً آخر
  const pm = new ProcessManager({ db: env.db, config: env.config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true, php: true }, reason: '' };
  pm.server = { id: 1 };
  let captured = null;
  let alive = false;
  pm.driver = {
    name: 'process',
    start: (spec) => { captured = spec; alive = true; return { pid: 4242 }; },
    stop: async () => { alive = false; return true; },
    isAlive: () => alive,
    dirSizeMb: () => 0,
    treeRssMb: () => 5,
    treePids: () => 2,
    stopAll: async () => {},
  };
  const result = await pm.start(instance.id, { actor: 'test' });
  assert.equal(result.ok, true);
  assert.ok(captured, 'تم استدعاء المشغّل');
  assert.equal(captured.runtime, 'node');
  assert.equal(path.resolve(captured.entryPath), path.resolve(path.join(button.dir, 'index.js')), 'يشغّل ملف الزر');
  assert.ok(!JSON.stringify(captured.env).includes(env.config.encryptionKey), 'لا مفتاح منصة في بيئة الزر');
});

test('زر معطّل لا يُشغّل بوتاً', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const button = makeButton(env);
  buttons.setEnabled(env.db, button.id, false);
  const user = users.ensureUser(env.db, { telegramId: '9902' });
  const box = createSecretBox(KEY);
  const { instance } = bots.createBot(env.db, {
    userId: user.id, templateId: 'factory-button', name: 'بوت زر موقوف', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '131313', username: 'disabled_btn_bot',
    settings: { buttonId: button.id },
  });
  const pm = new ProcessManager({ db: env.db, config: env.config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true }, reason: '' };
  pm.driver = { name: 'process', start: () => ({ pid: 1 }), stop: async () => true, isAlive: () => false, dirSizeMb: () => 0, stopAll: async () => {} };
  await assert.rejects(() => pm.start(instance.id, { actor: 'test' }), /غير متاح/);
});

test('الأزرار محمية: الإضافة والحذف للأدمن فقط', async (t) => {
  const { createTestContext } = require('./harness/context');
  const { createFakeBot, createFakeCtx } = require('./harness/bot');
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });

  const ctx = createTestContext();
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  const deps = {
    db: env.db, config: env.config, logger: silentLogger, box: createSecretBox(KEY),
    textSteps: new Map(), session: { set() {}, reset() {}, get: () => ({ step: null, data: {} }) },
    pm: { isAvailable: () => true, hosting: { available: true, driver: 'process' }, server: { id: 1 } },
    services: {
      templates: templateService, users, bots, buttons,
      settings: require('../services/settingsService'), audit: require('../services/auditService'),
    },
  };
  require('../handlers/buttons')({ bot, router: { on() {}, nav() {} }, deps });

  const stranger = createFakeCtx({ from: { id: 100000002 }, state: { isAdmin: false } });
  await assert.rejects(
    () => deps.textSteps.get('admin:button_label')(stranger, 'زر مزيف'),
    /للأدمن فقط/
  );
});
