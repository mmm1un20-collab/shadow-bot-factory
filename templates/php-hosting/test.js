'use strict';
/**
 * اختبارات قالب استضافة PHP: العقد، فحص الصيغ، اكتشاف ملف التشغيل،
 * ومسار الرفع ثم التشغيل ثم الإيقاف ثم الحذف (بمشغّل وهمي، بدون PHP حقيقي).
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
const { isAllowedFile, detectEntry, RUNTIME_CONFIG } = require('../_lib/miniHost');

const USER = 100000001;

function fakeChild(pid = 6001) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); return true; };
  return child;
}

function setup() {
  const spawns = [];
  const ctx = createTestContext({
    hostOverrides: {
      download: async () => Buffer.from('<?php echo "hi"; ?>', 'utf8'),
      validateToken: async () => ({ ok: true, username: 'php_bot' }),
      install: async () => ({ ok: true, skipped: true }),
      spawnProcess: (bin, args, opts) => { spawns.push({ bin, args, opts }); return fakeChild(); },
    },
  });
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot, spawns };
}

test('يطابق العقد ويشغّل ببيئة PHP', () => {
  assert.equal(template.id, 'php-hosting');
  assert.equal(typeof template.register, 'function');
  assert.equal(RUNTIME_CONFIG.php.binary, 'php');
});

test('يقبل ملفات PHP و ZIP فقط', () => {
  assert.equal(isAllowedFile('index.php', 'php'), true);
  assert.equal(isAllowedFile('app.zip', 'php'), true);
  assert.equal(isAllowedFile('bot.py', 'php'), false);
  assert.equal(isAllowedFile('run.sh', 'php'), false);
});

test('يتعرف على ملف التشغيل', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-entry-'));
  fs.writeFileSync(path.join(dir, 'bot.php'), '<?php echo 1;');
  assert.equal(detectEntry(dir, 'php'), 'bot.php');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('رفع ملف PHP ثم توكن ثم تشغيل ثم إيقاف ثم حذف', async (t) => {
  const { ctx, bot, spawns } = setup();
  t.after(() => ctx.__cleanup());

  const uploadCtx = createFakeCtx({ from: { id: USER }, chat: { id: 500, type: 'private' } });
  uploadCtx.message.document = { file_id: 'p1', file_name: 'index.php', file_size: 50 };
  await bot.__ons.get('document')[0](uploadCtx);

  const project = ctx.db.get('SELECT * FROM projects ORDER BY id DESC LIMIT 1');
  assert.equal(project.entry, 'index.php');
  assert.equal(project.status, 'awaiting_token');

  const tokenCtx = createFakeCtx({ from: { id: USER }, chat: { id: 500, type: 'private' } });
  tokenCtx.message.text = '123456789:AAaaBBccDDeeFFggHHiiJJkkLLmmNNooPP';
  await bot.__ons.get('text')[0](tokenCtx);

  const running = ctx.db.get('SELECT * FROM projects WHERE id = ?', project.id);
  assert.equal(running.status, 'running');
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].bin, 'php', 'يُشغَّل بـ php');
  assert.ok(String(spawns[0].args[0]).endsWith('index.php'));

  // إيقاف
  const stopCtx = createFakeCtx({ from: { id: USER }, callbackQuery: { data: `mh:stop:${project.id}`, message: { message_id: 1 } } });
  await bot.__ons.get('callback_query')[0](stopCtx);
  assert.equal(ctx.db.get('SELECT status FROM projects WHERE id = ?', project.id).status, 'stopped');

  // حذف
  const delCtx = createFakeCtx({ from: { id: USER }, callbackQuery: { data: `mh:del:${project.id}`, message: { message_id: 1 } } });
  await bot.__ons.get('callback_query')[0](delCtx);
  assert.equal(ctx.db.get('SELECT COUNT(*) AS c FROM projects').c, 0);
  assert.ok(!fs.existsSync(project.dir), 'مجلد المشروع حُذف');
});

test('القائمة تعرض المشاريع وتحمي ملكيتها', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run(
    "INSERT INTO projects (owner_id, name, dir, entry, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    String(USER), 'مشروعي', ctx.instance.dataDir, 'index.php', 'stopped', new Date().toISOString(), new Date().toISOString()
  );
  const listCtx = createFakeCtx({ from: { id: USER }, chat: { id: 500, type: 'private' } });
  await bot.invokeCommand('projects', listCtx);
  assert.ok(listCtx.__sent.some((m) => String(m.text).includes('مشروعي')), 'القائمة تعرض المشروع');

  const id = ctx.db.get('SELECT id FROM projects LIMIT 1').id;
  const intruder = createFakeCtx({ from: { id: 100000002 }, callbackQuery: { data: `mh:stop:${id}`, message: { message_id: 1 } } });
  await bot.__ons.get('callback_query')[0](intruder);
  assert.equal(ctx.db.get('SELECT status FROM projects WHERE id = ?', id).status, 'stopped', 'لم يُوقفه غريب');
});
