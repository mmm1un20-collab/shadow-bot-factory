'use strict';
/**
 * tools/smoke-publish.js - فحص حقيقي لمسار "بوت جاهز" كاملاً على الاستضافة:
 * الأدمن ينشئ زراً ويرفع ملفاً (رفع حقيقي إلى تيليجرام)، الزر يظهر للمستخدم،
 * المستخدم يضيف توكنه فتُنشأ نسخته وتعمل، ثم تُوقف وتُحذف، ثم يُحذف الزر.
 *
 * شغّله والبوت متوقف (نفس شرط تبويب Shell). ينظّف كل ما أنشأه في النهاية.
 * لا يطبع أي توكن ولا يكتبه في أي ملف.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { config, validateConfig } = require('../config');
const { createLogger } = require('../utils/logger');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const { ProcessManager } = require('../core/processManager');
const { createMainBot } = require('../core/bot');
const { Input } = require('telegraf');

const logger = createLogger({ scope: 'smoke-publish', level: 'info', logDir: config.logDir });
const LOCAL = process.env.SMOKE_LOCAL === '1';
let localFile = null;
const results = [];
function step(ok, label, detail = '') {
  results.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' :: ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const errors = validateConfig(config);
  if (errors.length) {
    console.error('إعدادات غير صالحة:', errors.join(' | '));
    process.exit(1);
  }
  if (!config.botToken) {
    console.error('BOT_TOKEN غير موجود');
    process.exit(1);
  }

  const db = openDatabase(config.databasePath, config.dbDriver);
  applyMigrations(db, () => {});
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'), () => {});
  templateService.ensureBuiltinTemplates(db);

  const pm = new ProcessManager({ db, config, logger });
  const hosting = pm.init();
  console.log('hosting:', JSON.stringify(hosting));

  if (LOCAL) {
    // وضع محلي فقط: لا شبكة ولا تيليجرام. يُستخدم لاختبار السكربت نفسه.
    const Telegram = require('../node_modules/telegraf/lib/core/network/client').default;
    Telegram.prototype.callApi = async function (method, payload) {
      if (method === 'getMe') return { id: 5550001, is_bot: true, first_name: 'Smoke', username: 'smoke_bot' };
      if (method === 'sendDocument') return { message_id: 900, document: { file_id: 'local', file_name: 'smoke-button.js', file_size: 120 } };
      return { message_id: 901, date: Math.floor(Date.now() / 1000), chat: { id: payload && payload.chat_id } };
    };
  }

  const { bot, deps } = createMainBot({ db, config, logger, pm });
  deps.bot = bot;
  if (LOCAL) {
    deps.downloadDocument = async () => fs.readFileSync(localFile);
    deps.services.tokens.validateToken = async () => ({ ok: true, bot: { id: 5550001, username: 'smoke_bot', firstName: 'Smoke' } });
  }
  const me = await bot.telegram.getMe();
  bot.botInfo = me;
  console.log(`getMe ok: @${me.username} (id ${me.id})`);

  const adminId = Number(config.adminId);
  const FROM = { id: adminId, is_bot: false, first_name: 'Mahmoud', language_code: 'ar' };
  const CHAT = { id: adminId, first_name: 'Mahmoud', type: 'private' };
  let uid = Math.floor(Date.now() / 1000) * 100;
  const now = () => Math.floor(Date.now() / 1000);

  const seen = [];
  // handleUpdate يبني عميل Telegram جديداً لكل تحديث، فنراقب على prototype.
  const TelegramClient = require('../node_modules/telegraf/lib/core/network/client').default;
  const orig = TelegramClient.prototype.callApi;
  TelegramClient.prototype.callApi = async function (method, payload, opts) {
    const res = await orig.call(this, method, payload, opts);
    if (method === 'sendMessage' || method === 'editMessageText') {
      const kb = payload && payload.reply_markup;
      const labels = kb && kb.inline_keyboard ? kb.inline_keyboard.flat().map((b) => b.text) : [];
      const full = String((payload && payload.text) || '').replace(/<[^>]+>/g, '');
      const title = full.split('\n').filter(Boolean)[0] || '';
      seen.push({ title, full, labels });
      console.log(`  < ${title.slice(0, 80)} [${labels.length} btn]`);
    }
    return res;
  };

  async function feed(update) {
    update.update_id = ++uid;
    try {
      await bot.handleUpdate(update);
    } catch (err) {
      step(false, `update ${uid} threw`, String((err && err.message) || err));
    }
  }
  const press = (data) => feed({
    callback_query: {
      id: String(++uid), from: FROM, chat_instance: 'smoke', data,
      message: { message_id: 1, from: { id: me.id, is_bot: true, first_name: me.first_name, username: me.username }, chat: CHAT, date: now(), text: 'smoke' },
    },
  });
  const say = (text) => feed({ message: { message_id: ++uid, from: FROM, chat: CHAT, date: now(), text } });

  const created = { buttonId: null, botId: null, instanceId: null, buttonDir: null };
  try {
    // 1) الأدمن يبدأ إضافة زر
    await press('adm:btnadd');
    step(seen.length > 0 && /زر جديد/.test(seen[seen.length - 1].title), 'admin: add-button prompt');

    // 2) اسم الزر
    const label = 'زر اختبار ' + new Date().toISOString().slice(11, 19);
    await say(label);
    step(/اسم الزر/.test((seen[seen.length - 1] || {}).title || ''), 'admin: label accepted');

    // 3) رفع ملف حقيقي إلى تيليجرام ثم تمريره للمعالج
    const tmp = path.join(os.tmpdir(), `smoke-button-${Date.now()}.js`);
    fs.writeFileSync(tmp, [
      "console.log('SMOKE COPY started');",
      "let n = 0;",
      "setInterval(() => { n += 1; console.log('tick ' + n + ' ' + new Date().toISOString()); }, 3000);",
    ].join('\n'));
    localFile = tmp;
    const sent = await bot.telegram.sendDocument(adminId, Input.fromLocalFile(tmp, 'smoke-button.js'), { caption: 'smoke button file' });
    await feed({
      message: { message_id: sent.message_id, from: FROM, chat: CHAT, date: now(), document: sent.document, caption: 'smoke button file' },
    });
    await sleep(1500);
    const buttonRow = db.prepare('SELECT * FROM factory_buttons ORDER BY id DESC LIMIT 1').get();
    created.buttonId = buttonRow && buttonRow.id;
    created.buttonDir = buttonRow && buttonRow.dir;
    step(Boolean(buttonRow), 'button row created', buttonRow ? `id=${buttonRow.id} runtime=${buttonRow.runtime} entry=${buttonRow.entry_file} enabled=${buttonRow.enabled}` : 'no row');

    // 4) الزر يظهر في "بوتات جاهزة"
    await press('menu:buttons');
    const menuScreen = seen[seen.length - 1] || {};
    step((menuScreen.labels || []).some((l) => l.includes('زر اختبار')), 'button visible in بوتات جاهزة', JSON.stringify(menuScreen.labels || []));

    // 5) المستخدم يضغط الزر
    await press(`btn:pick:${created.buttonId}`);
    step(/اسم البوت/.test((seen[seen.length - 1] || {}).title || ''), 'user: pressed button -> asks bot name');

    // 6) الاسم ثم التوكن
    const botName = 'بوت اختبار ' + new Date().toISOString().slice(11, 19);
    await say(botName);
    step(/أرسل توكن البوت/.test((seen[seen.length - 1] || {}).full || ''), 'user: asks for token');
    await say(config.botToken);
    await sleep(2500);
    const confirmScreen = seen[seen.length - 1] || {};
    step(/مراجعة الإنشاء/.test(confirmScreen.title || ''), 'user: token validated -> review screen', confirmScreen.title || '');

    // 7) إنشاء وتشغيل
    await press('create:confirm');
    await sleep(4000);
    const botRow = db.prepare('SELECT * FROM bots ORDER BY id DESC LIMIT 1').get();
    created.botId = botRow && botRow.id;
    const inst = botRow ? db.prepare('SELECT * FROM bot_instances WHERE bot_id = ?').get(botRow.id) : null;
    created.instanceId = inst && inst.id;
    step(Boolean(botRow), 'bot copy created', botRow ? `id=${botRow.id} name=${botRow.name} template=${botRow.template_id} status=${botRow.status}` : 'no row');
    step(Boolean(inst) && inst.status === 'running', 'copy instance running', inst ? `status=${inst.status} pid=${inst.pid} lastError=${inst.last_error || '-'}` : 'no instance');
    const logs = inst ? db.prepare('SELECT level, message FROM bot_logs WHERE instance_id = ? ORDER BY id DESC LIMIT 6').all(inst.id) : [];
    step(logs.some((l) => String(l.message).includes('SMOKE COPY') || String(l.message).includes('tick')), 'copy produced its own log lines', JSON.stringify(logs.map((l) => `${l.level}:${String(l.message).slice(0, 40)}`)));
    await sleep(3500);
    const logs2 = inst ? db.prepare("SELECT message FROM bot_logs WHERE instance_id = ? ORDER BY id DESC LIMIT 3").all(inst.id) : [];
    step(logs2.some((l) => String(l.message).includes('tick')), 'copy still ticking (alive)', JSON.stringify(logs2.map((l) => String(l.message).slice(0, 40))));

    // 8) الإيقاف من شاشة البوت
    if (!created.botId) throw new Error('لا يوجد بوت لاختباره');
    await press(`mybot:stop:${created.botId}`);
    await sleep(2500);
    const afterStop = db.prepare('SELECT status, pid FROM bot_instances WHERE id = ?').get(created.instanceId);
    step(afterStop && afterStop.status === 'stopped', 'stopped from the bot screen', afterStop ? `status=${afterStop.status} pid=${afterStop.pid}` : 'no row');

    // 9) الحذف
    await press(`mybot:delete:${created.botId}`);
    await press(`mybot:confirmdelete:${created.botId}`);
    await sleep(2000);
    const gone = db.prepare('SELECT id, status FROM bots WHERE id = ?').get(created.botId);
    step(!gone || gone.status === 'deleted', 'bot deleted', gone ? `status=${gone.status}` : 'row removed');

    // 10) حذف الزر
    await press(`adm:btndel:${created.buttonId}`);
    await sleep(1000);
    const btnGone = db.prepare('SELECT id FROM factory_buttons WHERE id = ?').get(created.buttonId);
    step(!btnGone, 'button deleted');
  } catch (err) {
    step(false, 'unexpected failure', String((err && err.stack) || err).slice(0, 600));
  } finally {
    // تنظيف
    try {
      if (created.buttonDir && fs.existsSync(created.buttonDir)) fs.rmSync(created.buttonDir, { recursive: true, force: true });
    } catch (_) { /* تجاهل */ }
    try {
      if (created.botId) {
        const dir = path.join(config.instanceDir, String(created.botId));
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch (_) { /* تجاهل */ }
    try {
      const left = db.prepare('SELECT COUNT(*) AS c FROM factory_buttons').get().c;
      const leftBots = db.prepare("SELECT COUNT(*) AS c FROM bots WHERE status != 'deleted'").get().c;
      console.log(`leftover: buttons=${left} live_bots=${leftBots}`);
    } catch (_) { /* تجاهل */ }
    try { await pm.shutdown(); } catch (_) { /* تجاهل */ }
    try { db.close(); } catch (_) { /* تجاهل */ }
    const failed = results.filter((r) => !r.ok);
    console.log(`SUMMARY: ${results.length - failed.length}/${results.length} passed`);
    if (failed.length) for (const f of failed) console.log(`  FAILED: ${f.label} :: ${f.detail}`);
    setTimeout(() => process.exit(failed.length ? 1 : 0), 300);
  }
})();
