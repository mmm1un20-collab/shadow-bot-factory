'use strict';
/**
 * اختبار القائمة الرئيسية: /start وأزرار القائمة يجب أن تُرسل رسالة حقيقية
 * مع لوحة أزرار، وألا يسقط أي معالج بخطأ.
 * (يمنع تكرار خطأ: mainMenu is not a function or its return value is not iterable)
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
const { createMainBot } = require('../core/bot');
const keyboards = require('../utils/keyboards');
const buttonService = require('../services/buttonService');

const Telegram = require('../node_modules/telegraf/lib/core/network/client').default;

const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function stubPm() {
  return {
    hosting: { available: true, driver: 'process', runtimes: { node: true, python: true }, reason: '' },
    server: { id: 1 },
    isAvailable: () => true,
    start: async () => ({ ok: true, status: 'running', message: 'ok', instanceId: 1 }),
    stop: async () => ({ ok: true, status: 'stopped' }),
    restart: async () => ({ ok: true, status: 'running' }),
    status: () => ({ status: 'stopped', alive: false, rssMb: 0, uptimeMs: 0, restartCount: 0 }),
  };
}

test('mainMenu يعيد صفوفاً (مصفوفة) لا كائن reply_markup', () => {
  const rows = keyboards.mainMenu();
  assert.ok(Array.isArray(rows), 'mainMenu يجب أن يعيد مصفوفة صفوف');
  assert.ok(rows.length >= 4);
  assert.ok(rows.every((row) => Array.isArray(row) && row.length > 0));
  assert.ok(rows.flat().every((b) => b.text && b.callback_data));

});

test('/start وكل أزرار القائمة تعمل عبر مسار البوت الحقيقي', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-menu-'));
  const config = buildConfig({
    BOT_TOKEN: '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi',
    ADMIN_ID: '123456789',
    ENCRYPTION_KEY: 'test-key-0123456789-abcdefghijklmnop',
    DATABASE_PATH: path.join(dir, 'test.db'),
    INSTANCES_DIR: path.join(dir, 'instances'),
    LOG_DIR: path.join(dir, 'logs'),
    LOG_LEVEL: 'error',
    HOSTING_MODE: 'disabled',
  });
  const db = openDatabase(config.databasePath, 'auto');
  applyMigrations(db);
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'));

  const originalCallApi = Telegram.prototype.callApi;
  const calls = [];
  Telegram.prototype.callApi = async function (method, payload) {
    calls.push({ method, payload });
    if (method === 'getMe') return { id: 9164388517, is_bot: true, first_name: 'مصنع', username: 'Sh_v_ff44bot' };
    return { message_id: 42, date: Math.floor(Date.now() / 1000), chat: { id: payload && payload.chat_id } };
  };

  t.after(() => {
    Telegram.prototype.callApi = originalCallApi;
    try { db.close(); } catch (_) { /* تجاهل */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const errors = [];
  const logger = { ...silentLogger, error: (msg, meta) => errors.push({ msg, meta }) };
  const { bot, deps } = createMainBot({ db, config, logger, pm: stubPm() });
  bot.botInfo = { id: 9164388517, is_bot: true, first_name: 'مصنع', username: 'Sh_v_ff44bot' };

  const FROM = { id: 123456789, is_bot: false, first_name: 'محمود', language_code: 'ar' };
  const CHAT = { id: 123456789, first_name: 'محمود', type: 'private' };
  const now = () => Math.floor(Date.now() / 1000);
  let updateId = 5000;

  async function press(label, update) {
    calls.length = 0;
    const before = errors.length;
    update.update_id = ++updateId;
    await bot.handleUpdate(update);
    const out = calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
    assert.deepStrictEqual(errors.slice(before), [], `${label}: لا يجب أن يسجل المعالج أخطاء`);
    assert.ok(out.length > 0, `${label}: يجب إرسال أو تعديل رسالة`);
    const markup = out[out.length - 1].payload.reply_markup;
    const labels = markup && markup.inline_keyboard ? markup.inline_keyboard.flat().map((b) => b.text) : [];
    const buttons = labels.length;
    assert.ok(buttons > 0, `${label}: يجب أن تحتوي الرسالة أزراراً`);
    return { text: out[out.length - 1].payload.text, buttons, labels };
  }

  const started = await press('/start', {
    message: { message_id: 5, from: FROM, chat: CHAT, date: now(), text: '/start', entities: [{ offset: 0, length: 6, type: 'bot_command' }] },
  });
  assert.match(started.text, /SHADOW BOT FACTORY/);
  assert.ok(started.buttons >= 7, `القائمة الرئيسية يجب أن تعرض أزرارها (${started.buttons})`);

  // زر جاهز منشور: الضغط عليه يجب أن يبدأ مسار إنشاء نسخة (كان يسقط: create.askName غير مُصدَّر)
  const btnDir = path.join(dir, 'buttons', 'test');
  fs.mkdirSync(btnDir, { recursive: true });
  fs.writeFileSync(path.join(btnDir, 'smoke.js'), "console.log('x')");
  const published = buttonService.create(db, { label: 'زر اختبار', runtime: 'node', dir: btnDir, entryFile: 'smoke.js', createdBy: 123456789, published: true });
  // الزر المنشور يظهر داخل «إنشاء بوت» كصف إضافي
  const tplScreen = await press('menu:create', {
    callback_query: {
      id: String(updateId), from: FROM, chat_instance: 'ci', data: 'menu:create',
      message: { message_id: 42, from: { id: 9164388517, is_bot: true, first_name: 'مصنع', username: 'Sh_v_ff44bot' }, chat: CHAT, date: now(), text: 'x' },
    },
  });
  assert.match(tplScreen.text + JSON.stringify(tplScreen.labels || []), /زر اختبار/, 'الزر المنشور يظهر داخل إنشاء بوت');
  assert.doesNotMatch(tplScreen.text, /زر من الأدمن/, 'قالب البوت الجاهز لا يظهر كقالب للمستخدم');

  const pressed = await press(`btn:pick:${published.id}`, {
    callback_query: {
      id: String(updateId),
      from: FROM,
      chat_instance: 'ci',
      data: `btn:pick:${published.id}`,
      message: { message_id: 42, from: { id: 9164388517, is_bot: true, first_name: 'مصنع', username: 'Sh_v_ff44bot' }, chat: CHAT, date: now(), text: 'x' },
    },
  });
  assert.match(pressed.text, /اسم البوت/, 'الضغط على زر منشور يطلب اسم البوت');

  // شاشة المراجعة: الاسم يُقرأ من قاعدة البيانات حتى لو فقدت الجلسة buttonLabel
  let confirmText = '';
  const fakeCtx = {
    chat: { id: 123456789 },
    state: { isAdmin: true },
    session: { step: 'create:confirm', data: { templateId: 'factory-button', buttonId: published.id, name: 'بوت تجربة' } },
    reply: async (text) => { confirmText = text; return { message_id: 1 }; },
    editMessageText: async (text) => { confirmText = text; return { message_id: 1 }; },
    answerCbQuery: async () => true,
  };
  await require('../handlers/create').renderConfirm(fakeCtx, deps);
  assert.match(confirmText, /زر اختبار/, 'شاشة المراجعة تعرض اسم الزر المحفوظ');

  for (const data of ['menu:create', 'menu:mybots', 'menu:hosting', 'menu:templates', 'menu:help', 'menu:account', 'menu:settings', 'nav:menu', 'adm:home']) {
    await press(`press ${data}`, {
      callback_query: {
        id: String(updateId),
        from: FROM,
        chat_instance: 'ci',
        data,
        message: { message_id: 42, from: { id: 9164388517, is_bot: true, first_name: 'مصنع', username: 'Sh_v_ff44bot' }, chat: CHAT, date: now(), text: 'x' },
      },
    });
  }
});
