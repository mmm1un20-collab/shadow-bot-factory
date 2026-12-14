'use strict';
/**
 * handlers/mybots.js - لوحة المستخدم: إدارة بوتاته (تشغيل/إيقاف/إعادة تشغيل/سجلات/حذف).
 * كل إجراء يتحقق من الملكية في الخادم قبل التنفيذ.
 */
const { show, alert, notify } = require('../core/ui');
const { btn, grid, backRow } = require('../utils/keyboards');
const { escapeHtml, statusLabel, formatDate, formatDuration, formatBytes } = require('../utils/format');
const { appError } = require('../utils/errors');

async function renderBotList(ctx, deps) {
  const bots = deps.services.bots.listByUser(deps.db, ctx.state.user.id);
  if (!bots.length) {
    await show(
      ctx,
      ['📦 <b>بوتاتي</b>', '', 'لا يوجد لديك بوتات بعد.', 'ابدأ بإنشاء بوت من القائمة الرئيسية.'].join('\n'),
      [
        [btn('🤖 إنشاء بوت', 'menu:create')],
        [btn('🏠 القائمة الرئيسية', 'nav:menu')],
      ]
    );
    return;
  }
  const rows = grid(bots.map((b) => btn(`${b.status === 'running' ? '🟢' : '⚪️'} ${b.name}`, `mybot:view:${b.id}`)), 1);
  rows.push(...backRow('menu'));
  await show(
    ctx,
    [`📦 <b>بوتاتي</b> (${bots.length})`, '', 'اختر بوتاً لإدارته:'].join('\n'),
    rows
  );
}

async function renderBotDetail(ctx, deps, botId) {
  const user = ctx.state.user;
  const bot = deps.services.bots.assertOwner(deps.db, botId, user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  const runtime = instance ? await deps.pm.status(instance.id) : null;
  const template = deps.services.templates.getById(deps.db, bot.template_id);
  const status = runtime ? runtime.status : (instance ? instance.status : 'created');

  const lines = [
    `🤖 <b>${escapeHtml(bot.name)}</b>`,
    '',
    `🧩 القالب: ${escapeHtml(template ? template.name : bot.template_id)}`,
    `🔗 المعرّف: @${escapeHtml(bot.username || '-')}`,
    `📊 الحالة: ${statusLabel(status)}`,
    runtime && runtime.uptimeMs ? `⏱ مدة التشغيل: ${formatDuration(runtime.uptimeMs)}` : '',
    runtime ? `💾 الذاكرة: ${runtime.rssMb || 0} من ${runtime.memoryLimitMb} ميجابايت` : '',
    runtime && runtime.restartCount ? `🔄 مرات إعادة التشغيل: ${runtime.restartCount}` : '',
    `📅 أُنشئ: ${formatDate(bot.created_at, deps.config.timezone)}`,
    runtime && runtime.lastError ? `\n⚠️ آخر خطأ: ${escapeHtml(String(runtime.lastError).slice(0, 200))}` : '',
  ].filter(Boolean);

  const isRunning = status === 'running' || status === 'starting';
  const controls = [];
  if (isRunning) {
    controls.push([btn('⏹ إيقاف', `mybot:stop:${bot.id}`), btn('🔄 إعادة تشغيل', `mybot:restart:${bot.id}`)]);
  } else {
    controls.push([btn('▶️ تشغيل', `mybot:start:${bot.id}`), btn('🔄 إعادة تشغيل', `mybot:restart:${bot.id}`)]);
  }
  controls.push([btn('🪵 سجلات الأخطاء', `mybot:logs:${bot.id}`), btn('ℹ️ معلومات', `mybot:info:${bot.id}`)]);
  controls.push([btn('🗑 حذف البوت', `mybot:delete:${bot.id}`)]);
  controls.push(...backRow('mybots'));

  await show(ctx, lines.join('\n'), controls);
}

async function renderLogs(ctx, deps, botId) {
  const bot = deps.services.bots.assertOwner(deps.db, botId, ctx.state.user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  if (!instance) {
    await show(ctx, 'لا توجد نسخة استضافة لهذا البوت.', [[btn('🔙 رجوع', `mybot:view:${bot.id}`)]]);
    return;
  }
  const logs = deps.services.logs.list(deps.db, instance.id, { limit: 12 });
  const errors = deps.services.logs.list(deps.db, instance.id, { limit: 5, level: 'error' });
  const shown = errors.length ? errors : logs;
  const body = shown.length
    ? shown.slice().reverse().map((row) => {
      const icon = row.level === 'error' ? '🔴' : row.level === 'warn' ? '🟡' : row.level === 'system' ? '⚙️' : 'ℹ️';
      return `${icon} ${escapeHtml(String(row.message).slice(0, 220))}`;
    }).join('\n')
    : 'لا توجد سجلات بعد.';

  await show(
    ctx,
    [
      `🪵 <b>سجلات ${escapeHtml(bot.name)}</b>`,
      '',
      body,
      '',
      `📅 ${formatDate(new Date(), deps.config.timezone)}`,
    ].join('\n'),
    [
      [btn('🔄 تحديث', `mybot:logs:${bot.id}`)],
      [btn('🔙 رجوع', `mybot:view:${bot.id}`)],
    ]
  );
}

async function renderInfo(ctx, deps, botId) {
  const bot = deps.services.bots.assertOwner(deps.db, botId, ctx.state.user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  const dataDir = instance ? `${deps.config.instanceDir}/${bot.id}` : '-';
  const lines = [
    `ℹ️ <b>معلومات ${escapeHtml(bot.name)}</b>`,
    '',
    `🆔 رقم البوت في المنصة: <code>${bot.id}</code>`,
    `🤖 معرّف تيليجرام: <code>${escapeHtml(bot.telegram_bot_id || '-')}</code>`,
    `🧩 القالب: <code>${escapeHtml(bot.template_id)}</code>`,
    instance ? `🖥 النسخة: <code>${instance.id}</code>` : '',
    instance ? `📊 حالة النسخة: ${statusLabel(instance.status)}` : '',
    instance ? `💾 حدود الذاكرة: ${instance.memory_limit_mb} ميجابايت` : '',
    instance ? `🧮 حدود المعالج: ${instance.cpu_limit}` : '',
    instance ? `🗄 حدود التخزين: ${formatBytes(instance.disk_limit_mb * 1024 * 1024)}` : '',
    `📁 مجلد البيانات: <code>${escapeHtml(dataDir)}</code>`,
    '',
    '🔒 التوكن مشفّر ولا يمكن عرضه من أي واجهة.',
  ].filter(Boolean);
  await show(ctx, lines.join('\n'), [[btn('🔙 رجوع', `mybot:view:${bot.id}`)]]);
}

async function doStart(ctx, deps, botId) {
  const bot = deps.services.bots.assertOwner(deps.db, botId, ctx.state.user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة استضافة لهذا البوت.');
  const result = await deps.pm.start(instance.id, { actor: `user:${ctx.state.user.telegram_id}` });
  if (!result.ok) {
    await alert(ctx, `⚠️ ${result.message}`);
    await renderBotDetail(ctx, deps, bot.id);
    return;
  }
  await notify(ctx, '✅ تم تشغيل البوت.');
  await renderBotDetail(ctx, deps, bot.id);
}

async function doStop(ctx, deps, botId) {
  const bot = deps.services.bots.assertOwner(deps.db, botId, ctx.state.user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة استضافة لهذا البوت.');
  await deps.pm.stop(instance.id, { actor: `user:${ctx.state.user.telegram_id}` });
  await notify(ctx, '⏹ تم إيقاف البوت.');
  await renderBotDetail(ctx, deps, bot.id);
}

async function doRestart(ctx, deps, botId) {
  const bot = deps.services.bots.assertOwner(deps.db, botId, ctx.state.user.id);
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة استضافة لهذا البوت.');
  const result = await deps.pm.restart(instance.id, { actor: `user:${ctx.state.user.telegram_id}` });
  await notify(ctx, result.ok ? '🔄 تمت إعادة التشغيل.' : `⚠️ ${result.message}`);
  await renderBotDetail(ctx, deps, bot.id);
}

function register({ router, deps }) {
  router.on('mybot', 'view', async (ctx, args) => renderBotDetail(ctx, deps, args[0]));
  router.on('mybot', 'logs', async (ctx, args) => renderLogs(ctx, deps, args[0]));
  router.on('mybot', 'info', async (ctx, args) => renderInfo(ctx, deps, args[0]));
  router.on('mybot', 'start', async (ctx, args) => doStart(ctx, deps, args[0]));
  router.on('mybot', 'stop', async (ctx, args) => doStop(ctx, deps, args[0]));
  router.on('mybot', 'restart', async (ctx, args) => doRestart(ctx, deps, args[0]));

  router.on('mybot', 'delete', async (ctx, args) => {
    const bot = deps.services.bots.assertOwner(deps.db, args[0], ctx.state.user.id);
    await show(
      ctx,
      [
        `🗑 <b>حذف ${escapeHtml(bot.name)}</b>`,
        '',
        'سيتم إيقاف البوت وحذف بياناته من المنصة نهائياً.',
        'توكن البوت يبقى صالحاً في تيليجرام (يمكنك استخدامه في مكان آخر).',
        '',
        'هل أنت متأكد؟',
      ].join('\n'),
      [
        [btn('✅ نعم، احذف', `mybot:confirmdelete:${bot.id}`)],
        [btn('❌ إلغاء', `mybot:view:${bot.id}`)],
      ]
    );
  });

  router.on('mybot', 'confirmdelete', async (ctx, args) => {
    const bot = deps.services.bots.assertOwner(deps.db, args[0], ctx.state.user.id);
    const instance = deps.services.bots.getInstance(deps.db, bot.id);
    if (instance) {
      try { await deps.pm.stop(instance.id, { actor: `user:${ctx.state.user.telegram_id}`, silent: true }); } catch (_) { /* تجاهل */ }
    }
    deps.services.bots.softDelete(deps.db, bot.id);
    try {
      require('fs').rmSync(`${deps.config.instanceDir}/${bot.id}`, { recursive: true, force: true });
    } catch (_) { /* تجاهل */ }
    deps.services.audit.record(deps.db, { actor: ctx.state.user.telegram_id, action: 'delete_bot', target: `bot:${bot.id}` });
    await notify(ctx, '🗑 تم حذف البوت.');
    await renderBotList(ctx, deps);
  });
}

module.exports = register;
module.exports.renderBotList = renderBotList;
module.exports.renderBotDetail = renderBotDetail;
