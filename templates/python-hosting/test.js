'use strict';
/**
 * اختبارات قالب استضافة Python: استقبال ملف، تشفير التوكن، التشغيل، والعزل بين المستخدمين.
 * لا شبكة ولا توكن حقيقي.
 */
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');
const { isAllowedFile, detectEntry } = require('../_lib/miniHost');

function fakeChild(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); return true; };
  return child;
}

function setup() {
  const ctx = createTestContext({
    hostOverrides: {
      download: async () => Buffer.from('print("hello from hosted bot")\n', 'utf8'),
      validateToken: async () => ({ ok: true, username: 'hosted_test_bot' }),
      install: async () => ({ ok: true, skipped: true }),
      spawnProcess: () => fakeChild(),
    },
  });
  ctx.db.exec('CREATE TABLE IF NOT EXISTS docs (collection TEXT, key TEXT, value TEXT, updated_at TEXT, PRIMARY KEY (collection, key))');
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

test('القالب يطابق العقد ويطابق اسم المجلد', () => {
  assert.equal(template.id, 'python-hosting');
  assert.equal(typeof template.register, 'function');
  assert.equal(template.needsToken, true);
  assert.ok(template.name && template.description && template.version);
});

test('يقبل ملفات Python و ZIP فقط', () => {
  assert.equal(isAllowedFile('main.py', 'python'), true);
  assert.equal(isAllowedFile('project.zip', 'python'), true);
  assert.equal(isAllowedFile('bot.js', 'python'), false);
  assert.equal(isAllowedFile('malware.exe', 'python'), false);
});

test('يتعرف على ملف التشغيل تلقائياً', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-'));
  fs.writeFileSync(path.join(dir, 'bot.py'), 'print(1)');
  assert.equal(detectEntry(dir, 'python'), 'bot.py');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('استقبال ملف ينشئ مشروعاً ويطلب التوكن ثم يشغّله', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const tgCtx = createFakeCtx({ from: { id: 100000001 } });
  tgCtx.message.document = { file_id: 'f1', file_name: 'mybot.py', file_size: 100 };

  const handler = bot.__ons.get('document')[0];
  await handler(tgCtx);

  const project = ctx.db.get('SELECT * FROM projects ORDER BY id DESC LIMIT 1');
  assert.ok(project, 'تم إنشاء سجل المشروع');
  assert.equal(project.owner_id, '100000001');
  assert.equal(project.entry, 'mybot.py');
  assert.equal(project.status, 'awaiting_token');
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('أرسل توكن')));

  // إرسال التوكن
  const textHandler = bot.__ons.get('text')[0];
  const tokenCtx = createFakeCtx({ from: { id: 100000001 } });
  tokenCtx.message.text = '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi';
  await textHandler(tokenCtx);

  const after = ctx.db.get('SELECT * FROM projects WHERE id = ?', project.id);
  assert.equal(after.status, 'running');
  assert.ok(after.token_enc && !String(after.token_enc).includes('AAaaBBbb'), 'التوكن مشفّر ولا يظهر نصاً');
  assert.equal(after.pid, 4242);
  assert.ok(ctx.__logs.length >= 0);
});

test('لا يمكن لمستخدم آخر إيقاف مشروع غيره', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run(
    "INSERT INTO projects (owner_id, name, dir, entry, status, token_enc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
    '100000001', 'proj', ctx.instance.dataDir, 'main.py', 'running', 'test:abc', new Date().toISOString(), new Date().toISOString()
  );
  const id = ctx.db.get('SELECT id FROM projects ORDER BY id DESC LIMIT 1').id;
  const intruder = createFakeCtx({ from: { id: 100000002 }, callbackQuery: { data: `mh:stop:${id}`, message: { message_id: 1 } } });
  const cb = bot.__ons.get('callback_query')[0];
  await cb(intruder);
  const row = ctx.db.get('SELECT status FROM projects WHERE id = ?', id);
  assert.equal(row.status, 'running', 'لم يتم إيقاف مشروع مستخدم آخر');
  assert.ok(intruder.__answers.some((a) => a.params && a.params.showAlert), 'تم تنبيه المستخدم');
});

test('الحد الأقصى 3 مشاريع لكل مستخدم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  for (let i = 0; i < 3; i += 1) {
    ctx.db.run(
      "INSERT INTO projects (owner_id, name, dir, entry, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      '100000001', `p${i}`, ctx.instance.dataDir, 'main.py', 'stopped', new Date().toISOString(), new Date().toISOString()
    );
  }
  const tgCtx = createFakeCtx({ from: { id: 100000001 } });
  tgCtx.message.document = { file_id: 'f2', file_name: 'another.py', file_size: 100 };
  await bot.__ons.get('document')[0](tgCtx);
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('حد الأقصى')));
});
