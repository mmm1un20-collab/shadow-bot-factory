'use strict';
/**
 * handlers/admin.js - نقطة دخول لوحة الأدمن.
 * /admin و /admin_panel مقيّدان بـ ADMIN_ID من متغيرات البيئة.
 */
const { isAdminId } = require('../utils/validation');
const { show } = require('../core/ui');
const { btn } = require('../utils/keyboards');

function register({ bot, router, deps }) {
  require('../admin/panel').register({ bot, router, deps });

  bot.command(['admin', 'admin_panel', 'panel'], async (ctx) => {
    if (!isAdminId(deps.config, ctx.from.id)) {
      await ctx.reply('⛔️ هذا الأمر غير متاح.');
      return;
    }
    require('../admin/panel').renderHome(ctx, deps);
  });

  bot.command('stats', async (ctx) => {
    if (!isAdminId(deps.config, ctx.from.id)) {
      await ctx.reply('⛔️ هذا الأمر غير متاح.');
      return;
    }
    const s = deps.services.stats.overview(deps.db);
    await show(ctx, [
      '📊 <b>إحصائيات سريعة</b>',
      '',
      `👥 ${s.users} مستخدم`,
      `🤖 ${s.bots} بوت (${s.runningBots} يعمل)`,
      `🪵 ${s.errors24h} خطأ في 24 ساعة`,
    ].join('\n'), [[btn('🛡 لوحة الأدمن', 'adm:home')]]);
  });
}

module.exports = register;
