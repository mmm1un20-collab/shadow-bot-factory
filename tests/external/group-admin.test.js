'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const template = require('../../templates/group-admin/index.js');
const { createMockBot, createRepos, createRegisterCtx, createUpdate } = require('./helpers/harness.js');

const CHAT = -1001234567890;
const ADMIN = 111111111;
const MEMBER = 222222222;
const OTHER = 333333333;

function setup(options) {
  const opts = options || {};
  const mock = createMockBot({ members: opts.members || { [ADMIN]: 'creator' }, failOn: opts.failOn });
  const repo = createRepos();
  const { ctx, logLines } = createRegisterCtx({
    repos: repo.repos,
    isAdmin: opts.isAdmin,
    templateId: 'group-admin'
  });
  template.register(mock.bot, ctx);
  return { mock, repo, ctx, logLines, handlers: mock.handlers };
}

function replyMessage(fromId, messageId) {
  return {
    message_id: messageId,
    from: { id: fromId, is_bot: false, first_name: 'عضو' },
    text: 'رسالة'
  };
}

test('القالب بيسجّل الأوامر المطلوبة', () => {
  const { handlers } = setup();
  for (const name of ['ban', 'kick', 'unban', 'mute', 'unmute', 'warn', 'warns', 'pin', 'del', 'help']) {
    assert.equal(typeof handlers.command[name], 'function', 'الأمر ' + name + ' مش مسجّل');
  }
});

test('عضو عادي ميقدرش يحظر حد', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [MEMBER]: 'member' } });
  const { ctx, replies } = createUpdate({
    from: { id: MEMBER },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(replies[0].text, /للمشرفين/);
});

test('مشرف بيحظر عضو بالرد على رسالته', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ctx);
  const calls = mock.called('banChatMember');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], CHAT);
  assert.equal(calls[0].args[1], OTHER);
  assert.match(replies[0].text, /تم حظر/);
});

test('مشرف بيحظر بالآيدي من غير رد', async () => {
  const { handlers, mock } = setup({
    members: { [ADMIN]: { status: 'administrator', can_restrict_members: true }, [OTHER]: 'member' }
  });
  const { ctx } = createUpdate({ from: { id: ADMIN }, match: String(OTHER) });
  await handlers.command.ban(ctx);
  const calls = mock.called('banChatMember');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], OTHER);
});

test('مشرف ميقدرش يطبق الأمر على مشرف تاني', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'administrator' } });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 42) }
  });
  await handlers.command.ban(ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(replies[0].text, /على مشرف/);
});

test('الطرد بيحظر وبعدين يفك الحظر', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  const { ctx } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 43) }
  });
  await handlers.command.kick(ctx);
  assert.equal(mock.called('banChatMember').length, 1);
  assert.equal(mock.called('unbanChatMember').length, 1);
});

test('الكتم بيضبط الصلاحيات ومدة صحيحة', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  const before = Math.floor(Date.now() / 1000);
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    match: '30',
    message: { reply_to_message: replyMessage(OTHER, 44) }
  });
  await handlers.command.mute(ctx);
  const calls = mock.called('restrictChatMember');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], OTHER);
  assert.equal(calls[0].args[2].can_send_messages, false);
  const until = calls[0].args[3].until_date;
  assert.ok(until >= before + 29 * 60 && until <= before + 31 * 60, 'مدة الكتم غلط');
  assert.match(replies[0].text, /تم كتم/);
});

test('مدة كتم غير صالحة بترجع رسالة وضوح', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    match: 'abc',
    message: { reply_to_message: replyMessage(OTHER, 45) }
  });
  await handlers.command.mute(ctx);
  assert.equal(mock.called('restrictChatMember').length, 0);
  assert.match(replies[0].text, /مدة الكتم/);
});

test('التحذير بيتخزن بمفتاح فيه المحادثة والعضو ومن غير وسيط نسخة', async () => {
  const { handlers, repo } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  const { ctx } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 46) }
  });
  await handlers.command.warn(ctx);
  const sets = repo.calls.filter((call) => call.name === 'settings.set');
  assert.equal(sets.length, 1);
  assert.equal(sets[0].args.length, 2, 'settings.set لازم تاخد مفتاح وقيمة بس');
  assert.equal(sets[0].args[0], 'w:' + CHAT + ':' + OTHER);
  assert.equal(sets[0].args[1], '1');
  const gets = repo.calls.filter((call) => call.name === 'settings.get');
  for (const call of gets) assert.equal(call.args.length, 1, 'settings.get لازم تاخد مفتاح بس');
});

test('التحذيرات بتتراكم وتوصل للحد', async () => {
  const { handlers, repo } = setup({ members: { [ADMIN]: 'creator', [OTHER]: 'member' } });
  for (let i = 0; i < 3; i += 1) {
    const { ctx } = createUpdate({
      from: { id: ADMIN },
      message: { reply_to_message: replyMessage(OTHER, 50 + i) }
    });
    await handlers.command.warn(ctx);
  }
  assert.equal(repo.store.get('w:' + CHAT + ':' + OTHER), '3');
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 60) }
  });
  await handlers.command.warn(ctx);
  assert.match(replies[0].text, /4\/3/);
});

test('تثبيت الرسالة المردود عليها', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator' } });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 55) }
  });
  await handlers.command.pin(ctx);
  const calls = mock.called('pinChatMessage');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], 55);
  assert.equal(calls[0].args[2].disable_notification, true);
  assert.match(replies[0].text, /تم تثبيت/);
});

test('حذف الرسالة المردود عليها والأمر نفسه', async () => {
  const { handlers, mock } = setup({ members: { [ADMIN]: 'creator' } });
  const { ctx } = createUpdate({
    from: { id: ADMIN },
    message: { message_id: 77, reply_to_message: replyMessage(OTHER, 55) }
  });
  await handlers.command.del(ctx);
  const ids = mock.called('deleteMessage').map((call) => call.args[1]);
  assert.deepEqual(ids, [55, 77]);
});

test('الأوامر في الخاص بترجع رسالة إنها للمجموعات', async () => {
  const { handlers, mock } = setup({ members: {} });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    chat: { id: ADMIN, type: 'private' },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(replies[0].text, /جوه المجموعات/);
});

test('ADMIN_ID على السيرفر مش بيتجاوز صلاحيات المجموعة', async () => {
  const { handlers, mock } = setup({
    members: { [ADMIN]: 'member', [OTHER]: 'member' },
    isAdmin: async (userId) => userId === ADMIN
  });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ctx);
  assert.equal(mock.called('banChatMember').length, 0, 'ADMIN_ID مينفعش يحظر من غير صلاحية المجموعة');
  assert.match(replies[0].text, /للمشرفين/);
});

test('مشرف من غير صلاحية التقييد ميقدرش يكتم', async () => {
  const { handlers, mock } = setup({
    members: {
      [ADMIN]: { status: 'administrator', can_restrict_members: false, can_delete_messages: true },
      [OTHER]: 'member'
    }
  });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    match: '30',
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.mute(ctx);
  assert.equal(mock.called('restrictChatMember').length, 0);
  assert.match(replies[0].text, /صلاحية/);
  assert.match(replies[0].text, /حظر وتقييد/);
});

test('مشرف عنده تقييد بس ميقدرش يحذف رسالة', async () => {
  const { handlers, mock } = setup({
    members: {
      [ADMIN]: { status: 'administrator', can_restrict_members: true, can_delete_messages: false },
      [OTHER]: 'member'
    }
  });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { message_id: 77, reply_to_message: replyMessage(OTHER, 55) }
  });
  await handlers.command.del(ctx);
  assert.equal(mock.called('deleteMessage').length, 0);
  assert.match(replies[0].text, /حذف الرسائل/);
});

test('مشرف عنده تثبيت بس ميقدرش يحظر', async () => {
  const { handlers, mock } = setup({
    members: {
      [ADMIN]: { status: 'administrator', can_pin_messages: true, can_restrict_members: false },
      [OTHER]: 'member'
    }
  });
  const ban = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ban.ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(ban.replies[0].text, /حظر وتقييد/);

  const pin = createUpdate({
    from: { id: ADMIN },
    message: { message_id: 78, reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.pin(pin.ctx);
  assert.equal(mock.called('pinChatMessage').length, 1);
});

test('فشل تليجرام بيتسجل من غير أسرار وبيرد برسالة مفهومة', async () => {
  const { handlers, logLines } = setup({
    members: { [ADMIN]: 'creator', [OTHER]: 'member' },
    failOn: { banChatMember: new Error('Bad Request: not enough rights') }
  });
  const { ctx, replies } = createUpdate({
    from: { id: ADMIN },
    message: { reply_to_message: replyMessage(OTHER, 41) }
  });
  await handlers.command.ban(ctx);
  assert.match(replies[0].text, /حصل خطأ/);
  const errors = logLines.filter((line) => line.level === 'error');
  assert.equal(errors.length, 1);
  assert.ok(!/not enough rights/.test(errors[0].message), 'اللوج مينفعش يحمل تفاصيل تليجرام');
});

test('أمر المساعدة بيعرض الأوامر', async () => {
  const { handlers } = setup();
  const { ctx, replies } = createUpdate({ from: { id: MEMBER } });
  await handlers.command.help(ctx);
  assert.match(replies[0].text, /\/ban/);
  assert.match(replies[0].text, /\/mute/);
});
