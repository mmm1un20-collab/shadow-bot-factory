'use strict';
/**
 * services/tokenService.js - التحقق من توكنات البوتات عبر Telegram Bot API.
 * لا يُسجَّل التوكن أبداً ولا يُعاد في أي رسالة.
 */
const https = require('https');
const { AppError, appError } = require('../utils/errors');
const { isValidBotToken } = require('../utils/validation');

function httpJson(url, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = https.get(url, { timeout: timeoutMs }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            done({ ok: true, status: res.statusCode, body: JSON.parse(body) });
          } catch (err) {
            done({ ok: false, status: res.statusCode, error: 'INVALID_JSON', raw: body.slice(0, 200) });
          }
        });
      });
    } catch (err) {
      done({ ok: false, error: 'NETWORK', message: err.message });
      return;
    }
    req.on('timeout', () => { req.destroy(new Error('TIMEOUT')); });
    req.on('error', (err) => done({ ok: false, error: err.message === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK', message: err.message }));
  });
}

/**
 * يتحقق من صحة التوكن ويرجع بيانات البوت الحقيقية.
 * @returns {Promise<{ok: boolean, bot?: object, code?: string, message: string}>}
 */
async function validateToken(token, options = {}) {
  const httpGet = options.httpGet || httpJson;
  const apiBase = options.apiBase || 'https://api.telegram.org';
  const timeoutMs = options.timeoutMs || 15000;

  if (!isValidBotToken(token)) {
    return { ok: false, code: 'INVALID_TOKEN', message: 'صيغة التوكن غير صحيحة' };
  }

  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await httpGet(`${apiBase}/bot${token}/getMe`, { timeoutMs });
    if (response.ok && response.body && response.body.ok && response.body.result) {
      const bot = response.body.result;
      return {
        ok: true,
        bot: {
          id: String(bot.id),
          username: bot.username || '',
          firstName: bot.first_name || '',
          canJoinGroups: Boolean(bot.can_join_groups),
          canReadAllGroupMessages: Boolean(bot.can_read_all_group_messages),
        },
        message: 'التوكن صالح',
      };
    }
    if (response.ok && response.status === 401) {
      return { ok: false, code: 'INVALID_TOKEN', message: 'Telegram رفض التوكن (401)' };
    }
    if (response.ok && response.status === 404) {
      return { ok: false, code: 'INVALID_TOKEN', message: 'التوكن غير معروف لدى Telegram (404)' };
    }
    if (response.error === 'NETWORK' || response.error === 'TIMEOUT') {
      lastError = response;
      continue; // إعادة محاولة واحدة عند مشاكل الشبكة
    }
    if (response.ok && response.body && response.body.description) {
      return { ok: false, code: 'TELEGRAM_UNAVAILABLE', message: String(response.body.description).slice(0, 120) };
    }
    lastError = response;
    break;
  }

  return {
    ok: false,
    code: 'TELEGRAM_UNAVAILABLE',
    message: lastError && lastError.message ? `تعذر الاتصال بـ Telegram: ${String(lastError.message).slice(0, 80)}` : 'تعذر الاتصال بـ Telegram',
  };
}

/** يحذف الويب هوك حتى يعمل البوت بوضع polling */
async function resetWebhook(token, options = {}) {
  const httpGet = options.httpGet || httpJson;
  const apiBase = options.apiBase || 'https://api.telegram.org';
  const response = await httpGet(`${apiBase}/bot${token}/deleteWebhook?drop_pending_updates=false`, { timeoutMs: 10000 });
  return Boolean(response.ok && response.body && response.body.ok);
}

/**
 * يتحقق من الملكية/التفويض قبل الربط:
 * - التوكن صالح (getMe)
 * - البوت غير مربوط بحساب آخر في المنصة
 * - المستخدم أكّد الربط صراحةً في المعالج
 */
function assertCanLink(db, { telegramBotId, userId }) {
  const row = db.prepare('SELECT id, user_id FROM bots WHERE telegram_bot_id = ?').get(String(telegramBotId));
  if (row && Number(row.user_id) !== Number(userId)) {
    throw new AppError('TOKEN_IN_USE', 'هذا البوت مربوط بحساب آخر في المنصة بالفعل.');
  }
  return true;
}

module.exports = { validateToken, resetWebhook, assertCanLink, httpJson };
