'use strict';
/**
 * اختبارات بوت الدعم: فتح محادثة، إشعار الدعم، قبول، رد مرتبط بالمحادثة، ومنع الاختلاط.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

const OWNER = 100000001;
const USER_A = 100000002;
const USER_B = 100000003;

function setup() {
  const ctx = createTestContext();
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

test('يطابق العقد', () => {
  assert.equal(template.id, 'support');
  assert.equal(typeof template.register, 'function');
});

test('رسالة المستخدم تفتح محادثة وتُشعر الدعم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const userCtx = createFakeCtx({ from: { id: USER_A } });
  userCtx.message.text = 'عندي مشكلة';
  await bot.__ons.get('text')[0](userCtx);

  const conversation = ctx.db.get('SELECT * FROM sup_conversations');
  assert.equal(conversation.user_id, String(USER_A));
  assert.equal(conversation.status, 'pending');
  const calls = bot.__telegramCalls.filter((c) => c.method === 'sendMessage');
  assert.ok(calls.some((c) => String(c.text).includes('طلب محادثة جديد')));
  assert.ok(userCtx.__sent.some((m) => String(m.text).includes('تم إرسال طلبك')));
});

test('قبول الطلب ثم الرد يصل لصاحب المحادثة فقط', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const userCtx = createFakeCtx({ from: { id: USER_A } });
  userCtx.message.text = 'سؤال';
  await bot.__ons.get('text')[0](userCtx);
  const conversation = ctx.db.get('SELECT * FROM sup_conversations');

  const cb = bot.__ons.get('callback_query')[0];
  const acceptCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: `sp:accept:${conversation.id}`, message: { message_id: 1 } } });
  await cb(acceptCtx);
  assert.equal(ctx.db.get('SELECT status FROM sup_conversations WHERE id = ?', conversation.id).status, 'open');

  // فتح المحادثة ثم الرد
  const openCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: `sp:open:${conversation.id}`, message: { message_id: 1 } } });
  await cb(openCtx);
  const replyCtx = createFakeCtx({ from: { id: OWNER } });
  replyCtx.message.text = 'أهلاً، كيف أساعدك؟';
  await bot.__ons.get('text')[0](replyCtx);

  const sent = bot.__telegramCalls.filter((c) => c.method === 'sendMessage' && c.chatId === String(USER_A));
  assert.ok(sent.some((c) => String(c.text).includes('أهلاً، كيف أساعدك؟')));
  const messages = ctx.db.all('SELECT * FROM sup_messages WHERE conversation_id = ?', conversation.id);
  assert.ok(messages.some((m) => m.sender === 'support'));
});

test('الدعم لا يستطيع الرد بدون فتح محادثة (منع الاختلاط)', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const ownerCtx = createFakeCtx({ from: { id: OWNER } });
  ownerCtx.message.text = 'رد بدون محادثة';
  await bot.__ons.get('text')[0](ownerCtx);
  assert.ok(ownerCtx.__sent.some((m) => String(m.text).includes('/inbox')));
  assert.equal(bot.__telegramCalls.filter((c) => c.method === 'sendMessage').length, 0);
});

test('المستخدم العادي لا يرى لوحة الدعم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const userCtx = createFakeCtx({ from: { id: USER_B } });
  await bot.invokeCommand('inbox', userCtx);
  assert.ok(userCtx.__sent.some((m) => String(m.text).includes('فريق الدعم فقط')));
});
