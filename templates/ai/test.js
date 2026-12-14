'use strict';
/**
 * اختبارات قالب الذكاء الاصطناعي: غياب المفتاح، الرد الحقيقي عبر مزود وهمي،
 * الحد اليومي، مسح السياق، وصلاحيات المالك. لا شبكة ولا مفاتيح حقيقية.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

function setup(overrides = {}) {
  const ctx = createTestContext({ secrets: overrides.secrets || {}, hostOverrides: overrides.hostOverrides || {} });
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

test('يطابق العقد', () => {
  assert.equal(template.id, 'ai');
  assert.equal(typeof template.register, 'function');
  assert.ok(template.name && template.description && template.version);
});

test('بدون مفتاح يعطي رسالة واضحة ولا يخترع رداً', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const tgCtx = createFakeCtx();
  tgCtx.message.text = 'مرحباً';
  await bot.__ons.get('text')[0](tgCtx);
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('مفتاح')));
});

test('يرد عبر المزود ويحفظ السياق', async (t) => {
  let captured = null;
  const { ctx, bot } = setup({
    secrets: { AI_API_KEY: 'test-key' },
    hostOverrides: {
      httpChat: async (payload) => { captured = payload; return { ok: true, text: 'أهلاً بك!' }; },
    },
  });
  t.after(() => ctx.__cleanup());
  const tgCtx = createFakeCtx();
  tgCtx.message.text = 'كيف حالك؟';
  await bot.__ons.get('text')[0](tgCtx);

  assert.ok(captured, 'تم استدعاء المزود');
  assert.equal(captured.apiKey, 'test-key');
  assert.equal(captured.messages[captured.messages.length - 1].content, 'كيف حالك؟');
  assert.ok(tgCtx.__sent.some((m) => m.text === 'أهلاً بك!'));
  const saved = ctx.db.all('SELECT role FROM ai_messages');
  assert.equal(saved.length, 2);
});

test('يوقف عند الحد اليومي', async (t) => {
  const { ctx, bot } = setup({
    secrets: { AI_API_KEY: 'k' },
    hostOverrides: { httpChat: async () => ({ ok: true, text: 'رد' }) },
  });
  t.after(() => ctx.__cleanup());
  ctx.repos.settings.set('daily_limit', 1);
  const first = createFakeCtx();
  first.message.text = 'أول';
  await bot.__ons.get('text')[0](first);
  const second = createFakeCtx();
  second.message.text = 'ثاني';
  await bot.__ons.get('text')[0](second);
  assert.ok(second.__sent.some((m) => String(m.text).includes('حد الاستخدام')));
});

test('فشل المزود يظهر كرسالة خطأ لا كرد وهمي', async (t) => {
  const { ctx, bot } = setup({
    secrets: { AI_API_KEY: 'k' },
    hostOverrides: { httpChat: async () => ({ ok: false, code: 'NETWORK', message: 'تعذر الاتصال بمزود الذكاء الاصطناعي.' }) },
  });
  t.after(() => ctx.__cleanup());
  const tgCtx = createFakeCtx();
  tgCtx.message.text = 'اختبار';
  await bot.__ons.get('text')[0](tgCtx);
  assert.ok(tgCtx.__sent.some((m) => String(m.text).includes('تعذر الاتصال')));
  const saved = ctx.db.all('SELECT * FROM ai_messages');
  assert.equal(saved.length, 0);
});

test('أوامر المالك محمية', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const stranger = createFakeCtx({ from: { id: 100000002 } });
  stranger.message.text = '/setmodel gpt-4';
  await bot.invokeCommand('setmodel', stranger);
  assert.ok(stranger.__sent.some((m) => String(m.text).includes('مالك البوت')));
  assert.equal(ctx.repos.settings.get('model'), null);
});
