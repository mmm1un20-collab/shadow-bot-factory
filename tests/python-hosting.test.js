'use strict';
/**
 * اختبارات قالب استضافة Python (لوحة محمود: hostbot.py).
 *  - لا توكن مكتوب داخل الملف، والتوكن من البيئة فقط.
 *  - مجلد البيانات وقاعدة البيانات ومجلدات الرفع كلها داخل مجلد النسخة.
 *  - لوحة الاستضافة تُستورد فعلياً (بمكتبات وهمية) وتعمل ببيئة المنصة.
 *  - محرك الاستضافة يثبّت اعتماديات Python داخل مجلد النسخة ويضبط PYTHONPATH.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildConfig } = require('../config');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const users = require('../services/userService');
const bots = require('../services/botService');
const { createSecretBox } = require('../utils/crypto');
const { ProcessManager } = require('../core/processManager');

const TEMPLATE_DIR = path.join(__dirname, '..', 'templates', 'python-hosting');
const PANEL = path.join(TEMPLATE_DIR, 'hostbot.py');
const KEY = 'test-key-0123456789-abcdefghijklmnop';
const TOKEN = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };
const hasPython = (() => {
  try { execFileSync('python3', ['--version'], { stdio: 'ignore' }); return true; } catch (_) { return false; }
})();

test('اللوحة موجودة ولا تحتوي أي توكن مكتوب', () => {
  assert.ok(fs.existsSync(PANEL), 'hostbot.py موجود');
  const source = fs.readFileSync(PANEL, 'utf8');
  assert.ok(!/[0-9]{8,10}:[A-Za-z0-9_-]{35}/.test(source), 'لا توكن داخل الملف');
  assert.ok(source.includes("os.environ.get('SHADOW_BOT_TOKEN')"), 'التوكن من بيئة المنصة');
  assert.ok(source.includes("os.environ.get('SHADOW_DATA_DIR')"), 'مجلد البيانات من المنصة');
  assert.ok(source.includes("os.environ.get('SHADOW_OWNER_TELEGRAM_ID')"), 'المالك من المنصة');
  assert.ok(fs.existsSync(path.join(TEMPLATE_DIR, 'requirements.txt')), 'requirements.txt موجود');
  const meta = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, 'template.json'), 'utf8'));
  assert.equal(meta.runtime, 'python');
  assert.equal(meta.entry, 'hostbot.py');
  assert.equal(meta.needsToken, true);
});

test('اللوحة تستورد وتعمل ببيئة المنصة (مكتبات وهمية، بلا شبكة)', (t) => {
  if (!hasPython) {
    t.skip('python3 غير متاح');
    return;
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostbot-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const probe = path.join(dataDir, 'probe.py');
  fs.writeFileSync(probe, `
import os, sys, json, types

# مكتبات وهمية: لا شبكة ولا توكن حقيقي
telebot = types.ModuleType('telebot')
class _Bot:
    def __init__(self, token, *a, **k): self.token = token
    def message_handler(self, *a, **k): return lambda fn: fn
    def callback_query_handler(self, *a, **k): return lambda fn: fn
    def send_message(self, *a, **k): return True
    def infinity_polling(self, *a, **k): return None
    def get_me(self): return types.SimpleNamespace(username='probe')
telebot.TeleBot = _Bot
telebot.types = types.ModuleType('telebot.types')
sys.modules['telebot'] = telebot
sys.modules['telebot.types'] = telebot.types
psutil = types.ModuleType('psutil')
psutil.Process = lambda *a, **k: types.SimpleNamespace(pid=1, children=lambda recursive=True: [], memory_info=lambda: types.SimpleNamespace(rss=0), cpu_percent=lambda *a: 0.0, terminate=lambda: None, kill=lambda: None, wait=lambda *a: 0)
psutil.NoSuchProcess = type('NoSuchProcess', (Exception,), {})
psutil.AccessDenied = type('AccessDenied', (Exception,), {})
psutil.cpu_percent = lambda *a, **k: 0.0
psutil.virtual_memory = lambda: types.SimpleNamespace(percent=0, total=0, available=0)
sys.modules['psutil'] = psutil
flask = types.ModuleType('flask')
class _Flask:
    def __init__(self, *a, **k): pass
    def route(self, *a, **k): return lambda fn: fn
    def run(self, *a, **k): pass
flask.Flask = _Flask
sys.modules['flask'] = flask
requests = types.ModuleType('requests')
requests.exceptions = types.SimpleNamespace(ReadTimeout=type('ReadTimeout', (Exception,), {}), ConnectionError=type('ConnectionError', (Exception,), {}))
sys.modules['requests'] = requests

sys.argv = ['hostbot.py']
import importlib.util
spec = importlib.util.spec_from_file_location('hostbot_probe', ${JSON.stringify(PANEL)})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps({
    'base_dir': module.BASE_DIR,
    'db_path': module.DATABASE_PATH,
    'upload_dir': module.UPLOAD_BOTS_DIR,
    'owner': module.OWNER_ID,
    'token_ok': module.TOKEN == os.environ['SHADOW_BOT_TOKEN'],
    'bot_token_ok': getattr(module.bot, 'token', None) == os.environ['SHADOW_BOT_TOKEN'],
}))
`);
  const output = execFileSync('python3', [probe], {
    env: {
      PATH: process.env.PATH,
      SHADOW_DATA_DIR: dataDir,
      SHADOW_BOT_TOKEN: TOKEN,
      SHADOW_OWNER_TELEGRAM_ID: '555000',
      HOSTBOT_KEEP_ALIVE: '0',
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  const result = JSON.parse(output.trim().split('\n').pop());
  assert.equal(path.resolve(result.base_dir), path.resolve(dataDir), 'مجلد البيانات داخل النسخة');
  assert.ok(result.db_path.startsWith(dataDir), 'قاعدة البيانات داخل النسخة');
  assert.ok(result.upload_dir.startsWith(dataDir), 'مجلد الرفع داخل النسخة');
  assert.equal(result.owner, 555000, 'المالك من بيئة المنصة');
  assert.equal(result.token_ok, true, 'التوكن من البيئة');
  assert.equal(result.bot_token_ok, true, 'البوت بُني بتوكن النسخة');
  assert.ok(fs.existsSync(path.join(dataDir, 'inf')), 'مجلد البيانات أُنشئ داخل النسخة');
});

test('محرك الاستضافة يثبّت اعتماديات Python مرة واحدة في مجلد النسخة', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-py-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi', ADMIN_ID: '1', ENCRYPTION_KEY: KEY,
    DATABASE_PATH: path.join(dir, 'test.db'), INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'), LOG_LEVEL: 'error', HOSTING_MODE: 'process', DOCKER_ENABLED: 'false',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '6601' });
  const box = createSecretBox(KEY);
  const { bot, instance } = bots.createBot(db, {
    userId: user.id, templateId: 'python-hosting', name: 'لوحة الاستضافة', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '717171', username: 'panel_bot',
  });

  const calls = [];
  const pm = new ProcessManager({
    db, config, logger: silentLogger,
    pythonInstaller: async (opts) => { calls.push(opts); return { ok: true }; },
  });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' };
  pm.server = { id: 1 };
  const templateRow = db.prepare('SELECT * FROM bot_templates WHERE id = ?').get('python-hosting');
  const dataDir = pm.instanceDir(bot.id);

  const first = await pm.ensurePythonDeps(templateRow, dataDir);
  assert.equal(first.ok, true);
  assert.equal(calls.length, 1, 'ثُبّتت مرة واحدة');
  assert.ok(fs.existsSync(path.join(dataDir, '.deps', '.installed')), 'علامة التثبيت');
  const second = await pm.ensurePythonDeps(templateRow, dataDir);
  assert.equal(second.cached, true, 'لا إعادة تثبيت');
  assert.equal(calls.length, 1);

  const env = pm.buildEnv({ instance: db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(instance.id), bot, template: templateRow, token: TOKEN, dataDir });
  assert.ok(String(env.PYTHONPATH).includes('.deps'), 'PYTHONPATH يضم مجلد الاعتماديات');
  assert.equal(env.PYTHONUNBUFFERED, '1');
  assert.ok(!JSON.stringify(env).includes(config.encryptionKey), 'لا مفتاح منصة في البيئة');
  db.close();
});

test('فشل تثبيت الاعتماديات يظهر كخطأ واضح ولا يشغّل النسخة', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-py2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi', ADMIN_ID: '1', ENCRYPTION_KEY: KEY,
    DATABASE_PATH: path.join(dir, 'test.db'), INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'), LOG_LEVEL: 'error', HOSTING_MODE: 'process', DOCKER_ENABLED: 'false',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  const user = users.ensureUser(db, { telegramId: '6602' });
  const box = createSecretBox(KEY);
  const { bot, instance } = bots.createBot(db, {
    userId: user.id, templateId: 'python-hosting', name: 'لوحة فاشلة', token: TOKEN,
    tokenEncrypted: box.encrypt(TOKEN), telegramBotId: '818181', username: 'panel_fail',
  });
  const pm = new ProcessManager({ db, config, logger: silentLogger, pythonInstaller: async () => ({ ok: false, message: 'pip غير متاح' }) });
  pm.hosting = { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' };
  pm.server = { id: 1 };
  pm.driver = { name: 'process', start: () => { throw new Error('يجب ألا يُشغَّل'); }, stop: async () => true, isAlive: () => false, dirSizeMb: () => 0, stopAll: async () => {} };

  await assert.rejects(() => pm.start(instance.id, { actor: 'test' }), /تعذر تثبيت مكتبات القالب/);
  const row = db.prepare('SELECT status, last_error FROM bot_instances WHERE id = ?').get(instance.id);
  assert.equal(row.status, 'error');
  assert.ok(String(row.last_error).includes('pip غير متاح'));
  db.close();
});

test('حصانة اللوحة: أسماء ملفات آمنة، فك ZIP محصور، ومكتبات لكل مستخدم', () => {
  const source = fs.readFileSync(PANEL, 'utf8');
  assert.ok(source.includes('def safe_filename('), 'دالة تنقية اسم الملف موجودة');
  assert.ok(source.includes('file_name = safe_filename(doc.file_name)'), 'اسم الملف المرفوع يُنقّى');
  assert.ok(source.includes("startswith(os.path.abspath(temp_dir) + os.sep)"), 'فك ZIP محصور داخل المجلد');
  assert.ok(source.includes("'--target', user_deps_dir(user_folder)"), 'تثبيت المكتبات داخل مجلد المستخدم');
  assert.ok(source.includes('script_env(user_folder, file_name)'), 'تشغيل السكربت ببيئة المستخدم + توكن الزر');
  assert.ok(source.includes("php_bin = os.environ.get('PHP_BINARY') or shutil.which('php')"), 'مسار PHP يُحل قبل التشغيل');
  assert.ok(source.includes('def run_php_script('), 'مشغّل PHP موجود');
  assert.ok(source.includes('def create_factory_button(') && source.includes('def get_factory_button('), 'أزرار البوتات الجاهزة موجودة');
  assert.ok(source.includes("PENDING_INPUT[call.from_user.id] = {'kind': 'fb_token'"), 'خطوة توكن المستخدم موجودة');
  assert.ok(source.includes("os.chmod(path, 0o600)"), 'ملف التوكن بصلاحية 600');
});

test('دوال اللوحة تعمل فعلياً (تنقية الاسم + مجلد المكتبات + PYTHONPATH)', (t) => {
  if (!hasPython) {
    t.skip('python3 غير متاح');
    return;
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostbot-helpers-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const probe = path.join(dataDir, 'helpers.py');
  fs.writeFileSync(probe, `
import os, sys, json, types, re
telebot = types.ModuleType('telebot')
class _Bot:
    def __init__(self, *a, **k): pass
    def message_handler(self, *a, **k): return lambda fn: fn
    def callback_query_handler(self, *a, **k): return lambda fn: fn
    def send_message(self, *a, **k): return True
telebot.TeleBot = _Bot
telebot.types = types.ModuleType('telebot.types')
sys.modules['telebot'] = telebot; sys.modules['telebot.types'] = telebot.types
psutil = types.ModuleType('psutil')
psutil.Process = lambda *a, **k: types.SimpleNamespace(pid=1, children=lambda recursive=True: [], memory_info=lambda: types.SimpleNamespace(rss=0), cpu_percent=lambda *a: 0.0, terminate=lambda: None, kill=lambda: None, wait=lambda *a: 0)
psutil.NoSuchProcess = type('NoSuchProcess', (Exception,), {})
psutil.AccessDenied = type('AccessDenied', (Exception,), {})
psutil.cpu_percent = lambda *a, **k: 0.0
psutil.virtual_memory = lambda: types.SimpleNamespace(percent=0, total=0, available=0)
sys.modules['psutil'] = psutil
flask = types.ModuleType('flask')
class _Flask:
    def __init__(self, *a, **k): pass
    def route(self, *a, **k): return lambda fn: fn
    def run(self, *a, **k): pass
flask.Flask = _Flask
sys.modules['flask'] = flask
requests = types.ModuleType('requests')
requests.exceptions = types.SimpleNamespace(ReadTimeout=type('ReadTimeout', (Exception,), {}), ConnectionError=type('ConnectionError', (Exception,), {}))
sys.modules['requests'] = requests

import importlib.util
spec = importlib.util.spec_from_file_location('hostbot_probe2', ${JSON.stringify(PANEL)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
folder = os.path.join(os.environ['SHADOW_DATA_DIR'], 'upload_bots', '1')
os.makedirs(folder, exist_ok=True)
deps = m.user_deps_dir(folder)
env = m.script_env(folder)
print(json.dumps({
  'traversal': m.safe_filename('../../etc/passwd'),
  'windows': m.safe_filename('C:\\\\Windows\\\\evil.py'),
  'normal': m.safe_filename('my_bot.py'),
  'deps_inside': os.path.abspath(deps).startswith(os.path.abspath(folder)),
  'deps_created': os.path.isdir(deps),
  'pythonpath_has_deps': deps in env.get('PYTHONPATH', ''),
}))
`);
  const out = execFileSync('python3', [probe], {
    env: { PATH: process.env.PATH, SHADOW_DATA_DIR: dataDir, SHADOW_BOT_TOKEN: TOKEN, SHADOW_OWNER_TELEGRAM_ID: '555000', HOSTBOT_KEEP_ALIVE: '0' },
    encoding: 'utf8', timeout: 60000,
  });
  const r = JSON.parse(out.trim().split('\n').pop());
  assert.equal(r.traversal, 'passwd', 'لا خروج من المجلد');
  assert.equal(r.windows, 'evil.py', 'مسارات ويندوز لا تنتقل');
  assert.equal(r.normal, 'my_bot.py', 'الاسم العادي يبقى كما هو');
  assert.equal(r.deps_inside, true, 'مجلد المكتبات داخل مجلد المستخدم');
  assert.equal(r.deps_created, true, 'أُنشئ فعلياً');
  assert.equal(r.pythonpath_has_deps, true, 'PYTHONPATH يضم مكتبات المستخدم');
});
