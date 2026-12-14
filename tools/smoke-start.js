'use strict';
/**
 * tools/smoke-start.js - فحص حقيقي لمسار /start عبر Telegram API.
 * شغّله على الاستضافة والبوت متوقف (أو محلياً) لإرسال قائمة الترحيب الحقيقية
 * إلى محادثة المدير والتحقق من أن المعالج لا يسقط بخطأ.
 * لا يحتوي على أي أسرار: يقرأ .env مثل التطبيق.
 */
const path = require('path');
const { config, validateConfig } = require('../config');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const templateService = require('../services/templateService');
const { createMainBot } = require('../core/bot');
const { createLogger } = require('../utils/logger');

const logger = createLogger({ scope: 'smoke', level: 'warn', logDir: config.logDir });

const stubPm = {
  hosting: { available: false, driver: 'disabled', reason: 'smoke' },
  isAvailable: () => false,
  start: async () => ({ ok: false, message: 'smoke' }),
  stop: async () => ({ ok: false }),
  restart: async () => ({ ok: false }),
  status: () => ({ status: 'stopped', alive: false }),
};

(async () => {
  const errors = validateConfig(config);
  if (errors.length) {
    console.error('إعدادات غير صالحة:', errors.join(' | '));
    process.exit(1);
  }
  const db = openDatabase(config.databasePath, config.dbDriver);
  applyMigrations(db, () => {});
  templateService.syncTemplates(db, path.join(__dirname, '..', 'templates'), () => {});

  // handleUpdate يبني عميل Telegram جديداً لكل تحديث، لذا نرقب على prototype.
  const Telegram = require('../node_modules/telegraf/lib/core/network/client').default;
  const origCallApi = Telegram.prototype.callApi;
  Telegram.prototype.callApi = async function (method, payload, opts) {
    const result = await origCallApi.call(this, method, payload, opts);
    if (method === 'sendMessage' || method === 'editMessageText') {
      const kb = payload && payload.reply_markup;
      const labels = kb && kb.inline_keyboard ? kb.inline_keyboard.flat().map((b) => b.text) : [];
      const first = String((payload && payload.text) || '').replace(/<[^>]+>/g, '').split('\n')[0];
      console.log(`${method} ok: message_id=${result && result.message_id} chat=${payload && payload.chat_id} buttons=${labels.length}`);
      console.log(`  title: ${first}`);
      console.log(`  labels: ${labels.join(' , ')}`);
    }
    return result;
  };

  const { bot } = createMainBot({ db, config, logger, pm: stubPm });
  const me = await bot.telegram.getMe();
  bot.botInfo = me;
  console.log(`getMe ok: @${me.username} (id ${me.id})`);

  const adminId = Number(config.adminId);
  const now = Math.floor(Date.now() / 1000);
  const update = {
    update_id: now,
    message: {
      message_id: 1,
      from: { id: adminId, is_bot: false, first_name: 'Mahmoud', language_code: 'ar' },
      chat: { id: adminId, first_name: 'Mahmoud', type: 'private' },
      date: now,
      text: '/start',
      entities: [{ offset: 0, length: 6, type: 'bot_command' }],
    },
  };

  const press = (process.argv[2] || '').trim();
  if (press) {
    const cbUpdate = {
      update_id: now + 1,
      callback_query: {
        id: String(now),
        from: update.message.from,
        chat_instance: 'smoke',
        data: press,
        message: { message_id: 1, from: { id: me.id, is_bot: true, first_name: me.first_name, username: me.username }, chat: update.message.chat, date: now, text: 'smoke' },
      },
    };
    try {
      await bot.handleUpdate(cbUpdate);
      console.log(`SMOKE OK: callback ${press} handled without error`);
    } catch (err) {
      console.error(`SMOKE FAILED on ${press}:`, (err && err.message) || err);
      process.exitCode = 1;
    }
  }

  try {
    await bot.handleUpdate(update);
    console.log('SMOKE OK: /start handled without error');
  } catch (err) {
    console.error('SMOKE FAILED:', (err && err.message) || err);
    process.exitCode = 1;
  }
  try { db.close(); } catch (_) { /* تجاهل */ }
  setTimeout(() => process.exit(process.exitCode || 0), 300);
})();
