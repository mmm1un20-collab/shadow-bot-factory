'use strict';
/**
 * handlers/create.js - معالج إنشاء البوت خطوة بخطوة.
 * التوكن لا يُخزَّن نصاً صريحاً ولا يظهر في أي رسالة أو سجل.
 */
const { show, alert, notify } = require('../core/ui');
const { btn, grid, backRow, backCancelRow } = require('../utils/keyboards');
const { escapeHtml, statusLabel } = require('../utils/format');
const { sanitizeText, isValidBotToken, looksLikeName } = require('../utils/validation');
const { AppError, appError } = require('../utils/errors');

const MAX_NAME = 40;

function templateExtraFields(template) {
  const features = (() => {
    try { return JSON.parse(template.features || '[]'); } catch (_) { return []; }
  })();
  return features;
}

function requiresAiKey(templateId) {
  return templateId === 'ai';
}

// قوالب داخلية لا تُعرض للمستخدم (factory-button آلية داخلية للأزرار الجاهزة)
const INTERNAL_TEMPLATES = new Set(['factory-button']);

async function renderTemplatePicker(ctx, deps) {
  const templates = deps.services.templates.listEnabled(deps.db).filter((t) => !INTERNAL_TEMPLATES.has(t.id));
  const buttons = require('../services/buttonService').listPublished(deps.db);
  if (!templates.length && !buttons.length) {
    await show(ctx, '⚠️ لا توجد قوالب متاحة حالياً. تواصل مع الأدمن.', [backRow('menu')]);
    return;
  }
  const rows = grid(templates.map((t) => btn(t.name, `tpl:show:${t.id}`)), 2);
  // أزرار الأدمن تظهر في نفس شاشة الإنشاء جنب القوالب، وباسم الأدمن نفسه
  for (const b of buttons) {
    rows.push([btn(`🧩 ${b.label}`, `btn:pick:${b.id}`)]);
  }
  rows.push(...backRow('menu'));
  await show(
    ctx,
    ['🧩 <b>اختر نوع البوت</b>', '', 'كل قالب بوت جاهز يعمل فعلياً بعد الإنشاء، ولكل قالب أوامره وخصائصه.', ''].join('\n'),
    rows
  );
}

async function renderTemplateDetails(ctx, deps, templateId) {
  const template = deps.services.templates.getById(deps.db, templateId);
  if (!template) throw appError('NOT_FOUND', 'القالب غير موجود.');
  const features = templateExtraFields(template);
  const lines = [
    `🧩 <b>${escapeHtml(template.name)}</b>`,
    '',
    escapeHtml(template.description),
    '',
    features.length ? `✨ <b>المميزات:</b>\n${features.map((f) => `• ${escapeHtml(f)}`).join('\n')}` : '',
    '',
    `⚙️ بيئة التشغيل: ${template.runtime === 'python' ? 'Python' : 'Node.js'}`,
    `🔖 الإصدار: ${escapeHtml(template.version)}`,
    requiresAiKey(template.id) ? '\n🔑 ستحتاج مفتاح مزود ذكاء اصطناعي (اختياري أثناء الإنشاء).' : '',
  ].filter(Boolean);

  await show(ctx, lines.join('\n'), [
    [btn('✅ متابعة الإنشاء', `create:start:${template.id}`)],
    [btn('🔙 رجوع', 'nav:create')],
  ]);
}

function ensureCanCreate(ctx, deps) {
  const { db, config, services } = deps;
  if (!deps.services.settings.getBool(db, 'allow_new_bots') && !ctx.state.isAdmin) {
    throw appError('DISABLED', 'إنشاء البوتات متوقف مؤقتاً من الأدمن.');
  }
  if (!deps.pm.isAvailable()) {
    throw new AppError('HOSTING_UNAVAILABLE', (deps.pm.hosting && deps.pm.hosting.reason) || 'خدمة الاستضافة غير متاحة حالياً.');
  }
  const settingsMax = services.settings.getInt(db, 'max_bots_per_user', config.maxBotsPerUser);
  const max = services.users.maxBotsFor(db, ctx.state.user.id, settingsMax);
  const current = services.bots.countByUser(db, ctx.state.user.id);
  if (current >= max && !ctx.state.isAdmin) {
    throw appError('QUOTA', `وصلت للحد الأقصى (${max}) من البوتات. احذف بوتاً أو تواصل مع الأدمن.`);
  }
  return max;
}

async function askName(ctx, deps, templateId, extra = {}) {
  const session = ctx.session;
  session.step = 'create:name';
  session.data = { templateId, ...extra };
  deps.session.set(ctx.chat.id, session);
  await show(
    ctx,
    [
      '📝 <b>اسم البوت</b>',
      '',
      'أرسل اسماً واضحاً لبوتك (من 2 إلى 40 حرفاً).',
      'مثال: بوت خدمة العملاء',
      '',
      'أرسل /cancel للإلغاء.',
    ].join('\n'),
    [[btn('❌ إلغاء', 'nav:menu')]]
  );
}

async function handleName(ctx, text, deps) {
  const session = ctx.session;
  const name = sanitizeText(text, { min: 2, max: MAX_NAME });
  if (!name || !looksLikeName(name)) {
    await notify(ctx, '⚠️ الاسم غير صالح. أرسل اسماً بين 2 و40 حرفاً يحتوي حروفاً.');
    return;
  }
  session.data = { ...(session.data || {}), name };
  if (session.data.pendingTokenEnc && session.data.telegramBotId) {
    // الكود المرفوع كان فيه توكنه، فلا نطلبه مرة تانية
    session.data = { ...session.data, tokenEnc: session.data.pendingTokenEnc };
    delete session.data.pendingTokenEnc;
    session.step = 'create:confirm';
    deps.session.set(ctx.chat.id, session);
    await renderConfirm(ctx, deps);
    return;
  }
  session.step = 'create:token';
  deps.session.set(ctx.chat.id, session);

  await show(
    ctx,
    [
      `✅ الاسم: <b>${escapeHtml(name)}</b>`,
      '',
      '🔑 <b>أرسل توكن البوت</b>',
      '',
      '1) افتح @BotFather في تيليجرام',
      '2) أرسل /newbot واتبع الخطوات',
      '3) انسخ التوكن كاملاً وأرسله هنا',
      '',
      '🔒 سيتم حذف رسالتك من المحادثة فور قراءتها، والتوكن يُشفَّر ولا يظهر في أي سجل.',
      '',
      'أرسل /cancel للإلغاء.',
    ].join('\n'),
    [[btn('❌ إلغاء', 'nav:menu')]]
  );
}

async function handleToken(ctx, text, deps) {
  const session = ctx.session;
  const token = String(text).trim();

  // حذف رسالة التوكن فوراً قدر الإمكان
  try { await ctx.deleteMessage(); } catch (_) { /* قد لا تسمح تيليجرام بحذف رسائل قديمة */ }

  if (!isValidBotToken(token)) {
    await notify(ctx, '⚠️ صيغة التوكن غير صحيحة. يجب أن يكون بالشكل: 123456789:AA...');
    return;
  }

  const limit = deps.tokenLimiter.check(`token:${ctx.from.id}`);
  if (!limit.allowed) {
    await notify(ctx, '⏳ محاولات تحقق كثيرة. انتظر قليلاً ثم حاول مرة أخرى.');
    return;
  }

  const status = await show(ctx, '⏳ جاري التحقق من التوكن عبر Telegram...', []);
  void status;

  const result = await deps.services.tokens.validateToken(token, {
    apiBase: deps.config.telegramApiBase,
    timeoutMs: deps.config.telegramApiTimeoutMs,
  });

  if (!result.ok) {
    const message = result.code === 'INVALID_TOKEN'
      ? '❌ التوكن غير صالح. تأكد من نسخه كاملاً من @BotFather ثم أعد المحاولة.'
      : `⚠️ ${result.message}`;
    await show(ctx, message, [
      [btn('🔁 حاول مرة أخرى', `create:retry:${session.data.templateId}`)],
      [btn('❌ إلغاء', 'nav:menu')],
    ]);
    return;
  }

  try {
    deps.services.tokens.assertCanLink(deps.db, { telegramBotId: result.bot.id, userId: ctx.state.user.id });
  } catch (err) {
    await show(ctx, `⚠️ ${err.userMessage || err.message}`, [
      [btn('🔙 رجوع', 'nav:menu')],
    ]);
    return;
  }

  session.data = {
    ...(session.data || {}),
    tokenEnc: deps.box.encrypt(token),
    telegramBotId: result.bot.id,
    username: result.bot.username,
    botFirstName: result.bot.firstName,
  };
  deps.session.set(ctx.chat.id, session);

  if (requiresAiKey(session.data.templateId)) {
    session.step = 'create:key';
    deps.session.set(ctx.chat.id, session);
    await show(
      ctx,
      [
        '🤖 <b>مفتاح مزود الذكاء الاصطناعي</b>',
        '',
        'أرسل مفتاح API لمزود متوافق مع OpenAI (مثل OpenAI أو Groq أو OpenRouter).',
        'سيُشفَّر ويُستخدم من بوتك فقط. لا توجد مفاتيح افتراضية في المنصة.',
        '',
        'أرسل /skip للتخطي (لن يعمل بوت الذكاء الاصطناعي بدون مفتاح).',
      ].join('\n'),
      [[btn('⏭ تخطي', 'create:skipkey')], [btn('❌ إلغاء', 'nav:menu')]]
    );
    return;
  }

  await renderConfirm(ctx, deps);
}

async function handleAiKey(ctx, text, deps) {
  const session = ctx.session;
  const key = String(text).trim();
  try { await ctx.deleteMessage(); } catch (_) { /* تجاهل */ }
  if (key.length < 10) {
    await notify(ctx, '⚠️ المفتاح قصير جداً. أرسل مفتاحاً صحيحاً أو /skip.');
    return;
  }
  session.data = { ...(session.data || {}), aiKeyEnc: deps.box.encrypt(key) };
  session.step = 'create:confirm';
  deps.session.set(ctx.chat.id, session);
  await renderConfirm(ctx, deps);
}

async function renderConfirm(ctx, deps) {
  const session = ctx.session;
  const data = session.data || {};
  const template = deps.services.templates.getById(deps.db, data.templateId);
  // اسم الزر يُقرأ من قاعدة البيانات دائماً حتى لا يظهر اسم عام
  if (data.buttonId) {
    try {
      const row = require('../services/buttonService').getById(deps.db, data.buttonId);
      if (row && row.label) data.buttonLabel = row.label;
    } catch (_) { /* تجاهل */ }
  }
  session.step = 'create:confirm';
  deps.session.set(ctx.chat.id, session);

  const hosting = deps.pm.hosting || {};
  const lines = [
    '🧾 <b>مراجعة الإنشاء</b>',
    '',
    data.buttonId
      ? `🧩 البوت الجاهز: <b>${escapeHtml(data.buttonLabel || 'زر')}</b>`
      : `🧩 القالب: <b>${escapeHtml(template ? template.name : data.templateId)}</b>`,
    `📝 الاسم: <b>${escapeHtml(data.name || '')}</b>`,
    `🤖 البوت: @${escapeHtml(data.username || '')}`,
    `🖥 الاستضافة: ${escapeHtml(hosting.driver === 'docker' ? 'Docker (حاويات معزولة)' : 'عمليات منفصلة مع حدود ومراقبة')}`,
    `💾 الذاكرة: ${deps.config.defaultMemoryMb} ميجابايت`,
    data.aiKeyEnc ? '🔑 مفتاح الذكاء الاصطناعي: محفوظ ومشفّر' : '',
    '',
    '⚠️ بالضغط على "إنشاء وتشغيل" أنت تؤكد أنك مالك هذا البوت أو مفوَّض بإدارته.',
  ].filter(Boolean);

  await show(ctx, lines.join('\n'), [
    [btn('🚀 إنشاء وتشغيل', 'create:confirm')],
    [btn('❌ إلغاء', 'nav:menu')],
  ]);
}

async function doCreate(ctx, deps) {
  const session = ctx.session;
  const data = session.data || {};
  if (!data.tokenEnc || !data.telegramBotId) throw appError('VALIDATION', 'بيانات الإنشاء غير مكتملة. ابدأ من جديد.');

  const user = ctx.state.user;
  const template = deps.services.templates.getById(deps.db, data.templateId);
  if (!template) throw appError('NOT_FOUND', 'القالب غير موجود.');

  ensureCanCreate(ctx, deps);

  const requireApproval = deps.services.settings.getBool(deps.db, 'require_approval');
  if (requireApproval && !ctx.state.isAdmin) {
    deps.services.requests.create(deps.db, { userId: user.id, templateId: template.id, botName: data.name });
    deps.services.audit.record(deps.db, { actor: user.telegram_id, action: 'creation_request', target: template.id });
    deps.session.reset(ctx.chat.id);
    await show(
      ctx,
      [
        '📨 <b>تم إرسال طلب الإنشاء</b>',
        '',
        'سيقوم الأدمن بمراجعة الطلب وتشغيل البوت. ستصلك رسالة عند الموافقة.',
      ].join('\n'),
      [[btn('🏠 القائمة الرئيسية', 'nav:menu')]]
    );
    return;
  }

  await show(ctx, '⏳ جاري إنشاء البوت وتشغيله...', []);

  const token = deps.box.decrypt(data.tokenEnc);
  const hostingServer = deps.pm.server || deps.services.hosting.ensureDefaultServer(deps.db, deps.config, deps.pm.hosting.driver);
  let created;
  try {
    created = deps.services.bots.createBot(deps.db, {
      userId: user.id,
      templateId: template.id,
      name: data.name,
      token,
      tokenEncrypted: data.tokenEnc,
      telegramBotId: data.telegramBotId,
      username: data.username,
      settings: data.buttonId ? { buttonId: Number(data.buttonId) } : {},
      memoryLimitMb: deps.config.defaultMemoryMb,
      cpuLimit: deps.config.defaultCpuLimit,
      diskLimitMb: deps.config.defaultDiskMb,
      hostingServerId: hostingServer ? hostingServer.id : null,
    });
  } catch (err) {
    deps.session.reset(ctx.chat.id);
    throw err;
  }

  if (data.aiKeyEnc) {
    deps.services.bots.setSecret(deps.db, created.bot.id, 'AI_API_KEY', data.aiKeyEnc);
  }

  // حذف أي ويب هوك قديم حتى يعمل البوت بوضع polling
  try { await deps.services.tokens.resetWebhook(token, { apiBase: deps.config.telegramApiBase }); } catch (_) { /* تجاهل */ }

  const startResult = await deps.pm.start(created.instance.id, { actor: `user:${user.telegram_id}` });
  deps.services.audit.record(deps.db, {
    actor: user.telegram_id,
    action: 'create_bot',
    target: `bot:${created.bot.id}`,
    details: { template: template.id, started: startResult.ok },
  });
  deps.session.reset(ctx.chat.id);

  if (startResult.ok) {
    await show(
      ctx,
      [
        '✅ <b>تم إنشاء البوت وتشغيله فعلياً</b>',
        '',
        `🤖 البوت: @${escapeHtml(data.username || '')}`,
        `🧩 القالب: ${escapeHtml(template.name)}`,
        `🟢 الحالة: ${statusLabel('running')}`,
        '',
        'افتح البوت الآن واضغط Start لتبدأ استخدامه.',
        'يمكنك متابعته من "📦 بوتاتي" (سجلات، إيقاف، إعادة تشغيل).',
      ].join('\n'),
      [
        [btn('📦 بوتاتي', 'menu:mybots')],
        [btn('🏠 القائمة الرئيسية', 'nav:menu')],
      ]
    );
    return;
  }

  await show(
    ctx,
    [
      '⚠️ <b>تم إنشاء السجل لكن البوت لم يبدأ</b>',
      '',
      `السبب: ${escapeHtml(startResult.message || 'غير معروف')}`,
      '',
      'يمكنك المحاولة من "📦 بوتاتي" ومراجعة سجلات الأخطاء.',
    ].join('\n'),
    [
      [btn('📦 بوتاتي', 'menu:mybots')],
      [btn('🏠 القائمة الرئيسية', 'nav:menu')],
    ]
  );
}

function register({ bot, router, deps }) {
  deps.textSteps.set('create:name', handleName);
  deps.textSteps.set('create:token', handleToken);
  deps.textSteps.set('create:key', handleAiKey);

  router.on('tpl', 'show', async (ctx, args) => {
    await renderTemplateDetails(ctx, deps, args[0]);
  });

  router.on('create', 'start', async (ctx, args) => {
    const templateId = args[0];
    const template = deps.services.templates.getById(deps.db, templateId);
    if (!template || !template.enabled) throw appError('NOT_FOUND', 'القالب غير متاح.');
    try {
      ensureCanCreate(ctx, deps);
    } catch (err) {
      await alert(ctx, err.userMessage || err.message);
      return;
    }
    await askName(ctx, deps, templateId);
  });

  router.on('create', 'retry', async (ctx, args) => {
    const session = ctx.session;
    session.step = 'create:token';
    session.data = { ...(session.data || {}), templateId: args[0] };
    deps.session.set(ctx.chat.id, session);
    await show(ctx, '🔑 أرسل التوكن مرة أخرى (سيتم حذف رسالتك فور قراءتها).', [[btn('❌ إلغاء', 'nav:menu')]]);
  });

  router.on('create', 'skipkey', async (ctx) => {
    const session = ctx.session;
    session.data = { ...(session.data || {}), aiKeyEnc: null };
    session.step = 'create:confirm';
    deps.session.set(ctx.chat.id, session);
    await renderConfirm(ctx, deps);
  });

  router.on('create', 'confirm', async (ctx) => {
    await doCreate(ctx, deps);
  });

  bot.command('cancel', async (ctx) => {
    deps.session.reset(ctx.chat.id);
    await show(ctx, 'تم الإلغاء. اختر من القائمة 👇', require('../utils/keyboards').mainMenu());
  });
}

module.exports = register;
module.exports.renderTemplatePicker = renderTemplatePicker;
module.exports.renderTemplateDetails = renderTemplateDetails;
module.exports.ensureCanCreate = ensureCanCreate;
module.exports.askName = askName;
module.exports.doCreate = doCreate;
module.exports.renderConfirm = renderConfirm;
