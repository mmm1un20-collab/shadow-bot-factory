'use strict';
/**
 * handlers/start.js - رسالة الترحيب والقائمة الرئيسية.
 */
const { mainMenu, adminRow } = require('../utils/keyboards');
const { show } = require('../core/ui');
const { escapeHtml } = require('../utils/format');

function welcomeText(deps, ctx) {
  const name = escapeHtml((ctx.from && ctx.from.first_name) || 'صديقي');
  const platformName = escapeHtml(deps.services.settings.get(deps.db, 'platform_name', 'SHADOW BOT FACTORY'));
  return [
    `👋 أهلاً <b>${name}</b> في <b>${platformName}</b>`,
    '',
    'منصة واحدة لإنشاء بوتات تيليجرام وإدارتها واستضافتها 24/7.',
    '',
    '🧩 اختر نوع البوت من القوالب الجاهزة',
    '🔑 أرسل توكن بوتك مرة واحدة (يُشفَّر ولا يظهر في أي سجل)',
    '🚀 المنصة تشغّله وتحافظ عليه وتعيد تشغيله تلقائياً',
    '',
    'اختر من القائمة:',
  ].join('\n');
}

async function renderMainMenu(ctx, deps) {
  const rows = [...mainMenu(), ...adminRow(ctx.state && ctx.state.isAdmin)];
  await show(ctx, welcomeText(deps, ctx), rows);
}

function register({ bot, router, deps }) {
  bot.start(async (ctx) => {
    deps.session.reset(ctx.chat.id);
    await renderMainMenu(ctx, deps);
  });

  bot.command('menu', async (ctx) => {
    deps.session.reset(ctx.chat.id);
    await renderMainMenu(ctx, deps);
  });

  router.nav('menu', async (ctx) => {
    await renderMainMenu(ctx, deps);
  });

  router.on('menu', 'home', async (ctx) => renderMainMenu(ctx, deps));

  router.on('menu', 'create', async (ctx) => require('./create').renderTemplatePicker(ctx, deps));
  router.on('menu', 'mybots', async (ctx) => require('./mybots').renderBotList(ctx, deps));
  router.on('menu', 'buttons', async (ctx) => require('./buttons').renderButtons(ctx, deps));
  router.on('menu', 'hosting', async (ctx) => require('./hosting').renderHosting(ctx, deps));
  router.on('menu', 'templates', async (ctx) => require('./templates').renderTemplates(ctx, deps));
  router.on('menu', 'help', async (ctx) => require('./help').renderHelp(ctx, deps));
  router.on('menu', 'account', async (ctx) => require('./account').renderAccount(ctx, deps));
  router.on('menu', 'settings', async (ctx) => require('./settings').renderSettings(ctx, deps));
}

module.exports = register;
module.exports.renderMainMenu = renderMainMenu;
module.exports.welcomeText = welcomeText;
