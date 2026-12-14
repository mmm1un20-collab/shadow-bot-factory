'use strict';
/**
 * handlers/uploadCode.js - «رفع كود»: المستخدم يلصق كود البوت في الشات بدل رفع ملف.
 * البوت يكتشف نوع الكود، ولو الكود فيه توكنه يشغّله على طول، ولو مفيش توكن يطلبه.
 * التوكن لا يُطبع ولا يظهر في أي رسالة أو سجل.
 */
const fs = require('node:fs');
const path = require('node:path');
const { show, notify } = require('../core/ui');
const { btn, backRow } = require('../utils/keyboards');
const { escapeHtml } = require('../utils/format');
const { isValidBotToken } = require('../utils/validation');
const { appError } = require('../utils/errors');
const buttonService = require('../services/buttonService');

const MAX_CODE_BYTES = 200 * 1024;
const TOKEN_RE = /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/;

const ENTRY_FILES = { python: 'main.py', node: 'index.js', php: 'index.php' };
const CODE_FILES = { python: 'code.py', node: 'code.js', php: 'code.php' };
const WRAPPERS = {
  node: (inner) => `'use strict';\n// غلاف تشغيل: التوكن يُمرَّر من البيئة فقط\nrequire('./${inner}');\n`,
  python: (inner) => `# غلاف تشغيل: التوكن يُمرَّر من البيئة فقط\nimport runpy\nrunpy.run_path('${inner}', run_name='__main__')\n`,
  php: (inner) => `<?php\n// غلاف تشغيل: التوكن يُمرَّر من البيئة فقط\nrequire __DIR__ . '/${inner}';\n`,
};

/** يكتشف لغة الكود من محتواه، أو null لو مش كود بوت معروف */
function detectRuntime(code) {
  const text = String(code || '');
  if (/<\?php/i.test(text)) return 'php';
  if (/(^|\n)\s*(import|from)\s+(telebot|telegram|aiogram|pyrogram|discord)\b/.test(text)) return 'python';
  if (/\btelebot\.TeleBot\s*\(/.test(text) || /\baiogram\.Bot\s*\(/.test(text)) return 'python';
  if (/require\(\s*['"](telegraf|node-telegram-bot-api|grammy)['"]\s*\)/.test(text)) return 'node';
  if (/from\s+['"](telegraf|grammy)['"]/.test(text)) return 'node';
  if (/\bnew\s+Telegraf\s*\(/.test(text) || /\bnew\s+TelegramBot\s*\(/.test(text)) return 'node';
  return null;
}

function findToken(code) {
  const match = String(code || '').match(TOKEN_RE);
  return match ? match[0] : '';
}

function codeSize(code) {
  return Buffer.byteLength(String(code || ''), 'utf8');
}

async function renderUploadPrompt(ctx, deps) {
  const session = ctx.session;
  session.step = 'upload:code';
  session.data = {};
  deps.session.set(ctx.chat.id, session);
  await show(
    ctx,
    [
      '📥 <b>رفع كود</b>',
      '',
      'الصق كود البوت هنا في رسالة واحدة (Python أو Node.js أو PHP).',
      '',
      '• لو الكود فيه توكن البوت، هنشغّله على طول.',
      '• لو مفيش توكن، هنطلبه منك بعدها.',
      `• أقصى حجم: ${MAX_CODE_BYTES / 1024} كيلوبايت.`,
      '',
      'أرسل /cancel للإلغاء.',
    ].join('\n'),
    [backRow('menu')]
  );
}

async function handleCode(ctx, text, deps) {
  const session = ctx.session;
  const code = String(text || '');
  if (codeSize(code) > MAX_CODE_BYTES) {
    await notify(ctx, `⚠️ الكود أكبر من ${MAX_CODE_BYTES / 1024} كيلوبايت. قسّمه أو ارفعه كملف من القوالب.`);
    return;
  }
  const runtime = detectRuntime(code);
  if (!runtime) {
    await notify(
      ctx,
      [
        '⚠️ مش قادر أتعرف على نوع الكود.',
        '',
        'المدعوم: بوت Python (telebot/aiogram/python-telegram-bot)، بوت Node.js (telegraf/node-telegram-bot-api/grammy)، بوت PHP (يبدأ بـ &lt;?php).',
        '',
        'الصق الكود كامل في رسالة واحدة، أو أرسل /cancel للخروج.',
      ].join('\n')
    );
    return;
  }
  if (codeSize(code) < 20) {
    await notify(ctx, '⚠️ الكود قصير جداً. الصق كود البوت كاملاً.');
    return;
  }

  const create = require('./create');
  try {
    create.ensureCanCreate(ctx, deps);
  } catch (err) {
    await notify(ctx, err.userMessage || err.message);
    return;
  }

  const stamp = `${Date.now().toString(36)}-${ctx.from.id}`;
  // تحت مجلد بيانات المنصة نفسها (بجانب قاعدة البيانات) حتى لا يختلط بالكود
  const uploadsRoot = path.join(path.dirname(deps.config.databasePath), 'uploads');
  const dir = path.join(uploadsRoot, stamp);
  fs.mkdirSync(dir, { recursive: true });

  const inlineToken = findToken(code);
  const hasToken = Boolean(inlineToken);
  const codeFile = CODE_FILES[runtime];
  fs.writeFileSync(path.join(dir, codeFile), code, 'utf8');
  // لو الكود مفيهوش توكن، نغلّفه بغلاف بسيط يمكّن تمرير التوكن من البيئة
  const entryFile = hasToken ? codeFile : ENTRY_FILES[runtime];
  if (!hasToken) fs.writeFileSync(path.join(dir, entryFile), WRAPPERS[runtime](codeFile), 'utf8');

  const button = buttonService.create(deps.db, {
    label: `كود ${ctx.from.id}`.slice(0, 60),
    description: 'كود لصقه المستخدم في الشات',
    runtime,
    dir,
    entryFile,
    needsToken: !hasToken,
    createdBy: ctx.from.id,
    published: false,
  });

  if (hasToken) {
    const result = await deps.services.tokens.validateToken(inlineToken, {
      apiBase: deps.config.telegramApiBase,
      timeoutMs: deps.config.telegramApiTimeoutMs,
    });
    if (!result.ok) {
      await show(
        ctx,
        [
          '❌ <b>التوكن الموجود في الكود غير صالح</b>',
          '',
          'تأكد من نسخه كاملاً من @BotFather، أو امسحه من الكود وابعت الكود تاني وهنطلبه منك.',
        ].join('\n'),
        [[btn('📥 كود تاني', 'menu:uploadcode')], [btn('🏠 القائمة الرئيسية', 'nav:menu')]]
      );
      return;
    }
    try {
      deps.services.tokens.assertCanLink(deps.db, { telegramBotId: result.bot.id, userId: ctx.state.user.id });
    } catch (err) {
      await show(ctx, `⚠️ ${err.userMessage || err.message}`, [[btn('🏠 القائمة الرئيسية', 'nav:menu')]]);
      return;
    }
    const inlineExtra = {
      buttonId: button.id,
      buttonLabel: 'رفع كود',
      codeRuntime: runtime,
      pendingTokenEnc: deps.box.encrypt(inlineToken),
      telegramBotId: result.bot.id,
      username: result.bot.username,
      botFirstName: result.bot.firstName,
    };
    session.data = { ...(session.data || {}), ...inlineExtra };
    deps.session.set(ctx.chat.id, session);
    await show(
      ctx,
      [
        '✅ <b>لقيت توكن جاهز في الكود</b>',
        `🤖 البوت: @${escapeHtml(result.bot.username || '')}`,
        `⚙️ النوع: ${runtime === 'python' ? 'Python' : runtime === 'php' ? 'PHP' : 'Node.js'}`,
        '',
        'مش هنطلب منك توكن تاني. هنكمل باسم البوت.',
      ].join('\n'),
      []
    );
    await create.askName(ctx, deps, 'factory-button', inlineExtra);
    return;
  }

  session.data = { ...(session.data || {}), codeRuntime: runtime };
  deps.session.set(ctx.chat.id, session);
  await show(
    ctx,
    [
      '✅ <b>تم استلام الكود</b>',
      '',
      'ملقيتش توكن جوه الكود، فهنطلبه منك بعد الاسم.',
      `⚙️ النوع: ${runtime === 'python' ? 'Python' : runtime === 'php' ? 'PHP' : 'Node.js'}`,
    ].join('\n'),
    []
  );
  await create.askName(ctx, deps, 'factory-button', { buttonId: button.id, buttonLabel: 'رفع كود' });
}

function register({ router, deps }) {
  deps.textSteps.set('upload:code', handleCode);

  router.on('menu', 'uploadcode', async (ctx) => renderUploadPrompt(ctx, deps));
}

module.exports = register;
module.exports.renderUploadPrompt = renderUploadPrompt;
module.exports.handleCode = handleCode;
module.exports.detectRuntime = detectRuntime;
module.exports.findToken = findToken;
