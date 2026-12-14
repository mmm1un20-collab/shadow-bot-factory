'use strict';
/**
 * core/bot.js - تجهيز البوت الرئيسي: الوسطاء، توزيع الأزرار، معالجة الأخطاء.
 */
const { Telegraf } = require('telegraf');
const { Router } = require('./router');
const { SessionStore } = require('./session');
const { createSecretBox } = require('../utils/crypto');
const { RateLimiter } = require('../utils/rateLimiter');
const { isAdminId } = require('../utils/validation');
const userService = require('../services/userService');
const settingsService = require('../services/settingsService');
const botService = require('../services/botService');
const tokenService = require('../services/tokenService');
const templateService = require('../services/templateService');
const hostingService = require('../services/hostingService');
const logService = require('../services/logService');
const statsService = require('../services/statsService');
const backupService = require('../services/backupService');
const requestService = require('../services/requestService');
const auditService = require('../services/auditService');

function createDeps({ db, config, logger, pm }) {
  const box = createSecretBox(config.encryptionKey);
  return {
    db,
    config,
    logger,
    pm,
    box,
    textSteps: new Map(),
    services: {
      users: userService,
      bots: botService,
      tokens: tokenService,
      templates: templateService,
      hosting: hostingService,
      logs: logService,
      settings: settingsService,
      stats: statsService,
      backups: backupService,
      requests: requestService,
      audit: auditService,
    },
  };
}

function createMainBot({ db, config, logger, pm }) {
  const bot = new Telegraf(config.botToken, { handlerTimeout: 90000 });
  const router = new Router({ logger });
  const session = new SessionStore(db);
  const deps = createDeps({ db, config, logger, pm });
  const limiter = new RateLimiter({ limit: config.rateLimitPerMinute, windowMs: 60000 });
  const tokenLimiter = new RateLimiter({ limit: config.tokenAttemptsPerHour, windowMs: 3600000 });
  const seenUpdates = new Set();
  const warned = new Map();

  // 1) منع تكرار التحديثات (Telegram قد يعيد إرسال نفس التحديث بعد انقطاع)
  bot.use(async (ctx, next) => {
    const id = ctx.update && ctx.update.update_id;
    if (id !== undefined) {
      if (seenUpdates.has(id)) return;
      seenUpdates.add(id);
      if (seenUpdates.size > 2000) {
        const first = seenUpdates.values().next().value;
        seenUpdates.delete(first);
      }
    }
    return next();
  });

  // 2) ضمان وجود المستخدم + فحص الحظر + الصيانة
  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    const isAdmin = isAdminId(config, ctx.from.id);
    let user = null;
    try {
      user = userService.ensureUser(db, {
        telegramId: String(ctx.from.id),
        username: ctx.from.username,
        firstName: ctx.from.first_name,
      });
    } catch (err) {
      logger.error('فشل تسجيل المستخدم', { error: err.message });
    }
    ctx.state = ctx.state || {};
    ctx.state.user = user;
    ctx.state.isAdmin = isAdmin;

    if (user && user.is_banned && !isAdmin) {
      if (ctx.callbackQuery) await ctx.answerCbQuery('حسابك محظور', { show_alert: true }).catch(() => {});
      else await ctx.reply('🚫 حسابك محظور من استخدام المنصة.').catch(() => {});
      return;
    }

    if (!isAdmin && settingsService.getBool(db, 'maintenance_mode')) {
      const message = '🛠 المنصة تحت الصيانة حالياً. حاول بعد قليل.';
      if (ctx.callbackQuery) await ctx.answerCbQuery(message, { show_alert: true }).catch(() => {});
      else await ctx.reply(message).catch(() => {});
      return;
    }
    return next();
  });

  // 3) محدد المعدل
  bot.use(async (ctx, next) => {
    const key = `u:${ctx.from && ctx.from.id}`;
    const result = limiter.check(key);
    if (!result.allowed) {
      const message = `⏳ عدد الطلبات كبير. انتظر ${Math.ceil(result.retryAfterMs / 1000)} ثانية.`;
      if (ctx.callbackQuery) await ctx.answerCbQuery(message, { show_alert: true }).catch(() => {});
      else {
        const last = warned.get(key) || 0;
        if (Date.now() - last > 15000) {
          warned.set(key, Date.now());
          await ctx.reply(message).catch(() => {});
        }
      }
      return;
    }
    return next();
  });

  // 4) الجلسة
  bot.use(session.middleware());

  // 5) توزيع أزرار الكيبورد
  bot.use(async (ctx, next) => {
    if (ctx.callbackQuery) {
      try {
        const handled = await router.dispatch(ctx);
        if (handled) return;
      } catch (err) {
        await handleHandlerError(ctx, err);
        return;
      }
    }
    return next();
  });

  deps.router = router;
  deps.bot = bot;
  deps.session = session;
  deps.limiter = limiter;
  deps.tokenLimiter = tokenLimiter;

  // 6) تسجيل المعالجات
  require('../handlers/start')({ bot, router, deps });
  require('../handlers/create')({ bot, router, deps });
  require('../handlers/mybots')({ bot, router, deps });
  require('../handlers/hosting')({ bot, router, deps });
  require('../handlers/templates')({ bot, router, deps });
  require('../handlers/help')({ bot, router, deps });
  require('../handlers/account')({ bot, router, deps });
  require('../handlers/settings')({ bot, router, deps });
  require('../handlers/admin')({ bot, router, deps });
  require('../handlers/buttons')({ bot, router, deps });
  require('../handlers/uploadCode')({ bot, router, deps });
  require('../handlers/textRouter')({ bot, router, deps });

  async function handleHandlerError(ctx, err) {
    const code = err && err.code;
    const message = (err && err.userMessage) || 'حدث خطأ غير متوقع. تم تسجيله.';
    logger.error('خطأ في معالج', { code, error: String((err && err.message) || err) });
    try {
      if (ctx.callbackQuery) await ctx.answerCbQuery(message, { show_alert: true });
      else await ctx.reply(`⚠️ ${message}`);
    } catch (_) { /* تجاهل */ }
  }

  bot.catch(async (err, ctx) => {
    logger.error('خطأ غير معالج في البوت', {
      error: String((err && err.message) || err),
      update: ctx && ctx.update && ctx.update.update_id,
    });
    try {
      if (ctx && ctx.callbackQuery) await ctx.answerCbQuery('حدث خطأ. حاول مرة أخرى.', { show_alert: true });
      else if (ctx && ctx.reply) await ctx.reply('⚠️ حدث خطأ غير متوقع. تم تسجيله.');
    } catch (_) { /* تجاهل */ }
  });

  return { bot, router, deps, session };
}

module.exports = { createMainBot, createDeps };
