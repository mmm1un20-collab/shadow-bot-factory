'use strict';
/**
 * core/router.js - موزّع أزرار موحّد.
 * صيغة callback_data: scope:action:arg1:arg2 (الحد الأقصى 64 بايت من Telegram)
 */
const { AppError } = require('../utils/errors');

const MAX_CALLBACK_LENGTH = 64;

function buildCallback(scope, action, ...args) {
  const data = [scope, action, ...args.map((a) => String(a))].join(':');
  if (data.length > MAX_CALLBACK_LENGTH) {
    throw new AppError('VALIDATION', 'معرّف الزر طويل جداً');
  }
  return data;
}

function parseCallback(data) {
  const parts = String(data || '').split(':');
  if (parts.length < 2) return null;
  return { scope: parts[0], action: parts[1], args: parts.slice(2) };
}

class Router {
  constructor({ logger }) {
    this.logger = logger;
    this.routes = new Map();
    this.navHandlers = new Map();
  }

  /** يسجّل معالجاً لزر: scope:action */
  on(scope, action, handler) {
    this.routes.set(`${scope}:${action}`, handler);
    return this;
  }

  /** يسجّل وجهة تنقل: nav:<target> */
  nav(target, handler) {
    this.navHandlers.set(String(target), handler);
    return this;
  }

  async dispatch(ctx) {
    const data = ctx.callbackQuery && ctx.callbackQuery.data;
    if (!data) return false;
    const parsed = parseCallback(data);
    if (!parsed) {
      await safeAnswer(ctx, 'زر غير معروف');
      return false;
    }

    let handler = null;
    if (parsed.scope === 'nav') {
      handler = this.navHandlers.get(parsed.action) || this.navHandlers.get('menu');
    } else {
      handler = this.routes.get(`${parsed.scope}:${parsed.action}`);
    }

    if (!handler) {
      this.logger.warn('زر غير مرتبط', { data });
      await safeAnswer(ctx, 'هذا الزر غير متاح حالياً');
      return false;
    }

    await safeAnswer(ctx);
    await handler(ctx, parsed.args, parsed);
    return true;
  }
}

async function safeAnswer(ctx, text) {
  try {
    if (text) await ctx.answerCbQuery(text);
    else await ctx.answerCbQuery();
  } catch (_) {
    /* الاستجابة للضغط ليست حرجة */
  }
}

module.exports = { Router, buildCallback, parseCallback, safeAnswer };
