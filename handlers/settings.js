'use strict';
/**
 * handlers/settings.js - إعدادات المستخدم (محفوظة في قاعدة البيانات).
 */
const { show, notify } = require('../core/ui');
const { btn, backRow } = require('../utils/keyboards');
const { escapeHtml } = require('../utils/format');

async function renderSettings(ctx, deps) {
  const user = ctx.state.user;
  const settings = deps.services.users.getSettings(user);
  const notifications = settings.notifications !== false;
  const lines = [
    '⚙️ <b>الإعدادات</b>',
    '',
    `🔔 إشعارات التشغيل والأخطاء: ${notifications ? 'مفعّلة' : 'متوقفة'}`,
    `🌍 اللغة: العربية`,
    `🕒 المنطقة الزمنية: ${escapeHtml(deps.config.timezone)}`,
    '',
    'الإعدادات تُحفظ في حسابك وتُطبق على رسائل المنصة.',
  ];
  await show(ctx, lines.join('\n'), [
    [btn(notifications ? '🔕 إيقاف الإشعارات' : '🔔 تفعيل الإشعارات', 'usr:togglenotify')],
    ...backRow('menu'),
  ]);
}

function register({ router, deps }) {
  router.nav('settings', async (ctx) => renderSettings(ctx, deps));

  router.on('usr', 'togglenotify', async (ctx) => {
    const user = ctx.state.user;
    const settings = deps.services.users.getSettings(user);
    const next = settings.notifications === false;
    deps.services.users.updateSettings(deps.db, user.id, { notifications: next });
    await notify(ctx, next ? '🔔 تم تفعيل الإشعارات.' : '🔕 تم إيقاف الإشعارات.');
    await renderSettings(ctx, deps);
  });
}

module.exports = register;
module.exports.renderSettings = renderSettings;
