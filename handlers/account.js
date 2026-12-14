'use strict';
/**
 * handlers/account.js - صفحة الحساب.
 */
const { show } = require('../core/ui');
const { btn, backRow } = require('../utils/keyboards');
const { escapeHtml, formatDate } = require('../utils/format');

async function renderAccount(ctx, deps) {
  const user = ctx.state.user;
  const bots = deps.services.bots.listByUser(deps.db, user.id);
  const maxBots = deps.services.users.maxBotsFor(
    deps.db,
    user.id,
    deps.services.settings.getInt(deps.db, 'max_bots_per_user', deps.config.maxBotsPerUser)
  );
  const sub = deps.db.prepare("SELECT * FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(user.id);
  const lines = [
    '👤 <b>حسابي</b>',
    '',
    `🆔 رقم تيليجرام: <code>${escapeHtml(user.telegram_id)}</code>`,
    `📛 الاسم: ${escapeHtml(user.first_name || '-')}`,
    `🔗 اسم المستخدم: ${user.username ? '@' + escapeHtml(user.username) : 'غير موجود'}`,
    `📅 تاريخ الانضمام: ${formatDate(user.created_at, deps.config.timezone)}`,
    '',
    `🤖 البوتات: ${bots.length} من ${maxBots}`,
    `📦 الخطة: ${escapeHtml(sub ? sub.plan : 'free')}`,
    sub && sub.expires_at ? `⏳ تنتهي: ${formatDate(sub.expires_at, deps.config.timezone)}` : '',
    '',
    ctx.state.isAdmin ? '🛡 أنت أدمن المنصة.' : '',
  ].filter(Boolean);
  await show(ctx, lines.join('\n'), [
    [btn('📦 بوتاتي', 'menu:mybots')],
    ...backRow('menu'),
  ]);
}

function register({ router, deps }) {
  router.nav('account', async (ctx) => renderAccount(ctx, deps));
}

module.exports = register;
module.exports.renderAccount = renderAccount;
