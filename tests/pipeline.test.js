'use strict';
/**
 * اختبار المسار الكامل للبوت (وليس طبقة الخدمات فقط).
 * التصميم الجديد: لا توجد شاشة «بوتات جاهزة» منفصلة؛ أزرار الأدمن تظهر داخل شاشة
 * «إنشاء بوت» جنب القوالب، و«رفع كود» صار زراً في القائمة الرئيسية.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const buttonService = require('../services/buttonService');
const { setup, lastText, lastMarkup, ADMIN_TG, USER_TG } = require('./harness/app');

function makeAdminButton(env, label = 'بوت مرحبا') {
  const dir = path.join(env.dir, 'buttons', '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log("مرحبا")');
  return buttonService.create(env.db, { label, runtime: 'node', dir, entryFile: 'index.js', createdBy: String(ADMIN_TG) });
}

test('القائمة الرئيسية: «رفع كود» موجودة و«بوتات جاهزة» اختفت', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());

  const ctx = await env.sendStart(USER_TG);
  const markup = lastMarkup(ctx);
  assert.ok(lastText(ctx).includes('أهلاً'), `نص القائمة: ${lastText(ctx).slice(0, 80)}`);
  assert.ok(markup.includes('menu:uploadcode'), 'زر «رفع كود» موجود في القائمة');
  assert.ok(markup.includes('رفع كود'), 'نص الزر عربي واضح');
  assert.ok(markup.includes('menu:create'), '«إنشاء بوت» كما هو');
  assert.ok(!markup.includes('menu:buttons'), 'لا يوجد زر شاشة «بوتات جاهزة»');
  assert.ok(!JSON.stringify(ctx.__sent.concat(ctx.__edits)).includes('بوتات جاهزة'), 'لا ذكر لقسم «بوتات جاهزة»');
});

test('أزرار الأدمن تظهر داخل شاشة «إنشاء بوت» جنب القوالب', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());
  const button = makeAdminButton(env);

  const picker = await env.pressButton(USER_TG, 'menu:create');
  const text = lastText(picker.ctx);
  const markup = lastMarkup(picker.ctx);
  assert.ok(text.includes('اختر نوع البوت'), `شاشة الإنشاء: ${text.slice(0, 60)}`);
  assert.ok(markup.includes('tpl:show:'), 'القوالب العادية ظاهرة');
  assert.ok(markup.includes(`btn:pick:${button.id}`), 'زر الأدمن ظاهر في نفس الشاشة');
  assert.ok(markup.includes('بوت مرحبا'), 'باسم الأدمن نفسه');
  assert.ok(!markup.includes('factory-button'), 'القالب الداخلي مخفي عن المستخدم');

  // الضغط على زر الأدمن يمشي على نفس مسار الإنشاء
  const pick = await env.pressButton(USER_TG, `btn:pick:${button.id}`);
  assert.ok(lastText(pick.ctx).includes('اسم البوت'), `بعد الضغط: ${lastText(pick.ctx).slice(0, 80)}`);
  const named = await env.sendText(USER_TG, 'نسختي من بوت مرحبا');
  assert.ok(lastText(named).includes('التوكن'), 'يطلب توكن المستخدم');
});

test('لوحة الأدمن تُفتح للأدمن وتُرفض لغيره', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());

  const admin = await env.pressButton(ADMIN_TG, 'adm:home');
  assert.ok(lastText(admin.ctx).includes('لوحة الأدمن'), 'لوحة الأدمن تُفتح');
  const buttons = await env.pressButton(ADMIN_TG, 'adm:buttons');
  assert.ok(lastText(buttons.ctx).includes('أزرار البوتات'), 'قسم الأزرار يُفتح');

  const stranger = await env.pressButton(USER_TG, 'adm:home');
  const thrown = stranger.ctx.__thrown;
  assert.ok(thrown && String(thrown.userMessage || thrown.message).includes('للأدمن'), 'رُفض الإجراء لغير الأدمن');
});

test('إضافة زر من الأدمن عبر الخطوات النصية', async (t) => {
  const env = setup();
  t.after(() => env.cleanup());
  const start = await env.pressButton(ADMIN_TG, 'adm:btnadd');
  assert.ok(lastText(start.ctx).includes('اسم الزر'), 'يطلب اسم الزر');
  const named = await env.sendText(ADMIN_TG, 'بوت ترحيب');
  assert.ok(lastText(named).includes('أرسل ملف'), 'يطلب ملف البوت');
  assert.equal(named.session.step, 'admin:button_file');
});
