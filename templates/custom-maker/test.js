'use strict';
/**
 * اختبارات صانع البوتات المخصصة: إضافة زر وأمر، ظهورهما للمستخدم، حماية صلاحيات المالك.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

function setup() {
  const ctx = createTestContext();
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

const OWNER = 100000001;
const STRANGER = 100000002;

test('يطابق العقد', () => {
  assert.equal(template.id, 'custom-maker');
  assert.equal(typeof template.register, 'function');
});

test('المالك يضيف زراً ويظهر للمستخدم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const cb = bot.__ons.get('callback_query')[0];
  const text = bot.__ons.get('text')[0];

  const ownerCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: 'cm:addbutton', message: { message_id: 1 } } });
  await cb(ownerCtx);
  const labelCtx = createFakeCtx({ from: { id: OWNER } });
  labelCtx.message.text = '📞 تواصل';
  await text(labelCtx);
  const replyCtx = createFakeCtx({ from: { id: OWNER } });
  replyCtx.message.text = 'راسلنا على @support';
  await text(replyCtx);

  const button = ctx.db.get('SELECT * FROM cm_buttons');
  assert.equal(button.label, '📞 تواصل');

  const userCtx = createFakeCtx({ from: { id: STRANGER } });
  await bot.invokeStart(userCtx);
  const markup = userCtx.__sent[0].params.reply_markup.inline_keyboard;
  assert.equal(markup[0][0].text, '📞 تواصل');

  const pressCtx = createFakeCtx({ from: { id: STRANGER }, callbackQuery: { data: `cm:btn:${button.id}`, message: { message_id: 1 } } });
  await cb(pressCtx);
  assert.ok(pressCtx.__sent.some((m) => m.text === 'راسلنا على @support'));
});

test('غير المالك لا يستطيع فتح لوحة التحكم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const stranger = createFakeCtx({ from: { id: STRANGER } });
  await bot.invokeCommand('admin', stranger);
  assert.ok(stranger.__sent.some((m) => String(m.text).includes('مالك البوت')));
});

test('أمر مضاف يعمل تلقائياً', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run('INSERT INTO cm_commands (command, reply_text) VALUES (?, ?)', 'about', 'بوت تجريبي');
  const userCtx = createFakeCtx({ from: { id: STRANGER } });
  userCtx.message.text = '/about';
  await bot.__ons.get('text')[0](userCtx);
  assert.ok(userCtx.__sent.some((m) => m.text === 'بوت تجريبي'));
});

test('تصفير الكل يحذف الأزرار والأوامر', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run('INSERT INTO cm_buttons (label, reply_text, position) VALUES (?, ?, ?)', 'زر', 'رد', 1);
  ctx.db.run('INSERT INTO cm_commands (command, reply_text) VALUES (?, ?)', 'x', 'y');
  const ownerCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: 'cm:reset', message: { message_id: 1 } } });
  await bot.__ons.get('callback_query')[0](ownerCtx);
  assert.equal(ctx.db.all('SELECT * FROM cm_buttons').length, 0);
  assert.equal(ctx.db.all('SELECT * FROM cm_commands').length, 0);
});
