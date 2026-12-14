'use strict';
/**
 * اختبار مسار تشغيل Docker بمشغّل CLI وهمي (بدون Docker حقيقي).
 * يثبت الترتيب: فحص الحالة لا يمنع التشغيل، ثم بناء الصورة، ثم تشغيل الحاوية، ثم فحص الحالة.
 * ويتحقق من تقييدات الحاوية، ومن أن أسرار النسخة لا تُكتب داخل المجلد المركّب،
 * وأن سياق البناء معزول ولا يلتقط جذر المشروع.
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
const { DockerDriver } = require('../core/drivers/dockerDriver');

const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

/** Docker CLI وهمي: يسجّل الأوامر ويحاكي الحالة */
function fakeDocker() {
  const calls = [];
  const state = { imageBuilt: false, running: false, envFileDuringRun: null, envFileExistedInMount: false };
  const run = async (args) => {
    calls.push(args);
    const command = args[0];
    if (command === 'image' && args[1] === 'inspect') {
      return { ok: state.imageBuilt, stdout: '', stderr: state.imageBuilt ? '' : 'no such image' };
    }
    if (command === 'build') {
      const context = args[args.length - 1];
      state.buildContext = context;
      state.imageBuilt = true;
      return { ok: true, stdout: 'built', stderr: '' };
    }
    if (command === 'run') {
      const envIndex = args.indexOf('--env-file');
      const envPath = envIndex >= 0 ? args[envIndex + 1] : null;
      state.envFileDuringRun = envPath;
      state.envFileExisted = envPath ? fs.existsSync(envPath) : false;
      state.envMode = envPath ? (fs.statSync(envPath).mode & 0o777) : null;
      state.envContent = envPath ? fs.readFileSync(envPath, 'utf8') : '';
      // هل الملف داخل المجلد المركّب؟
      const mountIndex = args.indexOf('-v');
      const mountSource = mountIndex >= 0 ? String(args[mountIndex + 1]).split(':')[0] : null;
      state.mountSource = mountSource;
      state.envFileExistedInMount = Boolean(envPath && mountSource && envPath.startsWith(mountSource));
      state.running = true;
      return { ok: true, stdout: 'container-abc', stderr: '' };
    }
    if (command === 'inspect') {
      return { ok: true, stdout: state.running ? 'true' : 'false', stderr: '' };
    }
    if (command === 'rm' || command === 'stop' || command === 'logs') {
      if (command === 'stop') state.running = false;
      return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: true, stdout: '', stderr: '' };
  };
  return { run, calls, state };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-docker-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: '1',
    ENCRYPTION_KEY: KEY,
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
    HOSTING_MODE: 'docker',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '7701' });
  const box = createSecretBox(KEY);
  const { bot, instance } = bots.createBot(db, {
    userId: user.id,
    templateId: 'node-hosting',
    name: 'بوت دوكر',
    token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN),
    telegramBotId: '909090',
    username: 'docker_test_bot',
  });
  bots.setSecret(db, bot.id, 'AI_API_KEY', box.encrypt('sk-secret-value'));

  const docker = fakeDocker();
  const pm = new ProcessManager({ db, config, logger: silentLogger });
  pm.hosting = { available: true, driver: 'docker', runtimes: { node: true, python: true }, reason: '' };
  pm.server = { id: 1 };
  pm.driver = new DockerDriver({ config, logger: silentLogger, projectRoot: path.join(__dirname, '..'), run: docker.run });
  return { dir, config, db, pm, instance, docker };
}

test('فحص الحالة غير المتزامن لا يمنع تشغيل الحاوية قبل بنائها', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const result = await env.pm.start(env.instance.id, { actor: 'test' });
  assert.equal(result.ok, true, `النتيجة: ${JSON.stringify(result)}`);
  const order = env.docker.calls.map((args) => args[0] + (args[1] ? ' ' + args[1] : ''));
  assert.equal(order[0], 'inspect -f', 'أول أمر هو فحص الحالة (وليس رفضاً)');
  assert.ok(order.some((c) => c.startsWith('build')), 'تم بناء الصورة');
  assert.ok(order.some((c) => c.startsWith('run')), 'تم تشغيل الحاوية');
  assert.equal(env.db.prepare('SELECT status FROM bot_instances WHERE id = ?').get(env.instance.id).status, 'running');
});

test('تقييدات الحاوية موجودة والحاوية غير مميزة', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  await env.pm.start(env.instance.id, { actor: 'test' });
  const runArgs = env.docker.calls.find((args) => args[0] === 'run');
  assert.ok(runArgs, 'أمر run موجود');
  const joined = runArgs.join(' ');
  assert.ok(joined.includes('--memory'), 'حد ذاكرة');
  assert.ok(joined.includes('--cpus'), 'حد معالج');
  assert.ok(joined.includes('--pids-limit'), 'حد عمليات');
  assert.ok(joined.includes('--cap-drop ALL'), 'إسقاط كل القدرات');
  assert.ok(joined.includes('--security-opt no-new-privileges:true'), 'منع تصعيد الصلاحيات');
  assert.ok(joined.includes('--read-only'), 'جذر للقراءة فقط');
  assert.ok(joined.includes('--tmpfs /tmp'), 'tmpfs لـ /tmp');
  assert.ok(!joined.includes('--privileged'), 'ليست حاوية مميزة');
  assert.ok(joined.includes('--network none') || joined.includes('--network bridge'), 'شبكة محددة صراحة');
});

test('الأسرار لا تُكتب داخل المجلد المركّب وتُحذف بعد التشغيل', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  await env.pm.start(env.instance.id, { actor: 'test' });
  assert.equal(env.docker.state.envFileExistedInMount, false, 'ملف المتغيرات خارج المجلد المركّب');
  assert.ok(env.docker.state.envFileExisted, 'كان موجوداً لحظة التشغيل');
  assert.equal(env.docker.state.envMode, 0o600, 'صلاحيات 0600');
  assert.ok(!fs.existsSync(env.docker.state.envFileDuringRun), 'حُذف بعد التشغيل');
  assert.ok(!fs.existsSync(path.join(env.docker.state.mountSource, '.container.env')), 'لا ملف أسرار داخل مجلد النسخة');
});

test('المجلد المركّب هو مجلد بيانات النسخة فقط', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  await env.pm.start(env.instance.id, { actor: 'test' });
  const expected = path.join(env.config.instanceDir, String(env.db.prepare('SELECT bot_id FROM bot_instances WHERE id = ?').get(env.instance.id).bot_id));
  assert.equal(path.resolve(env.docker.state.mountSource), path.resolve(expected));
  assert.notEqual(path.resolve(env.docker.state.mountSource), path.resolve(path.join(__dirname, '..')));
});

test('سياق البناء معزول ولا يحتوي .env أو data أو tests', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  await env.pm.start(env.instance.id, { actor: 'test' });
  const context = env.docker.state.buildContext;
  assert.ok(context, 'سياق بناء محدد');
  assert.notEqual(path.resolve(context), path.resolve(path.join(__dirname, '..')), 'ليس جذر المشروع');
  for (const forbidden of ['.env', 'data', 'tests', 'node_modules']) {
    assert.equal(fs.existsSync(path.join(context, forbidden)), false, `لا ${forbidden} في سياق البناء`);
  }
  assert.ok(fs.existsSync(path.join(context, 'core', 'instanceRunner.js')), 'يحتوي كود التشغيل');
});

test('الإيقاف يغيّر الحالة عبر مشغّل Docker', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  await env.pm.start(env.instance.id, { actor: 'test' });
  await env.pm.stop(env.instance.id, { actor: 'test' });
  assert.equal(env.db.prepare('SELECT status FROM bot_instances WHERE id = ?').get(env.instance.id).status, 'stopped');
  const stopped = env.docker.calls.filter((args) => args[0] === 'stop');
  assert.ok(stopped.length >= 1, 'أمر docker stop نُفّذ');
});
