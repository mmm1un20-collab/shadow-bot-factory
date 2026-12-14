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
const { bootstrapRuntimes } = require('./core/runtimeBootstrap');
const { SessionStore } = require('./core/session');

const logger = createLogger({ scope: 'main', level: config.logLevel, logDir: config.logDir });

/**
 * حلقة استقبال التحديثات (long polling) مباشرة عبر Telegram API.
 * لا نعتمد على bot.launch() لأن وعده لا ينتهي في بعض بيئات الاستضافة.
 */
async function pollUpdates(bot, token, logger, shouldStop) {
  let offset = 0;
  for (;;) {
    if (shouldStop && shouldStop()) return;
    try {
      const query = offset ? `?timeout=25&offset=${offset}` : '?timeout=25';
      const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates${query}`);
      const data = await res.json();
      if (!data.ok) {
        logger.warn('استجابة غير ناجحة من Telegram', { code: data.error_code, description: data.description });
        if (data.error_code === 409) {
          try { await fetch(`https://api.telegram.org/bot${token}/deleteWebhook?drop_pending_updates=false`); } catch (_) { /* تجاهل */ }
        }
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      for (const update of data.result || []) {
        if (shouldStop && shouldStop()) return;
        offset = update.update_id + 1;
        try {
          await bot.handleUpdate(update);
        } catch (err) {
          logger.error('فشل معالجة تحديث', { error: String(err && err.message) });
        }
      }
    } catch (err) {
      logger.warn('خطأ في استقبال التحديثات', { error: String(err && err.message) });
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

async function main() {
  let shuttingDown = false;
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
  templateService.ensureBuiltinTemplates(db);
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

  // تشغيل استقبال التحديثات عبر حلقة polling خاصة بنا (bot.launch لا ينتهي في هذه البيئة).
  try {
    const me = await bot.telegram.getMe();
    bot.botInfo = me;
    pollUpdates(bot, config.botToken, logger, () => shuttingDown).catch((err) => {
      logger.error('توقفت حلقة استقبال التحديثات', { error: String(err && err.message) });
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
  } catch (err) {
    const description = String((err && err.message) || err);
    logger.error('تعذر تشغيل البوت الرئيسي', { error: description });
    process.stderr.write('BOT_TOKEN مرفوض من Telegram. تحقق من التوكن في .env ثم أعد التشغيل.\n');
    await pm.shutdown();
    db.close();
    process.exit(1);
  }

  logger.info('SHADOW BOT FACTORY يعمل الآن', { adminId: config.adminId });

  // 4.1) تجهيز أدوات الاستضافة (php و pip) في الخلفية دون تعطيل التشغيل
  bootstrapRuntimes({ config, logger }).then((r) => {
    logger.info('نتيجة تجهيز أدوات الاستضافة', { php: Boolean(r.php), pip: r.pip !== null });
  }).catch((err) => logger.warn('فشل تجهيز أدوات الاستضافة', { error: String(err && err.message) }));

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
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('إيقاف المنصة', { signal });
    try { bot.stop(signal); } catch (_) { /* تجاهل */ }
    try { await pm.shutdown(); } catch (_) { /* تجاهل */ }
    // مهلة قصيرة حتى ينتهي أي تحديث قيد المعالجة قبل إغلاق قاعدة البيانات
    await new Promise((resolve) => setTimeout(resolve, 400));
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
