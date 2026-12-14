'use strict';
/**
 * tests/harness/app.js - بيئة اختبار المسار الكامل.
 * يبني البوت الحقيقي بـ createMainBot، يلتقط المعالجات المسجّلة فعلياً، ويعطيك
 * دوال ضغط زر / إرسال نص / /start تمشي على نفس الكود الإنتاجي بدون شبكة.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Telegraf } = require('telegraf');
const { buildConfig } = require('../../config');
const { openDatabase } = require('../../database/driver');
const { applyMigrations } = require('../../database/migrations');
const templateService = require('../../services/templateService');
const { createMainBot } = require('../../core/bot');
const { createFakeCtx } = require('./bot');

const ADMIN_TG = 100000001;
const USER_TG = 100000002;
const OTHER_TG = 100000003;
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function setup(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-pipe-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: String(ADMIN_TG),
    ENCRYPTION_KEY: 'test-key-0123456789-abcdefghijklmnop',
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
    HOSTING_MODE: 'process',
    DOCKER_ENABLED: 'false',
    ...(overrides.env || {}),
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', '..', 'templates'));
  templateService.ensureBuiltinTemplates(db);
  const started = [];
  // صف خادم حقيقي حتى تنجح مفاتيح الربط (hosting_server_id) عند إنشاء بوت
  const server = require('../../services/hostingService').ensureDefaultServer(db, config, 'process');
  const pm = {
    hosting: { available: true, driver: 'process', runtimes: { node: true, python: true, php: true }, reason: '' },
    server,
    isAvailable: () => true,
    start: async (instanceId) => { started.push(instanceId); return { ok: true, status: 'running', message: 'ok', instanceId }; },
    stop: async () => ({ ok: true }),
    restart: async () => ({ ok: true }),
    status: async () => ({ status: 'stopped', alive: false, rssMb: 0, uptimeMs: 0, restartCount: 0 }),
  };

  // نلتقط المعالجات المسجّلة فعلياً على البوت (نفس الكود الإنتاجي)
  const registered = { commands: new Map(), starts: [], texts: [], callbackQueries: [] };
  const originalCommand = Telegraf.prototype.command;
  const originalStart = Telegraf.prototype.start;
  const originalOn = Telegraf.prototype.on;
  Telegraf.prototype.command = function patchedCommand(names, handler) {
    for (const name of Array.isArray(names) ? names : [names]) registered.commands.set(String(name), handler);
    return originalCommand.call(this, names, handler);
  };
  Telegraf.prototype.start = function patchedStart(handler) {
    registered.starts.push(handler);
    return originalStart.call(this, handler);
  };
  Telegraf.prototype.on = function patchedOn(event, handler) {
    if (event === 'text') registered.texts.push(handler);
    if (event === 'callback_query') registered.callbackQueries.push(handler);
    return originalOn.call(this, event, handler);
  };
  const { bot, deps } = createMainBot({ db, config, logger: silentLogger, pm });
  Telegraf.prototype.command = originalCommand;
  Telegraf.prototype.start = originalStart;
  Telegraf.prototype.on = originalOn;

  // لا شبكة: اعتراض نداءات Telegram API ودوال التحقق من التوكن
  const calls = [];
  bot.telegram.callApi = async (method, payload = {}) => {
    calls.push({ method, payload });
    if (method === 'getMe') return { id: 1, is_bot: true, username: 'factory_bot', first_name: 'Factory' };
    return { message_id: calls.length, date: Math.floor(Date.now() / 1000), chat: { id: payload.chat_id || 1, type: 'private' } };
  };
  const validated = [];
  deps.services.tokens.validateToken = async (token) => {
    validated.push(token);
    if (overrides.tokenValid === false) return { ok: false, code: 'INVALID_TOKEN', message: 'توكن غير صالح' };
    return { ok: true, bot: { id: 555001, username: 'code_bot', firstName: 'Code' } };
  };
  deps.services.tokens.resetWebhook = async () => ({ ok: true });

  const sessions = new Map();
  function ctxFor(fromId, { text = '', data = null } = {}) {
    const user = deps.services.users.ensureUser(db, { telegramId: String(fromId), firstName: 'مستخدم' });
    const ctx = createFakeCtx({
      from: { id: fromId },
      chat: { id: fromId, type: 'private' },
      state: { user, isAdmin: String(fromId) === String(ADMIN_TG) },
    });
    ctx.message.text = text;
    ctx.session = sessions.get(fromId) || { step: null, data: {}, nav: [] };
    if (data) ctx.callbackQuery = { data, message: { message_id: 500, chat: { id: fromId, type: 'private' } } };
    return ctx;
  }
  function persist(fromId, ctx) { sessions.set(fromId, ctx.session); return ctx; }

  async function pressButton(fromId, data) {
    const ctx = ctxFor(fromId, { data });
    let handled = false;
    try {
      handled = await deps.router.dispatch(ctx);
    } catch (err) {
      ctx.__thrown = err;
    }
    persist(fromId, ctx);
    return { ctx, handled };
  }

  async function sendText(fromId, text) {
    const ctx = ctxFor(fromId, { text });
    const handler = ctx.session && ctx.session.step ? deps.textSteps.get(ctx.session.step) : null;
    if (handler) await handler(ctx, text, deps);
    else for (const fn of registered.texts) await fn(ctx, async () => {});
    persist(fromId, ctx);
    return ctx;
  }

  async function sendStart(fromId) {
    const ctx = ctxFor(fromId);
    for (const fn of registered.starts) await fn(ctx, async () => {});
    persist(fromId, ctx);
    return ctx;
  }

  function cleanup() {
    try { db.close(); } catch (_) { /* تجاهل */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { dir, db, config, bot, deps, calls, pm, started, validated, registered, sendStart, sendText, pressButton, cleanup };
}

function lastText(ctx) {
  const all = [...(ctx.__sent || []), ...(ctx.__edits || [])];
  return all.length ? String(all[all.length - 1].text || '') : '';
}

function texts(ctx) {
  return [...(ctx.__sent || []), ...(ctx.__edits || [])].map((m) => String(m.text || '')).join('\n');
}

function lastMarkup(ctx) {
  const all = [...(ctx.__sent || []), ...(ctx.__edits || [])];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const markup = all[i] && all[i].params && all[i].params.reply_markup;
    if (markup) return JSON.stringify(markup);
  }
  return '';
}

module.exports = { setup, lastText, lastMarkup, texts, ADMIN_TG, USER_TG, OTHER_TG, silentLogger };
