'use strict';
/**
 * handlers/textRouter.js - موجّه الرسائل النصية حسب خطوة الجلسة الحالية.
 * كل معالج يسجّل خطوته في deps.textSteps حتى لا يتكرر منطق التوجيه.
 */
const { show } = require('../core/ui');

function register({ bot, deps }) {
  bot.on('text', async (ctx) => {
    const text = (ctx.message && ctx.message.text) || '';
    if (text.startsWith('/')) return; // الأوامر لها معالجاتها
    const session = ctx.session || {};
    const handler = session.step ? deps.textSteps.get(session.step) : null;
    if (!handler) {
      await show(ctx, 'اختر من القائمة بالأزرار 👇', require('../utils/keyboards').mainMenu());
      return;
    }
    try {
      await handler(ctx, text, deps);
    } catch (err) {
      deps.logger.error('خطأ في خطوة نصية', { step: session.step, error: String(err.message) });
      await ctx.reply(`⚠️ ${(err && err.userMessage) || 'حدث خطأ، حاول مرة أخرى.'}`);
    }
  });
}

module.exports = register;
