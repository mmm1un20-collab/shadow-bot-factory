'use strict';
/**
 * اختبارات أمان محددة بعد مراجعة دفاعية:
 *  1) بيئة العملية الفرعية لا تحمل أسرار المنصة (لا مفتاح تشفير ولا مسار قاعدة المنصة).
 *  2) مفتاح النسخة مشتق ولا يمكنه فك أسرار مشفّرة بمفتاح المنصة، ويختلف بين النسخ.
 *  3) مشغّل Docker لا يركّب مجلد المشروع ولا يحمل .env داخل الصورة.
 *  4) يمكن لإدارة المنصة إيقاف تشغيل الكود المرفوع، والبوت يرفض الرفع عندها.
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
const settings = require('../services/settingsService');
const { createSecretBox } = require('../utils/crypto');
const { ProcessManager } = require('../core/processManager');
const { createTestContext } = require('./harness/context');
const { createFakeBot, createFakeCtx } = require('./harness/bot');

const MASTER_KEY = 'master-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-sec-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: '1',
    ENCRYPTION_KEY: MASTER_KEY,
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
    HOSTING_MODE: 'process',
    DOCKER_ENABLED: 'false',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '8801', username: 'owner', firstName: 'مالك' });
  const box = createSecretBox(MASTER_KEY);
  const first = bots.createBot(db, {
    userId: user.id, templateId: 'python-hosting', name: 'بوت أول', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '111', username: 'first_bot',
  });
  const second = bots.createBot(db, {
    userId: user.id, templateId: 'node-hosting', name: 'بوت ثانٍ', token: TOKEN + 'z',
    tokenEncrypted: box.encrypt(TOKEN + 'z'), telegramBotId: '222', username: 'second_bot',
  });
  bots.setSecret(db, first.bot.id, 'AI_API_KEY', box.encrypt('sk-owner-key'));
  const pm = new ProcessManager({ db, config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' };
  return { dir, config, db, user, pm, first, second };
}

test('بيئة العملية الفرعية لا تحتوي أي سر من أسرار المنصة', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const { instance, bot, template } = env.pm.loadInstance(env.first.instance.id);
  const built = env.pm.buildEnv({ instance, bot, template, token: TOKEN, dataDir: path.join(env.dir, 'data') });

  const serialized = JSON.stringify(built);
  assert.ok(!serialized.includes(MASTER_KEY), 'لا مفتاح تشفير المنصة');
  assert.equal(built.ENCRYPTION_KEY, undefined);
  assert.equal(built.SHADOW_ENCRYPTION_KEY, undefined, 'لا مفتاح منصة باسم النسخة');
  assert.ok(!serialized.includes(env.config.databasePath), 'لا مسار قاعدة المنصة');
  assert.equal(built.SHADOW_PLATFORM_DB, undefined);
  assert.ok(!serialized.includes(env.config.botToken), 'لا توكن البوت الرئيسي');
  // لا تُمرَّر متغيرات بيئة المنصة كاملة
  assert.equal(built.PATH, process.env.PATH);
  assert.equal(Object.keys(built).some((k) => k.startsWith('npm_')), false);
  // مفتاح مشتق موجود ومختلف عن مفتاح المنصة
  assert.ok(built.SHADOW_INSTANCE_KEY && built.SHADOW_INSTANCE_KEY !== MASTER_KEY);
  assert.equal(built.SHADOW_INSTANCE_KEY.length, 64);
});

test('مفتاح النسخة يختلف بين النسخ ولا يفك أسرار المنصة', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const keyOne = env.pm.deriveInstanceKey(env.first.instance.id, env.first.bot.id);
  const keyTwo = env.pm.deriveInstanceKey(env.second.instance.id, env.second.bot.id);
  assert.notEqual(keyOne, keyTwo);

  const masterBox = createSecretBox(MASTER_KEY);
  const tokenEncrypted = masterBox.encrypt('platform-level-secret');
  const instanceBox = createSecretBox(keyOne);
  assert.throws(() => instanceBox.decrypt(tokenEncrypted), 'مفتاح النسخة لا يفك أسرار المنصة');

  // لكنه يعمل لبيانات النسخة نفسها
  const own = instanceBox.encrypt('instance-local');
  assert.equal(instanceBox.decrypt(own), 'instance-local');
});

test('كل نسخة ترى توكنها فقط وأسرارها فقط', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const first = env.pm.loadInstance(env.first.instance.id);
  const second = env.pm.loadInstance(env.second.instance.id);
  const envFirst = env.pm.buildEnv({ ...first, token: TOKEN, dataDir: path.join(env.dir, 'a') });
  const envSecond = env.pm.buildEnv({ ...second, token: TOKEN + 'z', dataDir: path.join(env.dir, 'b') });
  assert.equal(envFirst.SHADOW_SECRET_AI_API_KEY, 'sk-owner-key');
  assert.equal(envSecond.SHADOW_SECRET_AI_API_KEY, undefined, 'أسرار بوت آخر لا تصل');
  assert.notEqual(envFirst.SHADOW_BOT_TOKEN, envSecond.SHADOW_BOT_TOKEN);
});

test('مشغّل Docker لا يركّب مجلد المشروع ويستخدم صورة تشغيل بلا أسرار', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'core', 'drivers', 'dockerDriver.js'), 'utf8');
  assert.ok(!source.includes(':/app:ro'), 'لا تركيب لمجلد المشروع');
  assert.ok(source.includes('${spec.cwd}:/data'), 'يركّب مجلد بيانات النسخة فقط');
  assert.ok(source.includes('ensureRuntimeImage'), 'يستخدم صورة تشغيل مبنية');
  assert.ok(!/--env-file[^']*\.env['"]/.test(source), 'لا يستخدم ملف .env الخاص بالمنصة');

  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'docker', 'Dockerfile.runtime'), 'utf8');
  assert.ok(!dockerfile.includes('COPY . .'), 'لا ينسخ المشروع كاملاً');
  assert.ok(!/^\s*(COPY|ADD)\s+.*\.env/m.test(dockerfile), 'لا ينسخ .env');

  const dockerignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8');
  assert.ok(dockerignore.split('\n').includes('.env'), '.env مستثنى من سياق البناء');
  assert.ok(dockerignore.split('\n').includes('data'), 'مجلد البيانات مستثنى');
});

test('إدارة المنصة تستطيع إيقاف الكود المرفوع والبوت يرفض الرفع', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  settings.set(env.db, 'uploaded_code_enabled', '0');
  assert.equal(env.pm.uploadedCodeEnabled(), false);

  const ctx = createTestContext({ config: { uploadedCodeEnabled: false } });
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  require('../templates/python-hosting').register(bot, ctx);
  const tgCtx = createFakeCtx({ from: { id: 100000001 } });
  tgCtx.message.document = { file_id: 'x', file_name: 'bot.py', file_size: 10 };
  await bot.__ons.get('document')[0](tgCtx);
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('متوقف')), 'يرفض الرفع برسالة واضحة');
  assert.equal(ctx.db.get('SELECT COUNT(*) AS c FROM projects').c, 0, 'لا ينشئ مشروعاً');
});

test('مجلد بيانات النسخة فقط هو ما يُركّب، والمسار محصور داخل مجلد النسخ', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const dir = env.pm.instanceDir(env.first.bot.id);
  assert.ok(dir.startsWith(env.config.instanceDir));
  assert.ok(dir.endsWith(String(env.first.bot.id)));
});
