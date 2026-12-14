'use strict';
/**
 * core/ui.js - مساعدات عرض الرسائل: تعديل الرسالة الحالية بدل إغراق المستخدم برسائل جديدة.
 */
const { logger } = require('../utils/logger');

function keyboard(rows) {
  return { inline_keyboard: rows.filter((r) => Array.isArray(r) && r.length) };
}

async function show(ctx, text, rows = [], options = {}) {
  const markup = rows.length ? keyboard(rows) : undefined;
  const params = { parse_mode: 'HTML', ...options, ...(markup ? { reply_markup: markup } : {}) };

  if (ctx.callbackQuery && ctx.callbackQuery.message) {
    try {
      const edited = await ctx.editMessageText(text, params);
      if (edited && edited.message_id) ctx.session && (ctx.session.messageId = edited.message_id);
      return edited;
    } catch (err) {
      const description = String((err && err.description) || (err && err.message) || '');
      if (description.includes('message is not modified')) return null;
      if (description.includes('message to edit not found') || description.includes('MESSAGE_ID_INVALID')) {
        return reply(ctx, text, params);
      }
      logger.warn('فشل تعديل الرسالة، سيتم الإرسال كرسالة جديدة', { error: description });
      return reply(ctx, text, params);
    }
  }
  return reply(ctx, text, params);
}

async function reply(ctx, text, params) {
  try {
    const sent = await ctx.reply(text, params);
    if (sent && ctx.session) ctx.session.messageId = sent.message_id;
    return sent;
  } catch (err) {
    logger.error('فشل إرسال رسالة', { error: String((err && err.message) || err) });
    return null;
  }
}

/** رسالة قصيرة مؤقتة (تنبيه) */
async function notify(ctx, text) {
  try {
    await ctx.reply(text, { parse_mode: 'HTML' });
  } catch (_) {
    /* تجاهل */
  }
}

async function alert(ctx, text) {
  try {
    await ctx.answerCbQuery(text, { show_alert: true });
  } catch (_) {
    /* تجاهل */
  }
}

module.exports = { show, reply, notify, alert, keyboard };
