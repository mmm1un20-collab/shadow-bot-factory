#!/usr/bin/env node
'use strict';
/**
 * index.js - نقطة دخول SHADOW BOT FACTORY.
 * التسلسل: التحقق من الإعدادات ← قاعدة البيانات والترحيلات ← القوالب ← محرك الاستضافة ← البوت الرئيسي.
 */
const path = require('path');
const { config, validateConfig } = require('./config');
const { createLogger } = require('./utils/logger');
const { openDatabase } = require('./database/driver');
const { applyMigrations } = require('./database/migrations');
const templateService = require('./services/templateService');
const { ProcessManager } = require('./core/processManager');
const { createMainBot } = require('./core/bot');
const { SessionStore } = require('./core/session');

const logger = createLogger({ scope: 'main', level: config.logLevel, logDir: config.logDir });

async function main() {
  const errors = validateConfig(config);
  if (errors.length) {
    logger.error('إعدادات غير صالحة - لا يمكن التشغيل');
    for (const error of errors) process.stderr.write(`✖ ${error}\n`);
    process.stderr.write('\nراجع ملف .env (انسخه من .env.example) ثم أعد التشغيل.\n');
    process.exit(1);
  }

  // 1) قاعدة البيانات
  const db = openDatabase(config.databasePath, config.dbDriver);
  logger.info('تم فتح قاعدة البيانات', { driver: db.driverName, path: config.databasePath });
  const applied = applyMigrations(db, (message) => logger.info(message));
  if (applied) logger.info('تم تطبيق ترحيلات جديدة', { count: applied });

  // 2) القوالب
  const sync = templateService.syncTemplates(db, path.join(__dirname, 'templates'), (message) => logger.warn(message));
  logger.info('تم تحميل القوالب', { inserted: sync.inserted, updated: sync.updated, rejected: sync.rejected.length });

  // 3) محرك الاستضافة
  const pm = new ProcessManager({ db, config, logger });
  const hosting = pm.init();
  logger.info('حالة الاستضافة', { available: hosting.available, driver: hosting.driver, reason: hosting.reason });

  await pm.reconcile();
  pm.startMonitor();

  // 4) البوت الرئيسي
  const { bot, deps } = createMainBot({ db, config, logger, pm });
  deps.bot = bot;
  const session = new SessionStore(db);

  let launched = false;
  for (let attempt = 1; attempt <= 5 && !launched; attempt += 1) {
    try {
      await bot.launch({ dropPendingUpdates: false });
      launched = true;
    } catch (err) {
      const description = String((err && err.message) || err);
      if (/401|Unauthorized|404|Not Found/i.test(description)) {
        logger.error('التوكن غير صالح أو البوت غير موجود - راجع BOT_TOKEN في ملف .env');
        process.stderr.write('✖ BOT_TOKEN مرفوض من Telegram (401/404). تحقق من التوكن في .env ثم أعد التشغيل.\n');
        await pm.shutdown();
        db.close();
        process.exit(1);
      }
      logger.warn('فشل تشغيل البوت الرئيسي، إعادة محاولة', { attempt, error: description });
      if (/409|Conflict|terminated by other getUpdates/i.test(description) && attempt === 1) {
        try { await bot.telegram.deleteWebhook({ drop_pending_updates: false }); } catch (_) { /* تجاهل */ }
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(30000, 2000 * attempt)));
    }
  }

  if (!launched) {
    logger.error('تعذر تشغيل البوت الرئيسي بعد 5 محاولات');
    await pm.shutdown();
    db.close();
    process.exit(1);
  }

  logger.info('SHADOW BOT FACTORY يعمل الآن', { adminId: config.adminId });

  // 5) بدء البوتات التي كانت تعمل
  pm.autostart().then((results) => {
    if (results.length) logger.info('بدء تلقائي للبوتات', { count: results.length });
  }).catch((err) => logger.warn('فشل البدء التلقائي', { error: err.message }));

  // 6) تنظيف دوري للجلسات
  const pruneTimer = setInterval(() => {
    try { session.pruneExpired(); } catch (_) { /* تجاهل */ }
  }, 60 * 60 * 1000);
  if (pruneTimer.unref) pruneTimer.unref();

  // 7) إيقاف منظم
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('إيقاف المنصة', { signal });
    try { bot.stop(signal); } catch (_) { /* تجاهل */ }
    try { await pm.shutdown(); } catch (_) { /* تجاهل */ }
    try { db.close(); } catch (_) { /* تجاهل */ }
    setTimeout(() => process.exit(0), 500);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.error('وعد مرفوض غير معالج', { error: String(reason && reason.message ? reason.message : reason) });
  });
  process.on('uncaughtException', (err) => {
    logger.error('استثناء غير معالج', { error: String(err && err.message), stack: String(err && err.stack).slice(0, 800) });
  });
}

if (require.main === module) {
  main().catch((err) => {
    logger.error('فشل تشغيل المنصة', { error: String(err && err.message), stack: String(err && err.stack).slice(0, 800) });
    process.exit(1);
  });
}

module.exports = { main };
