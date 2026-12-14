'use strict';
/**
 * اختبارات قالب استضافة Node.js: العقد، فحص الصيغ، اكتشاف ملف التشغيل، ومسار الاستقبال.
 * لا شبكة ولا توكن حقيقي.
 */
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');
const { isAllowedFile, detectEntry } = require('../_lib/miniHost');

function fakeChild(pid = 5252) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); return true; };
  return child;
}

test('القالب يطابق العقد ويطابق اسم المجلد', () => {
  assert.equal(template.id, 'node-hosting');
  assert.equal(typeof template.register, 'function');
  assert.equal(template.needsToken, true);
  assert.ok(template.name && template.description && template.version);
});

test('يقبل ملفات JavaScript و ZIP فقط', () => {
  assert.equal(isAllowedFile('index.js', 'node'), true);
  assert.equal(isAllowedFile('bot.mjs', 'node'), true);
  assert.equal(isAllowedFile('app.zip', 'node'), true);
  assert.equal(isAllowedFile('main.py', 'node'), false);
  assert.equal(isAllowedFile('run.sh', 'node'), false);
});

test('يتعرف على ملف التشغيل داخل مجلد واحد', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-node-'));
  fs.mkdirSync(path.join(dir, 'project'));
  fs.writeFileSync(path.join(dir, 'project', 'index.js'), 'console.log(1)');
  assert.equal(detectEntry(dir, 'node'), path.join('project', 'index.js'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('استقبال ملف ينشئ مشروعاً مشفّر التوكن ويشغّله', async (t) => {
  const ctx = createTestContext({
    hostOverrides: {
      download: async () => Buffer.from('console.log("hosted node bot")\n', 'utf8'),
      validateToken: async () => ({ ok: true, username: 'node_hosted_bot' }),
      install: async () => ({ ok: true, skipped: true }),
      spawnProcess: () => fakeChild(),
    },
  });
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  template.register(bot, ctx);

  const tgCtx = createFakeCtx({ from: { id: 100000001 } });
  tgCtx.message.document = { file_id: 'n1', file_name: 'index.js', file_size: 120 };
  await bot.__ons.get('document')[0](tgCtx);

  const project = ctx.db.get('SELECT * FROM projects ORDER BY id DESC LIMIT 1');
  assert.equal(project.entry, 'index.js');
  assert.equal(project.status, 'awaiting_token');

  const tokenCtx = createFakeCtx({ from: { id: 100000001 } });
  tokenCtx.message.text = '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi';
  await bot.__ons.get('text')[0](tokenCtx);

  const after = ctx.db.get('SELECT * FROM projects WHERE id = ?', project.id);
  assert.equal(after.status, 'running');
  assert.ok(after.token_enc.startsWith('test:'), 'التوكن مشفّر');
});

test('رفض الصيغ غير المدعومة بدون إنشاء مشروع', async (t) => {
  const ctx = createTestContext({
    hostOverrides: {
      download: async () => Buffer.from('x'),
      validateToken: async () => ({ ok: true }),
      install: async () => ({ ok: true, skipped: true }),
      spawnProcess: () => fakeChild(),
    },
  });
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  template.register(bot, ctx);
  const tgCtx = createFakeCtx({ from: { id: 100000001 } });
  tgCtx.message.document = { file_id: 'x', file_name: 'payload.exe', file_size: 10 };
  await bot.__ons.get('document')[0](tgCtx);
  const count = ctx.db.get('SELECT COUNT(*) AS c FROM projects');
  assert.equal(Number(count.c), 0);
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('غير مدعومة')));
});
