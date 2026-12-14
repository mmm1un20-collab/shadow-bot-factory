'use strict';
/**
 * اختبارات المتجر: إضافة منتج، سلة، إتمام طلب، تحديث الحالة، ومنع غير الإدارة.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('../../tests/harness/context');
const { createFakeBot, createFakeCtx } = require('../../tests/harness/bot');
const template = require('./index');

const OWNER = 100000001;
const BUYER = 100000002;

function setup() {
  const ctx = createTestContext();
  const bot = createFakeBot();
  template.register(bot, ctx);
  return { ctx, bot };
}

test('يطابق العقد', () => {
  assert.equal(template.id, 'store');
  assert.equal(typeof template.register, 'function');
});

test('الإدارة تضيف منتجاً ويظهر للمستخدم', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const text = bot.__ons.get('text')[0];
  const cb = bot.__ons.get('callback_query')[0];

  const adminCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: 'st:addproduct', message: { message_id: 1 } } });
  await cb(adminCtx);
  const nameCtx = createFakeCtx({ from: { id: OWNER } }); nameCtx.message.text = 'تيشيرت'; await text(nameCtx);
  const priceCtx = createFakeCtx({ from: { id: OWNER } }); priceCtx.message.text = '150'; await text(priceCtx);
  const catCtx = createFakeCtx({ from: { id: OWNER } }); catCtx.message.text = 'ملابس'; await text(catCtx);

  const product = ctx.db.get('SELECT * FROM st_products');
  assert.equal(product.name, 'تيشيرت');
  assert.equal(Number(product.price), 150);

  const shopCtx = createFakeCtx({ from: { id: BUYER }, callbackQuery: { data: 'st:home', message: { message_id: 1 } } });
  await cb(shopCtx);
  const last = shopCtx.__sent[shopCtx.__sent.length - 1];
  assert.ok(last.params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'st:cat:ملابس'));
});

test('سلة ثم طلب بحالة بانتظار الدفع', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run('INSERT INTO st_products (name, price, category, description, active) VALUES (?, ?, ?, ?, 1)', 'كوب', 25, 'أدوات', '');
  const product = ctx.db.get('SELECT * FROM st_products');
  const cb = bot.__ons.get('callback_query')[0];

  const addCtx = createFakeCtx({ from: { id: BUYER }, callbackQuery: { data: `st:add:${product.id}`, message: { message_id: 1 } } });
  await cb(addCtx);
  assert.equal(ctx.db.get('SELECT qty FROM st_cart WHERE user_id = ?', String(BUYER)).qty, 1);

  const checkoutCtx = createFakeCtx({ from: { id: BUYER }, callbackQuery: { data: 'st:checkout', message: { message_id: 1 } } });
  await cb(checkoutCtx);

  const order = ctx.db.get('SELECT * FROM st_orders');
  assert.equal(order.status, 'pending_payment');
  assert.equal(Number(order.total), 25);
  assert.equal(ctx.db.all('SELECT * FROM st_order_items').length, 1);
  assert.equal(ctx.db.all('SELECT * FROM st_cart').length, 0);
  assert.ok(checkoutCtx.__sent.some((m) => String(m.text).includes('لا توجد مدفوعات مدمجة')));
});

test('الإدارة تحدث حالة الطلب ويصل إشعار للمشتري', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  ctx.db.run("INSERT INTO st_orders (user_id, status, total, created_at, updated_at) VALUES (?, 'pending_payment', 10, ?, ?)", String(BUYER), new Date().toISOString(), new Date().toISOString());
  const order = ctx.db.get('SELECT * FROM st_orders');
  const cb = bot.__ons.get('callback_query')[0];
  const statusCtx = createFakeCtx({ from: { id: OWNER }, callbackQuery: { data: `st:status:${order.id}:confirmed`, message: { message_id: 1 } } });
  await cb(statusCtx);
  assert.equal(ctx.db.get('SELECT status FROM st_orders WHERE id = ?', order.id).status, 'confirmed');
  assert.ok(bot.__telegramCalls.some((c) => c.method === 'sendMessage' && c.chatId === String(BUYER)));
});

test('المستخدم العادي لا يفتح لوحة الإدارة', async (t) => {
  const { ctx, bot } = setup();
  t.after(() => ctx.__cleanup());
  const buyerCtx = createFakeCtx({ from: { id: BUYER } });
  await bot.invokeCommand('adminstore', buyerCtx);
  assert.ok(buyerCtx.__sent.some((m) => String(m.text).includes('للإدارة')));

  const cb = bot.__ons.get('callback_query')[0];
  const attackCtx = createFakeCtx({ from: { id: BUYER }, callbackQuery: { data: 'st:addproduct', message: { message_id: 1 } } });
  await cb(attackCtx);
  assert.ok(attackCtx.__answers.some((a) => a.params && a.params.showAlert));
});
