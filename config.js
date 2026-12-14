'use strict';
/**
 * config.js - تحميل والتحقق من إعدادات المنصة من متغيرات البيئة.
 * لا يحتوي هذا الملف على أي أسرار؛ كل الأسرار تأتي من .env
 */
const path = require('path');
const fs = require('fs');

try {
  require('dotenv').config({ path: path.join(__dirname, '.env') });
} catch (err) {
  // dotenv غير مثبت بعد (مثلاً أثناء npm install) - نكمل بمتغيرات البيئة
}

const ROOT = __dirname;

function str(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const trimmed = String(value).trim();
  return trimmed === '' ? fallback : trimmed;
}

function int(value, fallback) {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

function num(value, fallback) {
  const n = parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function bool(value, fallback) {
  const v = str(value, '').toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return fallback;
}

/**
 * يبني كائن الإعدادات من كائن بيئة (قابل للاختبار بدون process.env)
 */
function buildConfig(env = process.env) {
  const databasePathRaw = str(env.DATABASE_PATH, 'data/shadow.db');
  const databasePath = databasePathRaw === ':memory:'
    ? ':memory:'
    : path.resolve(ROOT, databasePathRaw);

  const adminIds = str(env.ADMIN_ID, '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

  return {
    root: ROOT,
    env: str(env.NODE_ENV, 'production'),

    // --- هوية المنصة ---
    botToken: str(env.BOT_TOKEN, ''),
    adminId: adminIds[0] || '',
    adminIds,

    // --- قاعدة البيانات ---
    dbDriver: str(env.DB_DRIVER, 'auto'),
    databasePath,
    timezone: str(env.TIMEZONE, 'Africa/Cairo'),

    // --- الأمان ---
    encryptionKey: str(env.ENCRYPTION_KEY, ''),

    // --- السجلات ---
    logLevel: str(env.LOG_LEVEL, 'info'),
    logDir: path.resolve(ROOT, str(env.LOG_DIR, 'data/logs')),

    // --- الاستضافة ---
    hostingMode: str(env.HOSTING_MODE, 'auto'), // auto | process | docker | disabled
    dockerEnabled: str(env.DOCKER_ENABLED, 'auto'), // auto | true | false
    instanceDir: path.resolve(ROOT, str(env.INSTANCES_DIR, 'data/instances')),
    backupsDir: path.resolve(ROOT, str(env.BACKUPS_DIR, 'data/backups')),
    defaultMemoryMb: int(env.DEFAULT_MEMORY_MB, 256),
    maxMemoryMb: int(env.MAX_MEMORY_MB, 512),
    defaultCpuLimit: num(env.DEFAULT_CPU_LIMIT, 0.5),
    defaultDiskMb: int(env.DEFAULT_DISK_MB, 512),
    monitorIntervalMs: int(env.MONITOR_INTERVAL_MS, 20000),
    maxRestarts: int(env.MAX_RESTARTS, 3),
    restartWindowMs: int(env.RESTART_WINDOW_MS, 10 * 60 * 1000),
    stopGraceMs: int(env.STOP_GRACE_MS, 6000),

    // --- الحدود ---
    maxBotsPerUser: int(env.MAX_BOTS_PER_USER, 2),
    rateLimitPerMinute: int(env.RATE_LIMIT_PER_MINUTE, 30),
    tokenAttemptsPerHour: int(env.TOKEN_ATTEMPTS_PER_HOUR, 6),
    allowNewBots: bool(env.ALLOW_NEW_BOTS, true),
    maxLogLinesPerInstance: int(env.MAX_LOG_LINES_PER_INSTANCE, 500),

    // --- المسارات الخارجية ---
    nodeBinary: str(env.NODE_BINARY, 'node'),
    pythonBinary: str(env.PYTHON_BINARY, 'python3'),
    phpBinary: str(env.PHP_BINARY, 'php'),

    // --- أدوات تشغيل قد لا تأتي مع صورة الاستضافة (php / pip) ---
    phpBinary: str(env.PHP_BINARY, ''),
    pythonPipPath: str(env.SHADOW_PIP_PATH, ''),

    // --- إضافات التشغيل ---
    publicBaseUrl: str(env.PUBLIC_BASE_URL, ''),
    maxUploadMb: int(env.MAX_UPLOAD_MB, 20),
    autoStartOnBoot: bool(env.AUTO_START_ON_BOOT, true),
    dockerImageNode: str(env.DOCKER_IMAGE_NODE, 'node:22-alpine'),
    dockerImagePython: str(env.DOCKER_IMAGE_PYTHON, 'python:3.12-alpine'),

    // --- Telegram API ---
    telegramApiTimeoutMs: int(env.TELEGRAM_API_TIMEOUT_MS, 15000),
    telegramApiBase: str(env.TELEGRAM_API_BASE, 'https://api.telegram.org'),

    // --- مزود الذكاء الاصطناعي الافتراضي (قالب ai-chat) ---
    aiDefaultBaseUrl: str(env.AI_BASE_URL, ''),
    aiDefaultModel: str(env.AI_MODEL, ''),
  };
}

/**
 * يتحقق من صحة الإعدادات ويعيد مصفوفة أخطاء بالعربية (فارغة = سليم)
 */
function validateConfig(config, options = {}) {
  const errors = [];
  const requireBot = options.requireBot !== false;

  if (requireBot) {
    if (!config.botToken) {
      errors.push('BOT_TOKEN غير موجود: ضع توكن البوت الرئيسي من @BotFather في ملف .env');
    } else if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(config.botToken)) {
      errors.push('BOT_TOKEN غير صالح: الصيغة الصحيحة أرقام ثم ":" ثم سلسلة أحرف');
    }
    if (!config.adminId) {
      errors.push('ADMIN_ID غير موجود: ضع رقم تيليجرام الخاص بك في ملف .env');
    } else if (!/^\d{5,}$/.test(config.adminId)) {
      errors.push('ADMIN_ID غير صالح: يجب أن يكون رقماً فقط (بدون @ أو مسافات)');
    }
  }

  if (!config.encryptionKey) {
    errors.push('ENCRYPTION_KEY غير موجود: مطلوب لتشفير توكنات البوتات ومفاتيح API');
  } else if (config.encryptionKey.length < 16) {
    errors.push('ENCRYPTION_KEY قصير جداً: استخدم 32 حرفاً على الأقل أو 64 حرف hex');
  }

  if (!['auto', 'process', 'docker', 'disabled'].includes(config.hostingMode)) {
    errors.push('HOSTING_MODE غير صالح: القيم المسموحة auto | process | docker | disabled');
  }
  if (!['auto', 'node', 'better'].includes(config.dbDriver)) {
    errors.push('DB_DRIVER غير صالح: القيم المسموحة auto | node | better');
  }
  if (config.defaultMemoryMb < 64 || config.defaultMemoryMb > config.maxMemoryMb) {
    errors.push(`DEFAULT_MEMORY_MB يجب أن يكون بين 64 و MAX_MEMORY_MB (${config.maxMemoryMb})`);
  }
  if (config.databasePath !== ':memory:') {
    const dir = path.dirname(config.databasePath);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      errors.push(`لا يمكن إنشاء مجلد قاعدة البيانات (${dir}): ${err.message}`);
    }
  }
  return errors;
}

const config = buildConfig(process.env);

module.exports = { config, buildConfig, validateConfig, ROOT };
