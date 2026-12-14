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
    if (method === 'sendMessage') {
      console.log(`sendMessage ok: message_id=${result && result.message_id} chat=${payload && payload.chat_id}`);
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
