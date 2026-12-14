'use strict';
/**
 * utils/validation.js - تحقق مركزي من المدخلات.
 */
const path = require('path');

const BOT_TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const TELEGRAM_ID_RE = /^\d{5,20}$/;

function isValidBotToken(token) {
  return typeof token === 'string' && BOT_TOKEN_RE.test(token.trim());
}

function isValidTelegramId(id) {
  return typeof id === 'string' && TELEGRAM_ID_RE.test(id.trim());
}

function isAdminId(config, telegramId) {
  const id = String(telegramId ?? '').trim();
  if (!id) return false;
  return (config.adminIds || []).map(String).includes(id);
}

/**
 * تنظيف اسم بوت/عنصر: يزيل محارف التحكم ويحدد الطول
 */
function sanitizeText(input, { min = 1, max = 64, allowNewlines = false } = {}) {
  if (typeof input !== 'string') return null;
  let text = input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (!allowNewlines) text = text.replace(/[\r\n\t]+/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length < min || text.length > max) return null;
  return text;
}

function isValidUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

/**
 * يمنع الخروج من مجلد معيّن (path traversal)
 */
function isInside(parentDir, candidate) {
  const parent = path.resolve(parentDir) + path.sep;
  const target = path.resolve(candidate);
  return target === path.resolve(parentDir) || target.startsWith(parent);
}

function safeJoin(parentDir, ...segments) {
  const target = path.resolve(parentDir, ...segments.map((s) => String(s).replace(/[/\\]/g, '_')));
  if (!isInside(parentDir, target)) throw new Error('مسار غير مسموح');
  return target;
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** يتحقق من أن النص يحتوي حروفاً عربية أو لاتينية على الأقل */
function looksLikeName(text) {
  return typeof text === 'string' && /[A-Za-z\u0600-\u06FF]/.test(text);
}

module.exports = {
  BOT_TOKEN_RE,
  isValidBotToken,
  isValidTelegramId,
  isAdminId,
  sanitizeText,
  isValidUrl,
  isInside,
  safeJoin,
  clampInt,
  looksLikeName,
};
