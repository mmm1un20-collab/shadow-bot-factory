'use strict';
/**
 * اختبارات قالب إدارة المجموعات: العقد، رفض غير المشرفين،
 * وتأكيد /del حتى لو كانت رسالة الأمر محذوفة.
 * الاختبارات التفصيلية الأصلية للمؤلف في tests/external/group-admin.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

const ADMIN_ID = 100000001;
const MEMBER_ID = 100000002;

function setup() {
  const ctx = createTestContext();
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

function groupCtx(userId, replyTo) {
  const c = createFakeCtx({ from: { id: userId }, chat: { id: -100123, type: 'supergroup' } });
  c.message.message_id = 900;
  if (replyTo) c.message.reply_to_message = { message_id: replyTo, from: { id: MEMBER_ID, is_bot: false } };
  return c;
}

test('يطابق العقد', () => {
  assert.equal(template.id, 'group-admin');
  assert.equal(typeof template.register, 'function');
});

test('غير المشرف لا يستطيع الحذف', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  bot.telegram.getChatMember = async () => ({ status: 'member', user: { id: MEMBER_ID } });
  const c = groupCtx(MEMBER_ID, 555);
  await bot.invokeCommand('del', c);
  assert.ok(c.__sent.some((m) => String(m.text).includes('مشرف')), 'رسالة رفض واضحة');
  assert.equal(bot.__telegramCalls.filter((x) => x.method === 'deleteMessage').length, 0);
});

test('المشرف يحذف الرسالة ويصله تأكيد حتى لو فشل حذف رسالة الأمر', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  bot.telegram.getChatMember = async () => ({ status: 'administrator', can_delete_messages: true, user: { id: ADMIN_ID } });
  // حذف رسالة الأمر (900) يفشل، حذف الرسالة المردود عليها (555) ينجح
  bot.telegram.deleteMessage = async (chatId, messageId) => {
    bot.__telegramCalls.push({ method: 'deleteMessage', chatId, messageId });
    if (messageId === 900) throw new Error('message to delete not found');
    return true;
  };
  const c = groupCtx(ADMIN_ID, 555);
  await bot.invokeCommand('del', c);
  assert.ok(bot.__telegramCalls.some((x) => x.method === 'deleteMessage' && x.messageId === 555), 'تم حذف الرسالة المستهدفة');
  assert.ok(c.__sent.some((m) => String(m.text).includes('تم حذف الرسالة')), 'التأكيد وصل');
});

test('فشل حذف الرسالة المستهدفة يعطي رسالة واضحة بدل تأكيد كاذب', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  bot.telegram.getChatMember = async () => ({ status: 'administrator', can_delete_messages: true });
  bot.telegram.deleteMessage = async () => { throw new Error('message to delete not found'); };
  const c = groupCtx(ADMIN_ID, 555);
  await bot.invokeCommand('del', c);
  assert.ok(c.__sent.some((m) => String(m.text).includes('مش قادر أحذف')));
  assert.ok(!c.__sent.some((m) => String(m.text).includes('تم حذف الرسالة')), 'لا يدّعي النجاح');
});
