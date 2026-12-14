'use strict';
/**
 * اختبار «رفع كود» عبر مسار المستخدم الكامل:
 * كود فيه توكن → لا يُطلب توكن، كود بلا توكن → يُطلب، كود غير معروف → رسالة واضحة.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { setup, lastText, lastMarkup, texts, USER_TG } = require('./harness/app');
const { detectRuntime, findToken } = require('../handlers/uploadCode');

const PY_WITH_TOKEN = [
  'import telebot',
  "bot = telebot.TeleBot('123456789:AAHpastedTokenInsideCode_1234567890')",
  '@bot.message_handler(commands=["start"])',
  'def start(m): bot.reply_to(m, "أهلاً")',
  'bot.polling()',
].join('\n');

const PY_WITHOUT_TOKEN = [
  'import os',
  'import telebot',
  "bot = telebot.TeleBot(os.environ['BOT_TOKEN'])",
  '@bot.message_handler(commands=["start"])',
  'def start(m): bot.reply_to(m, "أهلاً")',
  'bot.polling()',
].join('\n');

test('كشف لغة الكود والتوكن داخل الكود', () => {
  assert.equal(detectRuntime(PY_WITH_TOKEN), 'python');
  assert.ok(findToken(PY_WITH_TOKEN).startsWith('123456789:'));
  assert.equal(detectRuntime('const {Telegraf} = require("telegraf"); new Telegraf("x")'), 'node');
  assert.equal(detectRuntime('<?php echo 1;'), 'php');
  assert.equal(detectRuntime('مجرد كلام عادي'), null);
  assert.equal(findToken(PY_WITHOUT_TOKEN), '');
});

test('كود فيه توكن: لا يُطلب التوكن ويُشغَّل على طول', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());

  const prompt = await env.pressButton(USER_TG, 'menu:uploadcode');
  assert.ok(lastText(prompt.ctx).includes('رفع كود'), 'شاشة رفع الكود');
  assert.equal(prompt.ctx.session.step, 'upload:code');

  const pasted = await env.sendText(USER_TG, PY_WITH_TOKEN);
  assert.ok(texts(pasted).includes('لقيت توكن'), `بعد لصق الكود: ${texts(pasted).slice(0, 120)}`);
  assert.ok(lastText(pasted).includes('اسم البوت'), 'يطلب الاسم بعد الكود');
  assert.equal(env.validated.length, 1, 'التوكن الموجود في الكود تحقّق مرة واحدة');

  const named = await env.sendText(USER_TG, 'بوت الكود الأول');
  assert.ok(lastText(named).includes('مراجعة الإنشاء'), `بعد الاسم: ${lastText(named).slice(0, 80)}`);
  assert.ok(!lastText(named).includes('أرسل توكن'), 'لم يُطلب توكن تانٍ');
  assert.equal(named.session.step, 'create:confirm');

  const confirm = await env.pressButton(USER_TG, 'create:confirm');
  assert.ok(lastText(confirm.ctx).includes('تم إنشاء البوت وتشغيله'), `بعد التأكيد: ${lastText(confirm.ctx).slice(0, 120)}`);
  assert.equal(env.started.length, 1, 'البوت اشتغل فعلاً عبر مدير العمليات');

  // الكود محفوظ في مجلد النسخة، والتوكن لم يُطبع في أي رسالة
  const sentTexts = JSON.stringify(confirm.ctx.__sent.concat(confirm.ctx.__edits));
  assert.ok(!sentTexts.includes('AAHpastedTokenInsideCode'), 'التوكن لا يظهر في أي رسالة');
  const uploads = path.join(path.dirname(env.config.databasePath), 'uploads');
  const dirs = fs.readdirSync(uploads).filter((d) => fs.existsSync(path.join(uploads, d, 'code.py')));
  assert.equal(dirs.length, 1, 'مجلد واحد للكود المرفوع');
  const files = fs.readdirSync(path.join(uploads, dirs[0]));
  assert.ok(files.includes('code.py'), 'ملف الكود محفوظ');
  const saved = fs.readFileSync(path.join(uploads, dirs[0], 'code.py'), 'utf8');
  assert.ok(saved.includes('telebot.TeleBot'), 'الكود كما لصقه المستخدم');
  const row = env.db.prepare('SELECT entry_file, runtime, published FROM factory_buttons ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.entry_file, 'code.py', 'الكود اللي فيه توكن يُشغَّل كما هو');
  assert.equal(row.runtime, 'python');
  assert.equal(row.published, 0, 'كود المستخدم لا يظهر كزر للأدمن في الشاشة');
});

test('كود بلا توكن: يُطلب التوكن بعد الاسم ثم يعمل', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());

  await env.pressButton(USER_TG, 'menu:uploadcode');
  const pasted = await env.sendText(USER_TG, PY_WITHOUT_TOKEN);
  assert.ok(texts(pasted).includes('ملقيتش توكن'), `بعد الكود: ${texts(pasted).slice(0, 120)}`);

  const named = await env.sendText(USER_TG, 'بوت بلا توكن');
  assert.ok(lastText(named).includes('التوكن'), 'يطلب التوكن');

  const badToken = await env.sendText(USER_TG, 'مش-توكن');
  assert.ok(/صيغة|غير صحيحة/.test(lastText(badToken)), 'توكن بصيغة خاطئة يُرفض');

  const tokenCtx = await env.sendText(USER_TG, '987654321:AAHuserSuppliedToken_1234567890');
  assert.ok(lastText(tokenCtx).includes('مراجعة الإنشاء'), `بعد التوكن: ${lastText(tokenCtx).slice(0, 80)}`);

  const confirm = await env.pressButton(USER_TG, 'create:confirm');
  assert.ok(texts(confirm.ctx).includes('تم إنشاء البوت وتشغيله'), `بعد التأكيد: ${texts(confirm.ctx).slice(0, 120)}`);
  assert.equal(env.started.length, 1);
  // الكود بلا توكن: يُغلَّف بملف تشغيل يقرأ التوكن من البيئة
  const uploads = path.join(path.dirname(env.config.databasePath), 'uploads');
  const dirs = fs.readdirSync(uploads).filter((d) => fs.existsSync(path.join(uploads, d, 'main.py')));
  assert.equal(dirs.length, 1, 'غلاف التشغيل موجود للكود بلا توكن');
  const wrapper = fs.readFileSync(path.join(uploads, dirs[0], 'main.py'), 'utf8');
  assert.ok(wrapper.includes("runpy.run_path('code.py'"), 'الغلاف يشغّل كود المستخدم');
});

test('كود غير معروف: رسالة واضحة والخطوة تبقى مفتوحة', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());

  await env.pressButton(USER_TG, 'menu:uploadcode');
  const junk = await env.sendText(USER_TG, 'أهلاً، ده مجرد كلام مش كود');
  assert.ok(texts(junk).includes('مش قادر أتعرف'), `رسالة الكود غير المعروف: ${texts(junk).slice(0, 120)}`);
  assert.equal(junk.session.step, 'upload:code', 'الخطوة تبقى مفتوحة لإعادة المحاولة');
  assert.equal(env.validated.length, 0);
});

test('كود فيه توكن غير صالح: يُرفض بوضوح ولا يُنشأ بوت', async (t) => {
  const env = setup({ tokenValid: false });
  t.after(() => env.cleanup());

  await env.pressButton(USER_TG, 'menu:uploadcode');
  const pasted = await env.sendText(USER_TG, PY_WITH_TOKEN);
  assert.ok(texts(pasted).includes('التوكن الموجود في الكود غير صالح'), `الرسالة: ${texts(pasted).slice(0, 120)}`);
  assert.equal(env.started.length, 0, 'لم يُنشأ أي بوت');
});

test('زر «رفع كود» لا يظهر كشاشة منفصلة ولا يغيّر «إنشاء بوت»', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());
  const ctx = await env.sendStart(USER_TG);
  const markup = lastMarkup(ctx);
  assert.ok(markup.includes('menu:uploadcode'));
  assert.ok(markup.includes('menu:create'));
  assert.ok(!markup.includes('menu:buttons'));
});
