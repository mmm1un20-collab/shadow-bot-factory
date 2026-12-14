'use strict';
/**
 * handlers/buttons.js - أزرار البوتات الجاهزة.
 * الأدمن: يضيف زراً باسم من اختياره ويرفع ملف البوت الذي ينفّذه.
 * المستخدم: يضغط الزر، يضيف توكنه، فتعمل نسخته بنفس السلوك.
 */
const fs = require('node:fs');
const path = require('node:path');
const { show, notify, alert } = require('../core/ui');
const { btn, grid, backRow } = require('../utils/keyboards');
const { escapeHtml, statusLabel } = require('../utils/format');
const { sanitizeText } = require('../utils/validation');
const { AppError, appError } = require('../utils/errors');
const { downloadDocument } = require('../core/telegramFile');
const { extractZip, isZip } = require('../templates/_lib/zip');
const buttonService = require('../services/buttonService');
const { RUNTIME_CONFIG } = require('../templates/_lib/miniHost');

function detectEntry(dir, runtime) {
  const config = RUNTIME_CONFIG[runtime];
  const files = fs.readdirSync(dir);
  for (const candidate of config.entryCandidates) {
    if (files.includes(candidate)) return candidate;
  }
  const single = files.filter((f) => config.extensions.includes(path.extname(f).toLowerCase()));
  if (single.length === 1) return single[0];
  const dirs = files.filter((f) => {
    try { return fs.statSync(path.join(dir, f)).isDirectory(); } catch (_) { return false; }
  });
  if (dirs.length === 1) {
    const nested = detectEntry(path.join(dir, dirs[0]), runtime);
    return nested ? path.join(dirs[0], nested) : null;
  }
  return null;
}

async function renderButtons(ctx, deps) {
  const buttons = buttonService.listEnabled(deps.db);
  const rows = grid(buttons.map((b) => btn(b.label, `btn:pick:${b.id}`)), 2);
  if (ctx.state.isAdmin) rows.push([btn('➕ إضافة زر جديد', 'adm:btnadd')]);
  rows.push(...backRow('menu'));
  const lines = [
    '🧩 <b>بوتات جاهزة</b>',
    '',
    buttons.length
      ? 'اختر زراً، وسيُطلب منك توكن بوتك الخاص ثم يعمل بنفس السلوك.'
      : 'لا توجد أزرار منشورة بعد.',
    '',
    ctx.state.isAdmin ? '🛡 كأدمن: يمكنك إضافة زر جديد ورفع ملف البوت.' : '',
  ].filter(Boolean);
  await show(ctx, lines.join('\n'), rows);
}

async function startButtonFlow(ctx, deps, buttonId) {
  const button = buttonService.getById(deps.db, buttonId);
  if (!button || !button.enabled) throw appError('NOT_FOUND', 'هذا الزر غير متاح حالياً.');
  const create = require('./create');
  try {
    create.ensureCanCreate(ctx, deps);
  } catch (err) {
    await alert(ctx, err.userMessage || err.message);
    return;
  }
  await create.askName(ctx, deps, 'factory-button', { buttonId: button.id, buttonLabel: button.label });
}

async function renderAdminButtons(ctx, deps) {
  const buttons = buttonService.listAll(deps.db);
  const rows = buttons.map((b) => [
    btn(`${b.enabled ? '✅' : '⛔️'} ${b.label}`, `adm:btntoggle:${b.id}`),
    btn('🗑', `adm:btndel:${b.id}`),
  ]);
  rows.push([btn('➕ إضافة زر جديد', 'adm:btnadd')]);
  rows.push(...backRow('adm'));
  const lines = ['🧩 <b>أزرار البوتات</b>', '', `عدد الأزرار: ${buttons.length}`, ''];
  for (const b of buttons) {
    lines.push(`• ${escapeHtml(b.label)} — ${b.runtime} — ${b.enabled ? 'منشور' : 'موقوف'} — ملف: <code>${escapeHtml(b.entry_file)}</code>`);
  }
  if (!buttons.length) lines.push('لا توجد أزرار. اضغط "إضافة زر جديد".');
  await show(ctx, lines.join('\n'), rows);
}

async function handleButtonFile(ctx, deps) {
  const session = ctx.session;
  if (session.step !== 'admin:button_file') return false;
  const doc = ctx.message && ctx.message.document;
  if (!doc) {
    await notify(ctx, '⚠️ أرسل ملفاً (py أو js أو php أو zip).');
    return true;
  }
  const fileName = String(doc.file_name || 'bot.py');
  const kind = buttonService.runtimeOfFile(fileName);
  if (!kind) {
    await notify(ctx, '⚠️ النوع غير مدعوم. المسموح: .py، .js، .php، .zip');
    return true;
  }
  const maxBytes = 20 * 1024 * 1024;
  if (doc.file_size && doc.file_size > maxBytes) {
    await notify(ctx, '⚠️ الملف أكبر من 20 ميجابايت.');
    return true;
  }

  await notify(ctx, '⏳ جاري استلام الملف وتجهيز الزر...');
  let buffer;
  try {
    const download = deps.downloadDocument || downloadDocument;
    buffer = await download(deps.bot, doc.file_id, maxBytes);
  } catch (err) {
    await notify(ctx, `⚠️ تعذر تحميل الملف: ${String(err.message).slice(0, 120)}`);
    return true;
  }

  const label = session.data.buttonLabel;
  const stamp = Date.now().toString(36);
  const dir = path.join(deps.config.root, 'data', 'buttons', stamp);
  fs.mkdirSync(dir, { recursive: true });

  let runtime = kind;
  try {
    if (kind === 'zip') {
      extractZip(buffer, dir, { maxTotalBytes: 50 * 1024 * 1024, maxEntries: 500 });
      const found = ['python', 'node', 'php'].find((candidate) => detectEntry(dir, candidate));
      if (!found) throw new Error('لم أجد ملف تشغيل (index.php/index.js/main.py) داخل الأرشيف');
      runtime = found;
    } else {
      fs.writeFileSync(path.join(dir, path.basename(fileName)), buffer);
    }
    const entryFile = detectEntry(dir, runtime);
    if (!entryFile) throw new Error('لم أجد ملف تشغيل مناسباً');
    const button = buttonService.create(deps.db, {
      label,
      runtime,
      dir,
      entryFile,
      createdBy: ctx.from.id,
    });
    deps.services.audit.record(deps.db, { actor: ctx.from.id, action: 'add_button', target: `button:${button.id}`, details: { runtime, entryFile } });
    session.step = null;
    session.data = {};
    deps.session.set(ctx.chat.id, session);
    await show(
      ctx,
      [
        '✅ <b>تم نشر الزر</b>',
        '',
        `🔘 الاسم: <b>${escapeHtml(button.label)}</b>`,
        `⚙️ النوع: ${button.runtime}`,
        `📄 ملف التشغيل: <code>${escapeHtml(button.entry_file)}</code>`,
        '',
        'أي مستخدم يضغط الزر سيُطلب منه توكن بوته، ثم تعمل نسخته بنفس السلوك.',
      ].join('\n'),
      [[btn('🧩 أزرار البوتات', 'adm:buttons')], ...backRow('adm')]
    );
  } catch (err) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* تجاهل */ }
    deps.logger.warn('فشل إنشاء زر', { error: err.message });
    session.step = null;
    deps.session.set(ctx.chat.id, session);
    await notify(ctx, `⚠️ فشل إنشاء الزر: ${String(err.message).slice(0, 150)}`);
  }
  return true;
}

function register({ bot, router, deps }) {
  router.nav('buttons', async (ctx) => renderButtons(ctx, deps));
  router.on('menu', 'buttons', async (ctx) => renderButtons(ctx, deps));
  router.on('btn', 'pick', async (ctx, args) => startButtonFlow(ctx, deps, args[0]));

  router.on('adm', 'buttons', async (ctx) => {
    if (!ctx.state.isAdmin) throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
    await renderAdminButtons(ctx, deps);
  });

  router.on('adm', 'btnadd', async (ctx) => {
    if (!ctx.state.isAdmin) throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
    ctx.session.step = 'admin:button_label';
    ctx.session.data = {};
    deps.session.set(ctx.chat.id, ctx.session);
    await show(
      ctx,
      ['➕ <b>زر جديد</b>', '', 'أرسل اسم الزر كما سيظهر للمستخدمين.', 'مثال: بوت مرحبا'].join('\n'),
      [[btn('❌ إلغاء', 'adm:buttons')]]
    );
  });

  router.on('adm', 'btntoggle', async (ctx, args) => {
    if (!ctx.state.isAdmin) throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
    const button = buttonService.getById(deps.db, args[0]);
    if (!button) throw appError('NOT_FOUND', 'الزر غير موجود.');
    buttonService.setEnabled(deps.db, button.id, !button.enabled);
    deps.services.audit.record(deps.db, { actor: ctx.from.id, action: 'toggle_button', target: `button:${button.id}` });
    await renderAdminButtons(ctx, deps);
  });

  router.on('adm', 'btndel', async (ctx, args) => {
    if (!ctx.state.isAdmin) throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
    buttonService.remove(deps.db, args[0]);
    deps.services.audit.record(deps.db, { actor: ctx.from.id, action: 'delete_button', target: `button:${args[0]}` });
    await notify(ctx, '🗑 تم حذف الزر.');
    await renderAdminButtons(ctx, deps);
  });

  // خطوة نصية: اسم الزر
  deps.textSteps.set('admin:button_label', async (ctx, text) => {
    if (!ctx.state.isAdmin) throw new AppError('ADMIN_ONLY', 'هذا الإجراء متاح للأدمن فقط.');
    const label = sanitizeText(text, { min: 2, max: 40 });
    if (!label) {
      await notify(ctx, '⚠️ الاسم غير صالح (2 إلى 40 حرفاً).');
      return;
    }
    ctx.session.step = 'admin:button_file';
    ctx.session.data = { buttonLabel: label };
    deps.session.set(ctx.chat.id, ctx.session);
    await show(
      ctx,
      [
        `🔘 اسم الزر: <b>${escapeHtml(label)}</b>`,
        '',
        'الآن أرسل ملف البوت الذي ينفّذ هذا الزر:',
        '• ملف .py أو .js أو .php',
        '• أو أرشيف .zip يحتوي المشروع',
        '',
        'التوكن: إن كان داخل الملف سيُستخدم، وإن لم يكن سيُطلب من كل مستخدم توكنه.',
      ].join('\n'),
      [[btn('❌ إلغاء', 'adm:buttons')]]
    );
  });

  // ملفات الأزرار تصل كرسائل مستند
  bot.on('document', async (ctx) => {
    try {
      if (ctx.state.isAdmin && ctx.session && ctx.session.step === 'admin:button_file') {
        await handleButtonFile(ctx, deps);
      }
    } catch (err) {
      deps.logger.error('فشل معالجة ملف زر', { error: err.message });
      await notify(ctx, `⚠️ ${String(err.message).slice(0, 150)}`);
    }
  });
}

module.exports = register;
module.exports.renderButtons = renderButtons;
module.exports.renderAdminButtons = renderAdminButtons;
