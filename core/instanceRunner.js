#!/usr/bin/env node
'use strict';
/**
 * core/instanceRunner.js - عملية مستقلة تشغّل قالب بوت واحد.
 *
 * مبادئ العزل:
 *  - لا تفتح قاعدة بيانات المنصة إطلاقاً ولا تستطيع تعديل حالة بوتات أخرى.
 *  - لا تحصل على مفتاح تشفير المنصة: فقط مفتاح مشتق خاص بهذه النسخة.
 *  - لا تحصل على أسرار بوتات أخرى: فقط أسرار هذا البوت.
 *  - السجلات تخرج على stdout ويجمعها المحرك في قاعدة المنصة.
 *
 * كل ما تحتاجه يصل عبر متغيرات بيئة يبنيها المحرك (core/processManager.js).
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');

function emit(level, message, meta) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, scope: 'runner', msg: message, meta }) + '\n');
}

function fatal(message, code = 1) {
  emit('error', message);
  setTimeout(() => process.exit(code), 50);
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    fatal(`متغير البيئة ${name} مطلوب لتشغيل النسخة`);
    return null;
  }
  return value;
}

function collectSecrets() {
  const secrets = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('SHADOW_SECRET_')) {
      secrets[key.slice('SHADOW_SECRET_'.length)] = value;
    }
  }
  return secrets;
}

async function main() {
  const { createLogger } = require('../utils/logger');
  const { buildTemplateContext } = require('./templateContext');

  const instanceId = Number(requiredEnv('SHADOW_INSTANCE_ID'));
  const botId = Number(requiredEnv('SHADOW_BOT_ID'));
  const templateId = requiredEnv('SHADOW_TEMPLATE_ID');
  const token = requiredEnv('SHADOW_BOT_TOKEN');
  const instanceKey = requiredEnv('SHADOW_INSTANCE_KEY');
  const dataDir = requiredEnv('SHADOW_DATA_DIR');
  if (!instanceId || !botId || !templateId) return;

  fs.mkdirSync(dataDir, { recursive: true });

  const logger = createLogger({ scope: `instance:${instanceId}`, level: process.env.SHADOW_LOG_LEVEL || 'info' });

  const instanceMeta = {
    id: instanceId,
    memoryLimitMb: Number(process.env.SHADOW_MEMORY_LIMIT_MB || 256),
    cpuLimit: Number(process.env.SHADOW_CPU_LIMIT || 0.5),
    diskLimitMb: Number(process.env.SHADOW_DISK_LIMIT_MB || 512),
  };
  const botMeta = {
    id: botId,
    userId: Number(process.env.SHADOW_USER_ID || 0),
    name: process.env.SHADOW_BOT_NAME || '',
    username: process.env.SHADOW_BOT_USERNAME || '',
    templateId,
    ownerTelegramId: process.env.SHADOW_OWNER_TELEGRAM_ID || null,
    ownerUsername: process.env.SHADOW_OWNER_USERNAME || null,
    ownerFirstName: process.env.SHADOW_OWNER_FIRST_NAME || null,
  };

  const { ctx } = buildTemplateContext({
    instanceMeta,
    botMeta,
    config: {
      publicBaseUrl: process.env.SHADOW_PUBLIC_BASE_URL || '',
      limits: {
        maxUploadMb: Number(process.env.SHADOW_MAX_UPLOAD_MB || 20),
        ratePerMinute: Number(process.env.SHADOW_RATE_PER_MINUTE || 30),
        maxProjectMemoryMb: Number(process.env.SHADOW_MEMORY_LIMIT_MB || 256),
      },
      uploadedCodeEnabled: String(process.env.SHADOW_UPLOADED_CODE_ENABLED || '1') !== '0',
    },
    logger,
    dataDir,
    instanceKey,
    secrets: collectSecrets(),
  });

  // 1) تحميل القالب والتحقق من شكله
  const templateDir = path.join(ROOT, 'templates', templateId);
  const entryFile = path.join(templateDir, 'index.js');
  if (!fs.existsSync(entryFile)) return fatal(`ملف القالب غير موجود: templates/${templateId}/index.js`);
  let templateModule;
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    templateModule = require(entryFile);
  } catch (err) {
    return fatal(`فشل تحميل القالب ${templateId}: ${err.message}`);
  }
  if (!templateModule || typeof templateModule.register !== 'function') {
    return fatal(`القالب ${templateId} لا يصدّر دالة register(bot, ctx)`);
  }
  if (String(templateModule.id || templateId) !== String(templateId)) {
    return fatal(`معرّف القالب (${templateModule.id}) لا يطابق المجلد (${templateId})`);
  }

  // 2) إنشاء بوت Telegraf داخل هذه العملية فقط
  const { Telegraf } = require('telegraf');
  const bot = new Telegraf(token, { handlerTimeout: 120000 });

  bot.use(async (tctx, next) => {
    const started = Date.now();
    try {
      await next();
    } finally {
      const ms = Date.now() - started;
      if (ms > 3000) logger.warn('معالجة بطيئة', { update: tctx.update && tctx.update.update_id, ms });
    }
  });

  bot.catch((err, tctx) => {
    const description = String((err && err.message) || err);
    logger.error('خطأ في معالجة تحديث', { error: description, update: tctx && tctx.update && tctx.update.update_id });
    try { ctx.repos.logs.append('error', description); } catch (_) { /* تجاهل */ }
  });

  try {
    await templateModule.register(bot, ctx);
  } catch (err) {
    return fatal(`فشل تسجيل معالجات القالب: ${err.message}`);
  }

  // 3) التحقق من التوكن ثم التشغيل
  try {
    const me = await bot.telegram.getMe();
    logger.info('تم التحقق من البوت', { username: me.username });
  } catch (err) {
    return fatal(`فشل التحقق من التوكن: ${String((err && err.message) || err)}`, 2);
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('إيقاف النسخة', { signal });
    try { bot.stop(signal); } catch (_) { /* تجاهل */ }
    setTimeout(() => process.exit(0), 200);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  let launched = false;
  let lastError = null;
  for (let attempt = 1; attempt <= 5 && !launched; attempt += 1) {
    try {
      await bot.launch({ dropPendingUpdates: false });
      launched = true;
    } catch (err) {
      lastError = err;
      const description = String((err && err.message) || err);
      if (/401|Unauthorized|404|Not Found/i.test(description)) {
        return fatal(`التوكن مرفوض من Telegram: ${description}`, 2);
      }
      logger.warn('فشل تشغيل البوت، إعادة محاولة', { attempt, error: description });
      if (/409|Conflict|terminated by other getUpdates/i.test(description) && attempt === 1) {
        try { await bot.telegram.deleteWebhook({ drop_pending_updates: false }); } catch (_) { /* تجاهل */ }
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(30000, 2000 * attempt)));
    }
  }

  if (!launched) {
    const description = String((lastError && lastError.message) || 'تعذر تشغيل البوت');
    return fatal(`لم يبدأ البوت بعد 5 محاولات: ${description}`, 3);
  }

  emit('info', 'النسخة تعمل الآن');
  // نبضة دورية تُظهر أن العملية حية (المحرك يراقب العملية نفسها أيضاً)
  const heartbeat = setInterval(() => {
    emit('debug', 'heartbeat', { rssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10 });
  }, 60000);
  heartbeat.unref();

  process.on('unhandledRejection', (reason) => {
    logger.error('وعد مرفوض غير معالج', { error: String(reason && reason.message ? reason.message : reason) });
  });
  process.on('uncaughtException', (err) => {
    logger.error('استثناء غير معالج', { error: String(err && err.message) });
    try { ctx.repos.logs.append('error', String(err && err.stack ? err.stack : err)); } catch (_) { /* تجاهل */ }
    setTimeout(() => process.exit(1), 100);
  });
}

if (require.main === module) {
  main().catch((err) => {
    emit('error', `فشل تشغيل النسخة: ${err && err.message}`);
    process.exit(1);
  });
}

module.exports = { main };
