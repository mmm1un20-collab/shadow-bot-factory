'use strict';
/**
 * اختبارات قالب الملفات: تسجيل، بحث بالاسم والوسوم، عزل المستخدمين،
 * والتزامن (تحديثان متزامنان لا يضيّعان سجلاً).
 * الاختبارات التفصيلية الأصلية للمؤلف في tests/external/files.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

const USER_A = 100000001;
const USER_B = 100000002;

function setup() {
  const ctx = createTestContext();
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

function fileCtx(userId, name, size = 1024, id = 'f1') {
  const c = createFakeCtx({ from: { id: userId }, chat: { id: 500, type: 'private' } });
  c.message.document = { file_id: id, file_unique_id: id + '-u', file_name: name, file_size: size, mime_type: 'text/plain' };
  return c;
}

async function registerFile(bot, userId, name, id) {
  const c = fileCtx(userId, name, 1024, id);
  await bot.__ons.get('document')[0](c);
  return c;
}

test('يطابق العقد ويسجّل أوامر البحث والوسوم', () => {
  const { ctx, bot } = setup();
  assert.equal(template.id, 'files');
  assert.ok(bot.__commands.has('search'), '/search مسجّل');
  assert.ok(bot.__commands.has('tag'), '/tag مسجّل');
  assert.ok(bot.__commands.has('files'));
  ctx.__cleanup();
});

test('تسجيل ملف ثم البحث بالاسم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  await registerFile(bot, USER_A, 'فاتورة-يناير.pdf', 'a1');
  await registerFile(bot, USER_A, 'صورة-شهادة.jpg', 'a2');

  const searchCtx = createFakeCtx({ from: { id: USER_A }, chat: { id: 500, type: 'private' } });
  searchCtx.match = 'فاتورة';
  await bot.invokeCommand('search', searchCtx);
  const reply = searchCtx.__sent.map((m) => String(m.text)).join('\n');
  assert.ok(reply.includes('فاتورة-يناير'), 'وجد الملف بالاسم');
  assert.ok(!reply.includes('صورة-شهادة'), 'لا يعرض غير المطابق');
});

test('الوسوم تُضاف ويبحث بها', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  await registerFile(bot, USER_A, 'scan.pdf', 'a1');

  const tagCtx = createFakeCtx({ from: { id: USER_A }, chat: { id: 500, type: 'private' } });
  tagCtx.match = '1 فواتير #مهم';
  await bot.invokeCommand('tag', tagCtx);
  assert.ok(tagCtx.__sent.some((m) => String(m.text).includes('فواتير')));

  const searchCtx = createFakeCtx({ from: { id: USER_A }, chat: { id: 500, type: 'private' } });
  searchCtx.match = 'مهم';
  await bot.invokeCommand('search', searchCtx);
  assert.ok(searchCtx.__sent.some((m) => String(m.text).includes('scan.pdf')), 'وجد بالوسم');
});

test('البحث لا يرى ملفات مستخدم آخر', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  await registerFile(bot, USER_A, 'خاص-أ.pdf', 'a1');

  const otherCtx = createFakeCtx({ from: { id: USER_B }, chat: { id: 500, type: 'private' } });
  otherCtx.match = 'خاص';
  await bot.invokeCommand('search', otherCtx);
  const reply = otherCtx.__sent.map((m) => String(m.text)).join('\n');
  assert.ok(!reply.includes('خاص-أ'), 'لا يرى ملفات غيره');
});

test('تحديثان متزامنان لا يضيّعان سجلاً', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const handler = bot.__ons.get('document')[0];
  await Promise.all([
    handler(fileCtx(USER_A, 'one.pdf', 1024, 'f1')),
    handler(fileCtx(USER_A, 'two.pdf', 1024, 'f2')),
    handler(fileCtx(USER_A, 'three.pdf', 1024, 'f3')),
  ]);
  const listCtx = createFakeCtx({ from: { id: USER_A }, chat: { id: 500, type: 'private' } });
  await bot.invokeCommand('files', listCtx);
  const reply = listCtx.__sent.map((m) => String(m.text)).join('\n');
  assert.ok(reply.includes('one.pdf') && reply.includes('two.pdf') && reply.includes('three.pdf'), `السجل: ${reply}`);
});
