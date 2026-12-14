'use strict';
/**
 * admin/panel.js - لوحة الأدمن الكاملة.
 * كل إجراء يتحقق من ADMIN_ID في الخادم (وليس بإخفاء الأزرار).
 */
const { show, alert, notify } = require('../core/ui');
const { btn, grid, backRow } = require('../utils/keyboards');
const { escapeHtml, statusLabel, formatDate, formatBytes, formatDuration } = require('../utils/format');
const { AppError, appError } = require('../utils/errors');

const PAGE_SIZE = 6;

/** يتحقق من صلاحية الأدمن في الخادم لكل إجراء */
function requireAdmin(ctx) {
  if (!ctx.state || !ctx.state.isAdmin) {
    throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
  }
  return true;
}

function wrap(handler) {
  return async (ctx, args, parsed) => {
    requireAdmin(ctx);
    await handler(ctx, args, parsed);
  };
}

async function renderHome(ctx, deps) {
  const s = deps.services.stats.overview(deps.db);
  const hosting = deps.pm.hosting || { available: false };
  const lines = [
    '🛡 <b>لوحة الأدمن</b>',
    '',
    `👥 المستخدمون: <b>${s.users}</b> (محظور: ${s.bannedUsers})`,
    `🤖 البوتات: <b>${s.bots}</b>`,
    `🟢 تعمل: ${s.runningBots} | ⚪️ متوقفة: ${s.stoppedBots} | 🔴 أعطال: ${s.crashedBots}`,
    `🧩 القوالب: ${s.enabledTemplates} مفعّل من ${s.templates}`,
    `📨 طلبات معلّقة: ${s.pendingRequests}`,
    `💾 الذاكرة المستهلكة: ${Number(s.memoryMb).toFixed(1)} ميجابايت`,
    `🪵 أخطاء 24 ساعة: ${s.errors24h}`,
    '',
    `🖥 الاستضافة: ${hosting.available ? `متاحة (${hosting.driver})` : 'غير متاحة'}`,
  ];
  await show(ctx, lines.join('\n'), [
    [btn('👥 المستخدمون', 'adm:users:0'), btn('🤖 البوتات', 'adm:bots:0')],
    [btn('🧩 القوالب', 'adm:templates'), btn('🔘 أزرار البوتات', 'adm:buttons')],
    [btn('🖥 الخوادم', 'adm:servers')],
    [btn('📨 طلبات الإنشاء', 'adm:requests'), btn('📈 المراقبة', 'adm:monitor')],
    [btn('🪵 سجلات الأخطاء', 'adm:errors'), btn('📢 الإعلانات', 'adm:broadcast')],
    [btn('⚙️ إعدادات المنصة', 'adm:settings'), btn('💾 النسخ الاحتياطي', 'adm:backup')],
    [btn('🔄 تحديث', 'adm:home')],
    ...backRow('menu'),
  ]);
}

async function renderUsers(ctx, deps, page = 0) {
  const offset = Math.max(0, Number(page) || 0) * PAGE_SIZE;
  const users = deps.services.users.list(deps.db, { limit: PAGE_SIZE, offset });
  const total = deps.services.users.count(deps.db);
  const rows = users.map((u) => [
    btn(`${u.is_banned ? '🚫' : '👤'} ${u.first_name || u.telegram_id}`, `adm:user:${u.id}`),
  ]);
  if (total > offset + PAGE_SIZE) rows.push([btn('⬅️ التالي', `adm:users:${Number(page) + 1}`)]);
  if (Number(page) > 0) rows.push([btn('➡️ السابق', `adm:users:${Number(page) - 1}`)]);
  rows.push(...backRow('adm'));
  await show(
    ctx,
    [`👥 <b>المستخدمون</b> — ${total}`, '', `صفحة ${Number(page) + 1}`, users.length ? 'اختر مستخدماً:' : 'لا يوجد مستخدمون.'].join('\n'),
    rows
  );
}

async function renderUser(ctx, deps, userId) {
  const user = deps.services.users.getById(deps.db, userId);
  if (!user) throw appError('NOT_FOUND', 'المستخدم غير موجود.');
  const bots = deps.services.bots.listByUser(deps.db, user.id);
  const lines = [
    `👤 <b>${escapeHtml(user.first_name || 'بدون اسم')}</b>`,
    '',
    `🆔 تيليجرام: <code>${escapeHtml(user.telegram_id)}</code>`,
    `🔗 المستخدم: ${user.username ? '@' + escapeHtml(user.username) : '-'}`,
    `🚫 محظور: ${user.is_banned ? 'نعم' : 'لا'}`,
    `📅 انضم: ${formatDate(user.created_at, deps.config.timezone)}`,
    `🕒 آخر ظهور: ${formatDate(user.last_seen_at, deps.config.timezone)}`,
    `🤖 البوتات: ${bots.length}`,
    ...bots.slice(0, 8).map((b) => `• ${escapeHtml(b.name)} — ${statusLabel(b.instance_status || 'created')}`),
  ];
  await show(ctx, lines.join('\n'), [
    [btn(user.is_banned ? '✅ إلغاء الحظر' : '🚫 حظر المستخدم', `adm:ban:${user.id}`)],
    ...backRow('adm'),
  ]);
}

async function renderBots(ctx, deps, page = 0) {
  const offset = Math.max(0, Number(page) || 0) * PAGE_SIZE;
  const bots = deps.services.bots.listAll(deps.db, { limit: PAGE_SIZE, offset });
  const total = deps.services.bots.countAll(deps.db);
  const rows = bots.map((b) => [btn(`${b.instance_status === 'running' ? '🟢' : '⚪️'} ${b.name}`, `adm:bot:${b.id}`)]);
  if (total > offset + PAGE_SIZE) rows.push([btn('⬅️ التالي', `adm:bots:${Number(page) + 1}`)]);
  if (Number(page) > 0) rows.push([btn('➡️ السابق', `adm:bots:${Number(page) - 1}`)]);
  rows.push(...backRow('adm'));
  await show(ctx, [`🤖 <b>البوتات</b> — ${total}`, '', `صفحة ${Number(page) + 1}`].join('\n'), rows);
}

async function renderBot(ctx, deps, botId) {
  const bot = deps.services.bots.getById(deps.db, botId);
  if (!bot) throw appError('NOT_FOUND', 'البوت غير موجود.');
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  const runtime = instance ? await deps.pm.status(instance.id) : null;
  const owner = deps.services.users.getById(deps.db, bot.user_id);
  const lines = [
    `🤖 <b>${escapeHtml(bot.name)}</b>`,
    '',
    `👤 المالك: <code>${escapeHtml(owner ? owner.telegram_id : '-')}</code>`,
    `🧩 القالب: ${escapeHtml(bot.template_id)}`,
    `🔗 @${escapeHtml(bot.username || '-')}`,
    `📊 الحالة: ${statusLabel(runtime ? runtime.status : bot.status)}`,
    runtime ? `💾 الذاكرة: ${runtime.rssMb} ميجابايت` : '',
    runtime && runtime.uptimeMs ? `⏱ التشغيل: ${formatDuration(runtime.uptimeMs)}` : '',
    runtime && runtime.lastError ? `⚠️ آخر خطأ: ${escapeHtml(String(runtime.lastError).slice(0, 160))}` : '',
    `📅 أُنشئ: ${formatDate(bot.created_at, deps.config.timezone)}`,
  ].filter(Boolean);
  const controls = [];
  if (instance) {
    const running = runtime && (runtime.status === 'running' || runtime.status === 'starting');
    controls.push([
      running ? btn('⏹ إيقاف', `adm:stopbot:${bot.id}`) : btn('▶️ تشغيل', `adm:startbot:${bot.id}`),
      btn('🔄 إعادة تشغيل', `adm:restartbot:${bot.id}`),
    ]);
    controls.push([btn('🪵 سجلات', `adm:botlogs:${bot.id}`)]);
  }
  controls.push([btn('🗑 حذف', `adm:deletebot:${bot.id}`)]);
  controls.push(...backRow('adm'));
  await show(ctx, lines.join('\n'), controls);
}

async function renderBotLogs(ctx, deps, botId) {
  const bot = deps.services.bots.getById(deps.db, botId);
  if (!bot) throw appError('NOT_FOUND', 'البوت غير موجود.');
  const instance = deps.services.bots.getInstance(deps.db, bot.id);
  const logs = instance ? deps.services.logs.list(deps.db, instance.id, { limit: 15 }) : [];
  const body = logs.length
    ? logs.slice().reverse().map((l) => `${l.level === 'error' ? '🔴' : l.level === 'warn' ? '🟡' : 'ℹ️'} ${escapeHtml(String(l.message).slice(0, 200))}`).join('\n')
    : 'لا توجد سجلات.';
  await show(ctx, `🪵 <b>سجلات ${escapeHtml(bot.name)}</b>\n\n${body}`, [
    [btn('🔄 تحديث', `adm:botlogs:${bot.id}`)],
    [btn('🔙 رجوع', `adm:bot:${bot.id}`)],
  ]);
}

async function renderTemplates(ctx, deps) {
  const templates = deps.services.templates.listAll(deps.db);
  const rows = templates.map((t) => [
    btn(`${t.enabled ? '✅' : '⛔️'} ${t.name}`, `adm:toggletemplate:${t.id}`),
  ]);
  rows.push(...backRow('adm'));
  const lines = ['🧩 <b>القوالب</b>', '', 'اضغط على القالب لتفعيله أو تعطيله:', ''];
  for (const t of templates) {
    lines.push(`• ${escapeHtml(t.name)} — ${t.enabled ? 'مفعّل' : 'معطّل'} (${t.runtime})`);
  }
  await show(ctx, lines.join('\n'), rows);
}

async function renderServers(ctx, deps) {
  const servers = deps.services.hosting.listServers(deps.db);
  const hosting = deps.pm.hosting || {};
  const lines = ['🖥 <b>خوادم الاستضافة</b>', '', `المشغّل الحالي: ${hosting.driver || 'غير متاح'}`, ''];
  for (const s of servers) {
    const count = deps.services.hosting.countInstancesOnServer(deps.db, s.id);
    lines.push(`• ${escapeHtml(s.name)} — ${statusLabel(s.status)} — نسخ: ${count}/${s.max_instances} — حد الذاكرة: ${s.max_memory_mb}MB`);
  }
  if (!servers.length) lines.push('لا توجد خوادم مسجلة.');
  await show(ctx, lines.join('\n'), [[btn('🔄 تحديث', 'adm:servers')], ...backRow('adm')]);
}

async function renderRequests(ctx, deps) {
  const requests = deps.services.requests.listPending(deps.db, 5);
  if (!requests.length) {
    await show(ctx, '📨 <b>طلبات الإنشاء</b>\n\nلا توجد طلبات معلّقة.', [[btn('🔄 تحديث', 'adm:requests')], ...backRow('adm')]);
    return;
  }
  const lines = ['📨 <b>طلبات الإنشاء المعلّقة</b>', ''];
  const rows = [];
  for (const r of requests) {
    lines.push(`• #${r.id} — ${escapeHtml(r.bot_name)} — ${escapeHtml(r.template_name)} — <code>${escapeHtml(r.owner_telegram_id)}</code>`);
    rows.push([btn(`✅ قبول #${r.id}`, `adm:approve:${r.id}`), btn(`❌ رفض #${r.id}`, `adm:reject:${r.id}`)]);
  }
  rows.push([btn('🔄 تحديث', 'adm:requests')], ...backRow('adm'));
  await show(ctx, lines.join('\n'), rows);
}

async function renderMonitor(ctx, deps) {
  const rows = deps.db.prepare(
    `SELECT i.*, b.name AS bot_name FROM bot_instances i JOIN bots b ON b.id = i.bot_id ORDER BY i.memory_rss_mb DESC LIMIT 10`
  ).all();
  const lines = ['📈 <b>مراقبة الموارد</b>', ''];
  if (!rows.length) lines.push('لا توجد نسخ.');
  for (const r of rows) {
    lines.push(`• ${escapeHtml(r.bot_name)} — ${statusLabel(r.status)} — ذاكرة ${r.memory_rss_mb || 0}/${r.memory_limit_mb}MB — إعادة تشغيل ${r.restart_count}`);
  }
  const total = rows.reduce((sum, r) => sum + Number(r.memory_rss_mb || 0), 0);
  lines.push('', `💾 الإجمالي: ${total.toFixed(1)} ميجابايت`);
  await show(ctx, lines.join('\n'), [[btn('🔄 تحديث', 'adm:monitor')], ...backRow('adm')]);
}

async function renderErrors(ctx, deps) {
  const rows = deps.db.prepare(
    `SELECT l.*, b.name AS bot_name FROM bot_logs l JOIN bot_instances i ON i.id = l.instance_id JOIN bots b ON b.id = i.bot_id
      WHERE l.level = 'error' ORDER BY l.id DESC LIMIT 12`
  ).all();
  const lines = ['🪵 <b>أحدث أخطاء البوتات</b>', ''];
  if (!rows.length) lines.push('لا توجد أخطاء مسجلة. 🎉');
  for (const r of rows) {
    lines.push(`🔴 ${escapeHtml(r.bot_name)}: ${escapeHtml(String(r.message).slice(0, 160))}`);
  }
  await show(ctx, lines.join('\n'), [[btn('🔄 تحديث', 'adm:errors')], ...backRow('adm')]);
}

async function renderSettings(ctx, deps) {
  const s = deps.services.settings.all(deps.db);
  const onOff = (v) => (['1', 'true', 'on'].includes(String(v).toLowerCase()) ? '✅ مفعّل' : '⛔️ متوقف');
  const lines = [
    '⚙️ <b>إعدادات المنصة</b>',
    '',
    `📝 طلب موافقة الأدمن قبل الإنشاء: ${onOff(s.require_approval)}`,
    `🛠 وضع الصيانة: ${onOff(s.maintenance_mode)}`,
    `🚀 السماح بإنشاء بوتات جديدة: ${onOff(s.allow_new_bots)}`,
    `📦 الحد الأقصى للبوتات لكل مستخدم: ${s.max_bots_per_user}`,
    `📤 تشغيل الكود المرفوع (قوالب الاستضافة): ${onOff(s.uploaded_code_enabled)}`,
    `📢 إعلان نشط: ${s.announcement ? 'نعم' : 'لا'}`,
    `🏷 اسم المنصة: ${escapeHtml(s.platform_name)}`,
  ];
  await show(ctx, lines.join('\n'), [
    [btn(`📝 موافقة الإنشاء: ${onOff(s.require_approval)}`, 'adm:togglerequire'), btn(`🛠 الصيانة: ${onOff(s.maintenance_mode)}`, 'adm:togglemaintenance')],
    [btn(`🚀 إنشاء جديد: ${onOff(s.allow_new_bots)}`, 'adm:toggleallownew')],
    [btn(`📤 الكود المرفوع: ${onOff(s.uploaded_code_enabled)}`, 'adm:toggleuploadedcode')],
    [btn('📦 تعديل حد البوتات', 'adm:setmaxbots'), btn('📢 تعيين إعلان', 'adm:setannouncement')],
    [btn('🔄 تحديث', 'adm:settings')],
    ...backRow('adm'),
  ]);
}

async function renderBackup(ctx, deps) {
  const backups = deps.services.backups.list(deps.config.backupsDir).slice(0, 6);
  const lines = ['💾 <b>النسخ الاحتياطي</b>', '', `المسار: <code>${escapeHtml(deps.config.backupsDir)}</code>`, ''];
  if (!backups.length) lines.push('لا توجد نسخ بعد.');
  for (const b of backups) {
    lines.push(`• ${b.name} — ${formatBytes(b.sizeBytes)} — ${formatDate(b.createdAt, deps.config.timezone)}`);
  }
  const rows = [[btn('➕ إنشاء نسخة الآن', 'adm:backupcreate')]];
  for (const b of backups.slice(0, 3)) {
    rows.push([btn(`♻️ استعادة ${b.name.slice(-19, -3)}`, `adm:backuprestore:${b.name}`)]);
  }
  rows.push([btn('🔄 تحديث', 'adm:backup')], ...backRow('adm'));
  await show(ctx, lines.join('\n'), rows);
}

function register({ router, deps }) {
  const { db, services } = deps;

  router.nav('adm', wrap(async (ctx) => renderHome(ctx, deps)));
  router.on('adm', 'home', wrap(async (ctx) => renderHome(ctx, deps)));

  router.on('adm', 'users', wrap(async (ctx, args) => renderUsers(ctx, deps, args[0] || 0)));
  router.on('adm', 'user', wrap(async (ctx, args) => renderUser(ctx, deps, args[0])));
  router.on('adm', 'ban', wrap(async (ctx, args) => {
    const user = services.users.getById(db, args[0]);
    if (!user) throw appError('NOT_FOUND', 'المستخدم غير موجود.');
    const next = !user.is_banned;
    services.users.setBanned(db, user.id, next);
    services.audit.record(db, { actor: ctx.from.id, action: next ? 'ban_user' : 'unban_user', target: `user:${user.id}` });
    await notify(ctx, next ? '🚫 تم حظر المستخدم.' : '✅ تم إلغاء الحظر.');
    await renderUser(ctx, deps, user.id);
  }));

  router.on('adm', 'bots', wrap(async (ctx, args) => renderBots(ctx, deps, args[0] || 0)));
  router.on('adm', 'bot', wrap(async (ctx, args) => renderBot(ctx, deps, args[0])));
  router.on('adm', 'botlogs', wrap(async (ctx, args) => renderBotLogs(ctx, deps, args[0])));

  router.on('adm', 'stopbot', wrap(async (ctx, args) => {
    const instance = services.bots.getInstance(db, args[0]);
    if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة لهذا البوت.');
    await deps.pm.stop(instance.id, { actor: `admin:${ctx.from.id}` });
    services.audit.record(db, { actor: ctx.from.id, action: 'admin_stop_bot', target: `bot:${args[0]}` });
    await notify(ctx, '⏹ تم إيقاف البوت.');
    await renderBot(ctx, deps, args[0]);
  }));

  router.on('adm', 'startbot', wrap(async (ctx, args) => {
    const instance = services.bots.getInstance(db, args[0]);
    if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة لهذا البوت.');
    const result = await deps.pm.start(instance.id, { actor: `admin:${ctx.from.id}` });
    services.audit.record(db, { actor: ctx.from.id, action: 'admin_start_bot', target: `bot:${args[0]}`, details: result });
    await notify(ctx, result.ok ? '▶️ تم تشغيل البوت.' : `⚠️ ${result.message}`);
    await renderBot(ctx, deps, args[0]);
  }));

  router.on('adm', 'restartbot', wrap(async (ctx, args) => {
    const instance = services.bots.getInstance(db, args[0]);
    if (!instance) throw appError('NOT_FOUND', 'لا توجد نسخة لهذا البوت.');
    const result = await deps.pm.restart(instance.id, { actor: `admin:${ctx.from.id}` });
    await notify(ctx, result.ok ? '🔄 تمت إعادة التشغيل.' : `⚠️ ${result.message}`);
    await renderBot(ctx, deps, args[0]);
  }));

  router.on('adm', 'deletebot', wrap(async (ctx, args) => {
    const bot = services.bots.getById(db, args[0]);
    if (!bot) throw appError('NOT_FOUND', 'البوت غير موجود.');
    const instance = services.bots.getInstance(db, bot.id);
    if (instance) { try { await deps.pm.stop(instance.id, { actor: `admin:${ctx.from.id}`, silent: true }); } catch (_) { /* تجاهل */ } }
    services.bots.softDelete(db, bot.id);
    services.audit.record(db, { actor: ctx.from.id, action: 'admin_delete_bot', target: `bot:${bot.id}` });
    await notify(ctx, '🗑 تم حذف البوت.');
    await renderBots(ctx, deps, 0);
  }));

  router.on('adm', 'templates', wrap(async (ctx) => renderTemplates(ctx, deps)));
  router.on('adm', 'toggletemplate', wrap(async (ctx, args) => {
    const template = services.templates.getById(db, args[0]);
    if (!template) throw appError('NOT_FOUND', 'القالب غير موجود.');
    services.templates.setEnabled(db, template.id, !template.enabled);
    services.audit.record(db, { actor: ctx.from.id, action: 'toggle_template', target: template.id });
    await renderTemplates(ctx, deps);
  }));

  router.on('adm', 'servers', wrap(async (ctx) => renderServers(ctx, deps)));
  router.on('adm', 'requests', wrap(async (ctx) => renderRequests(ctx, deps)));
  router.on('adm', 'monitor', wrap(async (ctx) => renderMonitor(ctx, deps)));
  router.on('adm', 'errors', wrap(async (ctx) => renderErrors(ctx, deps)));
  router.on('adm', 'settings', wrap(async (ctx) => renderSettings(ctx, deps)));
  router.on('adm', 'backup', wrap(async (ctx) => renderBackup(ctx, deps)));

  router.on('adm', 'togglerequire', wrap(async (ctx) => {
    const next = !services.settings.getBool(db, 'require_approval');
    services.settings.set(db, 'require_approval', next ? '1' : '0');
    services.audit.record(db, { actor: ctx.from.id, action: 'toggle_require_approval', details: next });
    await renderSettings(ctx, deps);
  }));

  router.on('adm', 'togglemaintenance', wrap(async (ctx) => {
    const next = !services.settings.getBool(db, 'maintenance_mode');
    services.settings.set(db, 'maintenance_mode', next ? '1' : '0');
    services.audit.record(db, { actor: ctx.from.id, action: 'toggle_maintenance', details: next });
    await renderSettings(ctx, deps);
  }));

  router.on('adm', 'toggleallownew', wrap(async (ctx) => {
    const next = !services.settings.getBool(db, 'allow_new_bots');
    services.settings.set(db, 'allow_new_bots', next ? '1' : '0');
    services.audit.record(db, { actor: ctx.from.id, action: 'toggle_allow_new_bots', details: next });
    await renderSettings(ctx, deps);
  }));

  router.on('adm', 'toggleuploadedcode', wrap(async (ctx) => {
    const next = !services.settings.getBool(db, 'uploaded_code_enabled');
    services.settings.set(db, 'uploaded_code_enabled', next ? '1' : '0');
    services.audit.record(db, { actor: ctx.from.id, action: 'toggle_uploaded_code', details: next });
    await notify(ctx, next ? '📤 تم تفعيل تشغيل الكود المرفوع (يُطبق عند إعادة تشغيل البوتات).' : '📤 تم إيقاف تشغيل الكود المرفوع. سترفض بوتات الاستضافة أي رفع جديد بعد إعادة تشغيلها.');
    await renderSettings(ctx, deps);
  }));

  router.on('adm', 'setmaxbots', wrap(async (ctx) => {
    ctx.session.step = 'admin:maxbots';
    deps.session.set(ctx.chat.id, ctx.session);
    await show(ctx, '📦 أرسل الحد الأقصى لعدد البوتات لكل مستخدم (1-20):', [[btn('❌ إلغاء', 'adm:settings')]]);
  }));

  router.on('adm', 'setannouncement', wrap(async (ctx) => {
    ctx.session.step = 'admin:announcement';
    deps.session.set(ctx.chat.id, ctx.session);
    await show(ctx, '📢 أرسل نص الإعلان (أو /clear لحذفه):', [[btn('❌ إلغاء', 'adm:settings')]]);
  }));

  router.on('adm', 'broadcast', wrap(async (ctx) => {
    ctx.session.step = 'admin:broadcast';
    deps.session.set(ctx.chat.id, ctx.session);
    await show(
      ctx,
      '📢 <b>إعلان عام</b>\n\nأرسل نص الرسالة التي ستُرسل لكل المستخدمين غير المحظورين.',
      [[btn('❌ إلغاء', 'adm:home')]]
    );
  }));

  router.on('adm', 'approve', wrap(async (ctx, args) => {
    const request = services.requests.getById(db, args[0]);
    if (!request || request.status !== 'pending') throw appError('NOT_FOUND', 'الطلب غير موجود أو تمت مراجعته.');
    services.requests.markReviewed(db, request.id, 'approved', ctx.from.id);
    services.audit.record(db, { actor: ctx.from.id, action: 'approve_request', target: `request:${request.id}` });
    await notify(ctx, `✅ تم قبول الطلب #${request.id}.`);
    const owner = services.users.getById(db, request.user_id);
    if (owner) {
      try {
        await deps.bot.telegram.sendMessage(
          owner.telegram_id,
          `✅ تمت الموافقة على طلب إنشاء البوت "${request.bot_name}". أنشئه الآن من القائمة: إنشاء بوت.`
        );
      } catch (_) { /* قد يكون المستخدم حظر البوت */ }
    }
    await renderRequests(ctx, deps);
  }));

  router.on('adm', 'reject', wrap(async (ctx, args) => {
    const request = services.requests.getById(db, args[0]);
    if (!request || request.status !== 'pending') throw appError('NOT_FOUND', 'الطلب غير موجود أو تمت مراجعته.');
    services.requests.markReviewed(db, request.id, 'rejected', ctx.from.id);
    services.audit.record(db, { actor: ctx.from.id, action: 'reject_request', target: `request:${request.id}` });
    await notify(ctx, `❌ تم رفض الطلب #${request.id}.`);
    const owner = services.users.getById(db, request.user_id);
    if (owner) {
      try {
        await deps.bot.telegram.sendMessage(owner.telegram_id, `❌ تم رفض طلب إنشاء البوت "${request.bot_name}".`);
      } catch (_) { /* تجاهل */ }
    }
    await renderRequests(ctx, deps);
  }));

  router.on('adm', 'backupcreate', wrap(async (ctx) => {
    const backup = services.backups.create(db, deps.config.backupsDir, deps.config.databasePath);
    services.audit.record(db, { actor: ctx.from.id, action: 'backup_create', target: backup.name });
    await notify(ctx, `💾 تم إنشاء نسخة: ${backup.name} (${formatBytes(backup.sizeBytes)})`);
    await renderBackup(ctx, deps);
  }));

  router.on('adm', 'backuprestore', wrap(async (ctx, args) => {
    await show(
      ctx,
      `♻️ <b>استعادة النسخة</b>\n\n<code>${escapeHtml(args[0])}</code>\n\nسيتم استبدال بيانات المستخدمين والبوتات الحالية بمحتوى النسخة.`,
      [
        [btn('✅ نعم، استعادة', `adm:backupconfirm:${args[0]}`)],
        [btn('❌ إلغاء', 'adm:backup')],
      ]
    );
  }));

  router.on('adm', 'backupconfirm', wrap(async (ctx, args) => {
    const result = services.backups.restore(db, deps.config.backupsDir, args[0]);
    services.audit.record(db, { actor: ctx.from.id, action: 'backup_restore', target: args[0], details: result });
    await notify(ctx, `♻️ تمت الاستعادة (${result.violations} مشكلة مفاتيح خارجية).`);
    await renderBackup(ctx, deps);
  }));

  // خطوات نصية خاصة بالأدمن
  deps.textSteps.set('admin:maxbots', async (ctx, text) => {
    requireAdmin(ctx);
    const n = parseInt(text.trim(), 10);
    if (!Number.isFinite(n) || n < 1 || n > 20) {
      await notify(ctx, '⚠️ أرسل رقماً بين 1 و20.');
      return;
    }
    services.settings.set(db, 'max_bots_per_user', String(n));
    services.audit.record(db, { actor: ctx.from.id, action: 'set_max_bots', details: n });
    ctx.session.step = null;
    deps.session.set(ctx.chat.id, ctx.session);
    await notify(ctx, `✅ تم ضبط الحد على ${n}.`);
    await renderSettings(ctx, deps);
  });

  deps.textSteps.set('admin:announcement', async (ctx, text) => {
    requireAdmin(ctx);
    const value = text.trim() === '/clear' ? '' : text.trim().slice(0, 1000);
    services.settings.set(db, 'announcement', value);
    services.audit.record(db, { actor: ctx.from.id, action: 'set_announcement' });
    ctx.session.step = null;
    deps.session.set(ctx.chat.id, ctx.session);
    await notify(ctx, value ? '✅ تم تعيين الإعلان.' : '✅ تم حذف الإعلان.');
    await renderSettings(ctx, deps);
  });

  deps.textSteps.set('admin:broadcast', async (ctx, text) => {
    requireAdmin(ctx);
    const body = text.trim().slice(0, 3000);
    if (body.length < 2) {
      await notify(ctx, '⚠️ النص قصير جداً.');
      return;
    }
    ctx.session.step = null;
    deps.session.set(ctx.chat.id, ctx.session);
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_banned = 0').get().c || 0);
    await notify(ctx, `📢 جاري الإرسال إلى ${total} مستخدماً...`);
    let sent = 0;
    let failed = 0;
    const pageSize = 200;
    let lastId = 0;
    // نمر على كل المستخدمين على صفحات (وليس أول 500 فقط)
    for (;;) {
      const page = db.prepare('SELECT id, telegram_id FROM users WHERE is_banned = 0 AND id > ? ORDER BY id LIMIT ?').all(lastId, pageSize);
      if (!page.length) break;
      for (const user of page) {
        try {
          await deps.bot.telegram.sendMessage(user.telegram_id, body);
          sent += 1;
        } catch (_) {
          failed += 1;
        }
        await new Promise((resolve) => setTimeout(resolve, 40)); // احترام حدود Telegram
      }
      lastId = page[page.length - 1].id;
    }
    services.audit.record(db, { actor: ctx.from.id, action: 'broadcast', details: { sent, failed } });
    await notify(ctx, `✅ تم الإرسال: ${sent} نجح، ${failed} فشل.`);
    await renderHome(ctx, deps);
  });
}

module.exports = { register, requireAdmin, renderHome };
