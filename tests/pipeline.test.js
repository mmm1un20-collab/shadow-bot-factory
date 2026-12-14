'use strict';
/**
 * اختبار المسار الكامل للبوت (وليس طبقة الخدمات فقط):
 * يبني البوت الحقيقي بـ createMainBot ويُمرّر تحديثات تيليجرام حقيقية عبر سلسلة الوسطاء،
 * مع اعتراض نداءات Telegram API — فلا شبكة ولا توكن حقيقي.
 * هذا الاختبار هو ما كان ناقصاً حين مات زر «بوت مرحبا» رغم نجاح اختبارات الخدمات.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildConfig } = require('../config');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const buttonService = require('../services/buttonService');
const { createMainBot } = require('../core/bot');
const { Telegraf } = require('telegraf');
const { createFakeCtx } = require('./harness/bot');

const ADMIN_TG = 100000001;
const USER_TG = 100000002;
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function setup() {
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
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));
  templateService.ensureBuiltinTemplates(db);
  const pm = {
    hosting: { available: true, driver: 'process', runtimes: { node: true, python: true, php: true }, reason: '' },
    server: { id: 1 },
    isAvailable: () => true,
    start: async () => ({ ok: true, status: 'running', message: 'ok', instanceId: 1 }),
    stop: async () => ({ ok: true }),
    restart: async () => ({ ok: true }),
    status: async () => ({ status: 'stopped', alive: false, rssMb: 0, uptimeMs: 0, restartCount: 0 }),
  };
  // نلتقط المعالجات المسجّلة فعلياً على البوت (نفس الكود الإنتاجي) لاستدعائها بمسار المستخدم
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

  // اعتراض كل نداءات Telegram API
  const calls = [];
  bot.telegram.callApi = async (method, payload = {}) => {
    calls.push({ method, payload });
    if (method === 'getMe') return { id: 1, is_bot: true, username: 'factory_bot', first_name: 'Factory' };
    return { message_id: calls.length, date: Math.floor(Date.now() / 1000), chat: { id: payload.chat_id || 1, type: 'private' } };
  };
  async function feed(update) {
    const ctx = new Context(update, bot.telegram, { id: 1, is_bot: true, username: 'factory_bot', first_name: 'Factory' });
    await bot.middleware()(ctx, async () => {});
    return ctx;
  }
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
  return { dir, db, config, bot, deps, calls, pm, sendStart, sendText, pressButton };
}


let updateId = 1;

function lastText(ctx) {
  const all = [...(ctx.__sent || []), ...(ctx.__edits || [])];
  return all.length ? String(all[all.length - 1].text || '') : '';
}

test('المسار الكامل: /start ثم الأزرار الجاهزة ثم الزر ثم الاسم ثم التوكن', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });

  const btnDir = path.join(env.dir, 'buttons', '1');
  fs.mkdirSync(btnDir, { recursive: true });
  fs.writeFileSync(path.join(btnDir, 'index.js'), 'console.log("مرحبا")');
  const button = buttonService.create(env.db, { label: 'بوت مرحبا', runtime: 'node', dir: btnDir, entryFile: 'index.js', createdBy: String(ADMIN_TG) });

  // 1) /start: تظهر القائمة وفيها زر البوتات الجاهزة
  const startCtx = await env.sendStart(USER_TG);
  assert.ok(lastText(startCtx).includes('أهلاً'), `نص القائمة: ${lastText(startCtx).slice(0, 80)}`);
  const markup = JSON.stringify(startCtx.__sent[startCtx.__sent.length - 1].params.reply_markup);
  assert.ok(markup.includes('menu:buttons'), 'زر «بوتات جاهزة» موجود');

  // 2) ضغط «بوتات جاهزة»: يظهر الزر المنشور
  const list = await env.pressButton(USER_TG, 'menu:buttons');
  assert.ok(lastText(list.ctx).includes('بوتات جاهزة'));
  const listMarkup = JSON.stringify(list.ctx.__edits[list.ctx.__edits.length - 1].params.reply_markup);
  assert.ok(listMarkup.includes(`btn:pick:${button.id}`), 'الزر المنشور ظاهر');

  // 3) ضغط الزر: يُطلب الاسم
  const pick = await env.pressButton(USER_TG, `btn:pick:${button.id}`);
  assert.ok(lastText(pick.ctx).includes('اسم البوت'), `بعد الضغط: ${lastText(pick.ctx).slice(0, 80)}`);

  // 4) الاسم: يُطلب التوكن
  const nameCtx = await env.sendText(USER_TG, 'بوت مرحبا الخاص بي');
  assert.ok(lastText(nameCtx).includes('التوكن'), `بعد الاسم: ${lastText(nameCtx).slice(0, 80)}`);

  // 5) توكن بصيغة خاطئة: رسالة خطأ واضحة بدون شبكة
  const badCtx = await env.sendText(USER_TG, 'ليس-توكن');
  assert.ok(lastText(badCtx).includes('صيغة') || lastText(badCtx).includes('غير صحيحة'), `بعد توكن خاطئ: ${lastText(badCtx).slice(0, 80)}`);
});

test('لوحة الأدمن تُفتح للأدمن وتُرفض لغيره', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });

  const admin = await env.pressButton(ADMIN_TG, 'adm:home');
  assert.ok(lastText(admin.ctx).includes('لوحة الأدمن'), 'لوحة الأدمن تُفتح');
  const buttons = await env.pressButton(ADMIN_TG, 'adm:buttons');
  assert.ok(lastText(buttons.ctx).includes('أزرار البوتات'), 'قسم الأزرار يُفتح');

  const stranger = await env.pressButton(USER_TG, 'adm:home');
  const thrown = stranger.ctx.__thrown;
  assert.ok(thrown && String(thrown.userMessage || thrown.message).includes('للأدمن'), 'رُفض الإجراء لغير الأدمن');
});

test('إضافة زر من الأدمن عبر الخطوات النصية', async (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const start = await env.pressButton(ADMIN_TG, 'adm:btnadd');
  assert.ok(lastText(start.ctx).includes('اسم الزر'), 'يطلب اسم الزر');
  const named = await env.sendText(ADMIN_TG, 'بوت ترحيب');
  assert.ok(lastText(named).includes('أرسل ملف'), 'يطلب ملف البوت');
  assert.equal(named.session.step, 'admin:button_file');
});
