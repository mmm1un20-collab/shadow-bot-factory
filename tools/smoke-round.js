'use strict';
/**
 * tools/smoke-round.js - فحص حقيقي لدورة «رفع كود» والقائمة على المنصة المستضافة.
 * يرسل الرسائل فعلياً إلى تيليجرام (محادثة الأدمن) ويطبع ما يعود.
 * لا يطبع أي توكن. ينظّف ما أنشأه في النهاية.
 */
const path = require('node:path');
const fs = require('node:fs');
const { config, validateConfig } = require('../config');
const { createLogger } = require('../utils/logger');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const { ProcessManager } = require('../core/processManager');
const { createMainBot } = require('../core/bot');

const logger = createLogger({ scope: 'smoke-round', level: 'warn', logDir: config.logDir });
const results = [];
function check(ok, label, detail = '') {
  results.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' :: ' + detail : ''}`);
}

(async () => {
  const errors = validateConfig(config);
  if (errors.length) { console.error('إعدادات غير صالحة:', errors.join(' | ')); process.exit(1); }

  const db = openDatabase(config.databasePath, config.dbDriver);
  applyMigrations(db, () => {});
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'), () => {});
  templateService.ensureBuiltinTemplates(db);
  const pm = new ProcessManager({ db, config, logger });
  pm.init();

  const { bot, deps } = createMainBot({ db, config, logger, pm });
  deps.bot = bot;
  const me = await bot.telegram.getMe();
  bot.botInfo = me;
  console.log(`getMe ok: @${me.username} (id ${me.id})`);

  const adminId = Number(config.adminId);
  const FROM = { id: adminId, is_bot: false, first_name: 'Mahmoud', language_code: 'ar' };
  const CHAT = { id: adminId, first_name: 'Mahmoud', type: 'private' };
  const now = () => Math.floor(Date.now() / 1000);
  let uid = Math.floor(Date.now() / 1000) * 100;

  const seen = [];
  const Telegram = require('../node_modules/telegraf/lib/core/network/client').default;
  const orig = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function (method, payload, opts) {
    const res = await orig.call(this, method, payload, opts);
    if (method === 'sendMessage' || method === 'editMessageText') {
      const full = String((payload && payload.text) || '').replace(/<[^>]+>/g, '');
      const kb = payload && payload.reply_markup;
      const labels = kb && kb.inline_keyboard ? kb.inline_keyboard.flat().map((b) => b.text) : [];
      seen.push({ full, labels });
      console.log(`  < ${full.split('\n').filter(Boolean)[0].slice(0, 70)} [${labels.join(' | ').slice(0, 120)}]`);
    }
    return res;
  };

  const feed = async (update) => { update.update_id = ++uid; try { await bot.handleUpdate(update); } catch (e) { check(false, 'update threw', String(e && e.message)); } };
  const press = (data) => feed({ callback_query: { id: String(++uid), from: FROM, chat_instance: 'smoke', data, message: { message_id: 1, from: { id: me.id, is_bot: true, first_name: me.first_name, username: me.username }, chat: CHAT, date: now(), text: 'x' } } });
  const say = (text) => feed({ message: { message_id: ++uid, from: FROM, chat: CHAT, date: now(), text } });
  const last = () => seen[seen.length - 1] || { full: '', labels: [] };

  const createdButtons = [];
  try {
    // 1) القائمة الرئيسية
    await press('nav:menu');
    const menuLabels = last().labels;
    check(menuLabels.some((l) => l.includes('رفع كود')), 'main menu shows «رفع كود»', menuLabels.join(' | '));
    check(!menuLabels.some((l) => l.includes('بوتات جاهزة')), 'main menu has no «بوتات جاهزة»');

    // 2) إنشاء بوت: القوالب + أزرار الأدمن
    await press('menu:create');
    const picker = last();
    check(picker.labels.length > 0, 'create picker renders', picker.labels.join(' | ').slice(0, 160));
    check(!picker.labels.some((l) => l.includes('زر من الأدمن')), 'internal factory template is not offered as a template');

    // 3) رفع كود: كود غير معروف
    await press('menu:uploadcode');
    check(/الصق كود البوت/.test(last().full), 'upload-code prompt appears');
    await say('hello world this is not a bot');
    check(/مش قادر أتعرف على نوع الكود/.test(last().full), 'unknown code gets the Arabic error');
    const sessionRow = db.prepare('SELECT data FROM sessions WHERE chat_id = ?').get(String(CHAT.id));
    const sessionData = sessionRow ? JSON.parse(sessionRow.data) : {};
    check(sessionData.step === 'upload:code', 'step stays open after the error', `step=${sessionData.step}`);

    // 4) كود Python فيه توكن (التوكن لا يُطبع، والكود لا يتصل بتيليجرام)
    const tokenLine = `TOKEN = "${config.botToken}"  # noqa`;
    const pyCode = ['import telebot', 'import os', tokenLine, 'print("upload smoke ok")'].join('\n');
    await say(pyCode);
    const afterToken = last();
    check(/لقيت توكن جاهز في الكود/.test(afterToken.full), 'inline token detected, no second token prompt', afterToken.full.split('\n').slice(0, 2).join(' / ').slice(0, 120));
    check(/اسم البوت/.test(afterToken.full) || /اسم البوت/.test(seen[seen.length - 2] ? seen[seen.length - 2].full : ''), 'flow continues to the bot-name step');
  } catch (err) {
    check(false, 'unexpected failure', String((err && err.stack) || err).slice(0, 500));
  } finally {
    // تنظيف: أزرار الكود التي أنشأها هذا الفحص + مجلداتها
    try {
      const rows = db.prepare("SELECT id, dir FROM factory_buttons WHERE label = ?").all(`كود ${adminId}`);
      for (const row of rows) {
        createdButtons.push(row.id);
        try { db.prepare('DELETE FROM factory_buttons WHERE id = ?').run(row.id); } catch (_) { /* تجاهل */ }
        try { if (row.dir && fs.existsSync(row.dir)) fs.rmSync(row.dir, { recursive: true, force: true }); } catch (_) { /* تجاهل */ }
      }
      console.log(`cleaned ${createdButtons.length} code-button rows created by this smoke`);
    } catch (_) { /* تجاهل */ }
    try { await pm.shutdown(); } catch (_) { /* تجاهل */ }
    try { db.close(); } catch (_) { /* تجاهل */ }
    const failed = results.filter((r) => !r.ok);
    console.log(`SUMMARY: ${results.length - failed.length}/${results.length} passed`);
    for (const f of failed) console.log(`  FAILED: ${f.label} :: ${f.detail}`);
    setTimeout(() => process.exit(failed.length ? 1 : 0), 300);
  }
})();
