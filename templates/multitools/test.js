'use strict';
/**
 * اختبارات قالب الأدوات: العقد، الحاسبة الآمنة، وعدم تضخم عدّاد المعدل
 * (تنظيف المفاتيح الخاملة + سقف صلب).
 * الاختبارات التفصيلية الأصلية للمؤلف في tests/external/multitools.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');
const { RateBuckets } = template;

test('يطابق العقد', () => {
  assert.equal(template.id, 'multitools');
  assert.equal(typeof template.register, 'function');
});

test('عدّاد المعدل يحذف المفاتيح الخاملة بعد انتهاء النافذة', () => {
  let now = 1000;
  const buckets = new RateBuckets({ ratePerMinute: 5, windowMs: 1000, maxKeys: 100, clock: () => now });
  for (let i = 0; i < 50; i += 1) buckets.check('user:' + i);
  assert.equal(buckets.size, 50);
  now += 2000;
  buckets.sweep(now);
  assert.equal(buckets.size, 0, 'كل المفاتيح الخاملة حُذفت');
});

test('سقف صلب يمنع التضخم غير المحدود', () => {
  const buckets = new RateBuckets({ ratePerMinute: 5, windowMs: 1000, maxKeys: 10, clock: () => 5000 });
  for (let i = 0; i < 100; i += 1) buckets.check('k' + i);
  assert.ok(buckets.size <= 10, `الحجم: ${buckets.size}`);
});

test('المعدل ما زال يعمل لكل مفتاح على حدة', () => {
  const buckets = new RateBuckets({ ratePerMinute: 2, windowMs: 1000, maxKeys: 10, clock: () => 3000 });
  assert.equal(buckets.check('a').limited, false);
  assert.equal(buckets.check('a').limited, false);
  assert.equal(buckets.check('a').limited, true);
  assert.equal(buckets.check('b').limited, false);
});

test('الحاسبة الآمنة ترفض الأكواد الخبيثة', async (t) => {
  const ctx = createTestContext();
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  template.register(bot, ctx);
  const c = createFakeCtx({ from: { id: 100000001 }, chat: { id: 1, type: 'private' } });
  c.match = 'process.exit()';
  await bot.invokeCommand('calc', c);
  const reply = c.__sent.map((m) => String(m.text)).join('\n');
  assert.ok(reply.length > 0, 'ردّ برسالة خطأ بدل التنفيذ');
  assert.ok(!reply.includes('undefined'));
});
