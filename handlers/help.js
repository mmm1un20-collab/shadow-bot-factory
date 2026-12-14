'use strict';
/**
 * handlers/help.js - صفحة المساعدة.
 */
const { show } = require('../core/ui');
const { btn, backRow } = require('../utils/keyboards');

async function renderHelp(ctx, deps) {
  const lines = [
    '❓ <b>المساعدة</b>',
    '',
    '<b>كيف أنشئ بوتاً؟</b>',
    '1) اضغط "🤖 إنشاء بوت" واختر القالب',
    '2) أرسل اسم البوت',
    '3) أرسل التوكن من @BotFather (سيتم حذف رسالتك)',
    '4) اضغط "إنشاء وتشغيل"',
    '',
    '<b>كيف أحصل على توكن؟</b>',
    'افتح @BotFather ← /newbot ← اختر اسماً ← انسخ التوكن كاملاً.',
    '',
    '<b>أوامر المنصة</b>',
    '/start — القائمة الرئيسية',
    '/menu — القائمة الرئيسية',
    '/cancel — إلغاء أي عملية جارية',
    '/id — عرض رقم تيليجرام الخاص بك',
    '',
    '<b>ملاحظات مهمة</b>',
    '• التوكن يُشفَّر ولا يظهر في أي رسالة أو سجل.',
    '• إذا كان البوت يعمل في مكان آخر (أو عليه ويب هوك) سيتم إيقافه هناك عند التشغيل هنا.',
    '• أي بوت يستهلك أكثر من حد الذاكرة أو التخزين يتم إيقافه تلقائياً لحماية الخادم.',
    '• الاستضافة الحقيقية تعتمد على موارد الخادم؛ إذا كانت غير متاحة ستظهر رسالة واضحة.',
  ];
  const contact = deps.services.settings.get(deps.db, 'support_contact', '');
  if (contact) lines.push('', `📮 للتواصل: ${contact}`);
  await show(ctx, lines.join('\n'), [
    [btn('🤖 إنشاء بوت', 'menu:create')],
    ...backRow('menu'),
  ]);
}

function register({ bot, router, deps }) {
  router.nav('help', async (ctx) => renderHelp(ctx, deps));
  bot.command('id', async (ctx) => {
    await ctx.reply(`🆔 رقم تيليجرام الخاص بك: <code>${ctx.from.id}</code>`, { parse_mode: 'HTML' });
  });
  bot.command('help', async (ctx) => renderHelp(ctx, deps));
}

module.exports = register;
module.exports.renderHelp = renderHelp;
