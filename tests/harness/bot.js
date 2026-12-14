'use strict';
/**
 * tests/harness/bot.js - بوت وهمي يسجّل المعالجات ويسمح باستدعائها في الاختبارات.
 * يدعم: command, on, action, hears, start, use, catch, telegram.*
 */
const fixtures = require('./fixtures');

function createFakeCtx(overrides = {}) {
  const sent = [];
  const answers = [];
  const edits = [];
  const deleted = [];
  let messageId = 1000;

  const ctx = {
    from: { id: Number(fixtures.OWNER.telegramId), first_name: fixtures.OWNER.firstName, username: fixtures.OWNER.username, ...(overrides.from || {}) },
    chat: { id: 500, type: 'private', ...(overrides.chat || {}) },
    message: { text: '', message_id: 1, ...(overrides.message || {}) },
    session: overrides.session || { step: null, data: {}, nav: [] },
    state: overrides.state || { user: { id: fixtures.OWNER.id, telegram_id: fixtures.OWNER.telegramId }, isAdmin: false },
    callbackQuery: overrides.callbackQuery || null,
    async reply(text, params) {
      messageId += 1;
      sent.push({ text, params });
      return { message_id: messageId };
    },
    async replyWithHTML(text, params) { return this.reply(text, params); },
    async editMessageText(text, params) {
      edits.push({ text, params });
      return { message_id: (this.callbackQuery && this.callbackQuery.message && this.callbackQuery.message.message_id) || 1 };
    },
    async answerCbQuery(text, params) {
      answers.push({ text, params });
      return true;
    },
    async deleteMessage() {
      deleted.push(this.message && this.message.message_id);
      return true;
    },
    telegram: null,
    __sent: sent,
    __answers: answers,
    __edits: edits,
    __deleted: deleted,
  };
  return ctx;
}

function createFakeBot() {
  const commands = new Map();
  const ons = new Map();
  const actions = [];
  const hears = [];
  const starts = [];
  const uses = [];
  const telegramCalls = [];

  const telegram = {
    async sendMessage(chatId, text, params) {
      telegramCalls.push({ method: 'sendMessage', chatId, text, params });
      return { message_id: 1 };
    },
    async getMe() { return { id: 123456, username: 'shadow_test_bot', first_name: 'Shadow' }; },
    async getChatMember() { return { status: 'member' }; },
    async banChatMember() { telegramCalls.push({ method: 'banChatMember' }); return true; },
    async restrictChatMember() { telegramCalls.push({ method: 'restrictChatMember' }); return true; },
    async deleteMessage() { telegramCalls.push({ method: 'deleteMessage' }); return true; },
    async getFileLink() { return { href: 'https://example.invalid/file' }; },
    async setMyCommands() { return true; },
    async sendDocument(chatId, doc, params) { telegramCalls.push({ method: 'sendDocument', chatId, doc, params }); return { message_id: 2 }; },
    async getChat() { return { id: 1, title: 'مجموعة اختبار', type: 'supergroup' }; },
    async getChatAdministrators() { return [{ user: { id: Number(fixtures.OWNER.telegramId) }, status: 'administrator' }]; },
  };

  const bot = {
    telegram,
    command(names, handler) {
      for (const name of Array.isArray(names) ? names : [names]) commands.set(String(name), handler);
      return bot;
    },
    on(event, handler) {
      if (!ons.has(event)) ons.set(event, []);
      ons.get(event).push(handler);
      return bot;
    },
    action(matcher, handler) {
      actions.push({ matcher, handler });
      return bot;
    },
    hears(matcher, handler) {
      hears.push({ matcher, handler });
      return bot;
    },
    start(handler) {
      starts.push(handler);
      return bot;
    },
    use(middleware) {
      uses.push(middleware);
      return bot;
    },
    catch(handler) {
      bot.__catcher = handler;
      return bot;
    },
    __commands: commands,
    __ons: ons,
    __actions: actions,
    __starts: starts,
    __uses: uses,
    __telegramCalls: telegramCalls,

    async invokeCommand(name, ctx) {
      const handler = commands.get(String(name));
      if (!handler) throw new Error(`الأمر ${name} غير مسجّل`);
      return handler(ctx, () => {});
    },
    async invokeText(ctx) {
      const handlers = ons.get('text') || [];
      if (!handlers.length) throw new Error('لا يوجد معالج نصي');
      for (const handler of handlers) await handler(ctx, () => {});
      return ctx;
    },
    async invokeAction(data, ctx) {
      const fakeCtx = ctx || createFakeCtx({ callbackQuery: { data, message: { message_id: 1 } } });
      for (const entry of actions) {
        const matches = typeof entry.matcher === 'string'
          ? entry.matcher === data
          : entry.matcher instanceof RegExp && entry.matcher.test(data);
        if (matches) return entry.handler(fakeCtx, () => {});
      }
      throw new Error(`لا يوجد معالج للزر ${data}`);
    },
    async invokeStart(ctx) {
      if (!starts.length) throw new Error('لا يوجد معالج start');
      return starts[0](ctx, () => {});
    },
  };

  return bot;
}

module.exports = { createFakeBot, createFakeCtx };
