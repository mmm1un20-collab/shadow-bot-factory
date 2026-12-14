'use strict';
/**
 * templates/store/index.js - بوت متجر إلكتروني.
 * منتجات وتصنيفات وأسعار، سلة، طلبات، حالات طلب، سجل مشتريات، ولوحة إدارة.
 * لا يدّعي أي مدفوعات مدمجة: الطلب يُسجَّل بحالة "بانتظار الدفع" ويُكمَل بالتواصل مع الإدارة.
 */
const { MemorySessions } = require('../_lib/session');

const STATUS_LABEL = {
  pending_payment: '🟡 بانتظار الدفع',
  confirmed: '🟢 مؤكد',
  delivered: '📦 تم التسليم',
  canceled: '🔴 ملغي',
};

function nowIso() {
  return new Date().toISOString();
}

class StoreBot {
  constructor(bot, ctx) {
    this.bot = bot;
    this.ctx = ctx;
    this.sessions = new MemorySessions();
    this.initSchema();
  }

  initSchema() {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS st_products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        price REAL NOT NULL CHECK (price >= 0),
        category TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS st_cart (
        user_id TEXT NOT NULL,
        product_id INTEGER NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (user_id, product_id)
      );
      CREATE TABLE IF NOT EXISTS st_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_payment',
        total REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS st_order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER NOT NULL,
        product_id INTEGER,
        name TEXT NOT NULL,
        price REAL NOT NULL,
        qty INTEGER NOT NULL
      );
    `);
  }

  isOwner(tgId) {
    return this.ctx.repos.bots.isOwner(tgId);
  }

  money(value) {
    return `${Number(value).toFixed(2)}`;
  }

  categories() {
    return this.ctx.db.all('SELECT DISTINCT category FROM st_products WHERE active = 1 ORDER BY category').map((r) => r.category);
  }

  productsByCategory(category) {
    return this.ctx.db.all('SELECT * FROM st_products WHERE active = 1 AND category = ? ORDER BY id', String(category));
  }

  product(id) {
    return this.ctx.db.get('SELECT * FROM st_products WHERE id = ? AND active = 1', Number(id));
  }

  cartItems(userId) {
    return this.ctx.db.all(
      `SELECT c.product_id, c.qty, p.name, p.price FROM st_cart c JOIN st_products p ON p.id = c.product_id
        WHERE c.user_id = ? AND p.active = 1 ORDER BY p.id`,
      String(userId)
    );
  }

  cartTotal(userId) {
    return this.cartItems(userId).reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  }

  addToCart(userId, productId) {
    this.ctx.db.run(
      'INSERT INTO st_cart (user_id, product_id, qty) VALUES (?, ?, 1) ON CONFLICT (user_id, product_id) DO UPDATE SET qty = qty + 1',
      String(userId), Number(productId)
    );
  }

  clearCart(userId) {
    this.ctx.db.run('DELETE FROM st_cart WHERE user_id = ?', String(userId));
  }

  async sendShop(tgCtx) {
    const categories = this.categories();
    if (!categories.length) {
      await tgCtx.reply('🛒 المتجر فارغ حالياً. تابعنا قريباً.');
      return;
    }
    const rows = categories.map((category) => [{ text: `📂 ${category}`, callback_data: `st:cat:${category}` }]);
    rows.push([{ text: '🧾 سلة المشتريات', callback_data: 'st:cart' }]);
    await tgCtx.reply('🛒 <b>المتجر</b>\n\nاختر تصنيفاً:', { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
  }

  async sendCategory(tgCtx, category) {
    const products = this.productsByCategory(category);
    if (!products.length) {
      await tgCtx.answerCbQuery('لا توجد منتجات في هذا التصنيف', { showAlert: true }).catch(() => {});
      return;
    }
    const rows = products.map((p) => [{ text: `${p.name} — ${this.money(p.price)}`, callback_data: `st:p:${p.id}` }]);
    rows.push([{ text: '🔙 التصنيفات', callback_data: 'st:home' }]);
    await tgCtx.answerCbQuery().catch(() => {});
    await tgCtx.reply(`📂 <b>${category}</b>`, { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
  }

  async sendProduct(tgCtx, productId) {
    const product = this.product(productId);
    if (!product) {
      await tgCtx.answerCbQuery('المنتج غير متاح', { showAlert: true }).catch(() => {});
      return;
    }
    await tgCtx.answerCbQuery().catch(() => {});
    await tgCtx.reply(
      [`🛍 <b>${product.name}</b>`, '', product.description || 'لا يوجد وصف.', '', `💰 السعر: ${this.money(product.price)}`, `📂 ${product.category}`].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '➕ أضف للسلة', callback_data: `st:add:${product.id}` }], [{ text: '🔙 رجوع', callback_data: `st:cat:${product.category}` }]] },
      }
    );
  }

  async sendCart(tgCtx) {
    const items = this.cartItems(tgCtx.from.id);
    if (!items.length) {
      await tgCtx.answerCbQuery('السلة فارغة').catch(() => {});
      await tgCtx.reply('🧺 سلتك فارغة. استخدم /shop.');
      return;
    }
    const lines = ['🧺 <b>سلتك</b>', ''];
    for (const item of items) {
      lines.push(`• ${item.name} × ${item.qty} = ${this.money(Number(item.price) * Number(item.qty))}`);
    }
    lines.push('', `💰 الإجمالي: <b>${this.money(this.cartTotal(tgCtx.from.id))}</b>`);
    await tgCtx.answerCbQuery().catch(() => {});
    await tgCtx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: '✅ إتمام الطلب', callback_data: 'st:checkout' }], [{ text: '🧹 تفريغ السلة', callback_data: 'st:clear' }]] },
    });
  }

  async checkout(tgCtx) {
    const userId = String(tgCtx.from.id);
    const items = this.cartItems(userId);
    if (!items.length) {
      await tgCtx.answerCbQuery('السلة فارغة', { showAlert: true }).catch(() => {});
      return;
    }
    const total = this.cartTotal(userId);
    const orderResult = this.ctx.db.run('INSERT INTO st_orders (user_id, status, total, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      userId, 'pending_payment', total, nowIso(), nowIso());
    const orderId = orderResult.lastInsertRowid;
    for (const item of items) {
      this.ctx.db.run('INSERT INTO st_order_items (order_id, product_id, name, price, qty) VALUES (?, ?, ?, ?, ?)',
        orderId, item.product_id, item.name, Number(item.price), Number(item.qty));
    }
    this.clearCart(userId);
    await tgCtx.answerCbQuery('تم تسجيل الطلب').catch(() => {});
    await tgCtx.reply(
      [
        `✅ <b>تم تسجيل طلبك #${orderId}</b>`,
        '',
        `💰 الإجمالي: ${this.money(total)}`,
        `📊 الحالة: ${STATUS_LABEL.pending_payment}`,
        '',
        '⚠️ لا توجد مدفوعات مدمجة في هذا البوت.',
        'لإكمال الدفع تواصل مع إدارة المتجر وسيتم تأكيد الطلب.',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );

    // إشعار الإدارة
    const owner = this.ctx.repos.users.getById(this.ctx.instance.userId);
    if (owner) {
      try {
        await this.bot.telegram.sendMessage(owner.telegramId, `🧾 طلب جديد #${orderId} بقيمة ${this.money(total)} من ${tgCtx.from.username ? '@' + tgCtx.from.username : userId}`, { parse_mode: 'HTML' });
      } catch (_) { /* تجاهل */ }
    }
  }

  async sendOrders(tgCtx) {
    const rows = this.ctx.db.all('SELECT * FROM st_orders WHERE user_id = ? ORDER BY id DESC LIMIT 10', String(tgCtx.from.id));
    if (!rows.length) {
      await tgCtx.reply('لا توجد طلبات بعد. استخدم /shop.');
      return;
    }
    const lines = ['🧾 <b>مشترياتي</b>', ''];
    for (const order of rows) {
      lines.push(`#${order.id} — ${this.money(order.total)} — ${STATUS_LABEL[order.status] || order.status}`);
    }
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  }

  async sendAdmin(tgCtx) {
    const products = this.ctx.db.all('SELECT COUNT(*) AS c FROM st_products WHERE active = 1');
    const orders = this.ctx.db.all("SELECT COUNT(*) AS c FROM st_orders WHERE status = 'pending_payment'");
    await tgCtx.reply(
      [
        '🛠 <b>لوحة إدارة المتجر</b>',
        '',
        `🛍 منتجات نشطة: ${products[0] ? products[0].c : 0}`,
        `🟡 طلبات بانتظار الدفع: ${orders[0] ? orders[0].c : 0}`,
      ].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [{ text: '➕ إضافة منتج', callback_data: 'st:addproduct' }],
            [{ text: '📋 الطلبات', callback_data: 'st:orders' }],
            [{ text: '🗑 حذف منتج', callback_data: 'st:delproductlist' }],
          ],
        },
      }
    );
  }

  async sendOrdersAdmin(tgCtx) {
    const orders = this.ctx.db.all('SELECT * FROM st_orders ORDER BY id DESC LIMIT 10');
    if (!orders.length) {
      await tgCtx.answerCbQuery().catch(() => {});
      await tgCtx.reply('لا توجد طلبات.');
      return;
    }
    await tgCtx.answerCbQuery().catch(() => {});
    for (const order of orders.slice(0, 5)) {
      const items = this.ctx.db.all('SELECT name, qty, price FROM st_order_items WHERE order_id = ?', order.id);
      const lines = [
        `🧾 <b>طلب #${order.id}</b> — ${STATUS_LABEL[order.status] || order.status}`,
        `👤 ${order.user_id}`,
        ...items.map((i) => `• ${i.name} × ${i.qty} = ${this.money(Number(i.price) * Number(i.qty))}`),
        `💰 الإجمالي: ${this.money(order.total)}`,
      ];
      await tgCtx.reply(lines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: '🟢 تأكيد', callback_data: `st:status:${order.id}:confirmed` },
            { text: '📦 تسليم', callback_data: `st:status:${order.id}:delivered` },
            { text: '🔴 إلغاء', callback_data: `st:status:${order.id}:canceled` },
          ]],
        },
      });
    }
  }

  async handleCallback(tgCtx, data) {
    const parts = String(data).split(':');
    const action = parts[1];
    const arg = parts[2];

    if (action === 'home') { await tgCtx.answerCbQuery().catch(() => {}); return this.sendShop(tgCtx); }
    if (action === 'cat') return this.sendCategory(tgCtx, arg);
    if (action === 'p') return this.sendProduct(tgCtx, arg);
    if (action === 'cart') return this.sendCart(tgCtx);
    if (action === 'checkout') return this.checkout(tgCtx);
    if (action === 'clear') {
      this.clearCart(tgCtx.from.id);
      await tgCtx.answerCbQuery('تم تفريغ السلة').catch(() => {});
      return tgCtx.reply('🧹 تم تفريغ السلة.');
    }
    if (action === 'add') {
      const product = this.product(arg);
      if (!product) { await tgCtx.answerCbQuery('المنتج غير متاح', { showAlert: true }).catch(() => {}); return; }
      this.addToCart(tgCtx.from.id, product.id);
      await tgCtx.answerCbQuery('أُضيف للسلة ✅').catch(() => {});
      return undefined;
    }

    // إجراءات الإدارة
    if (!this.isOwner(tgCtx.from.id)) {
      await tgCtx.answerCbQuery('هذا الإجراء للإدارة فقط', { showAlert: true }).catch(() => {});
      return undefined;
    }
    if (action === 'admin') { await tgCtx.answerCbQuery().catch(() => {}); return this.sendAdmin(tgCtx); }
    if (action === 'addproduct') {
      await tgCtx.answerCbQuery().catch(() => {});
      this.sessions.set(String(tgCtx.from.id), { step: 'product_name' });
      return tgCtx.reply('➕ أرسل اسم المنتج.');
    }
    if (action === 'orders') return this.sendOrdersAdmin(tgCtx);
    if (action === 'delproductlist') {
      const products = this.ctx.db.all('SELECT * FROM st_products WHERE active = 1 ORDER BY id');
      if (!products.length) { await tgCtx.answerCbQuery().catch(() => {}); return tgCtx.reply('لا توجد منتجات.'); }
      await tgCtx.answerCbQuery().catch(() => {});
      return tgCtx.reply('اختر منتجاً لحذفه:', {
        reply_markup: { inline_keyboard: products.map((p) => [{ text: `🗑 ${p.name}`, callback_data: `st:delproduct:${p.id}` }]) },
      });
    }
    if (action === 'delproduct') {
      this.ctx.db.run('UPDATE st_products SET active = 0 WHERE id = ?', Number(arg));
      await tgCtx.answerCbQuery('تم الحذف').catch(() => {});
      return this.sendAdmin(tgCtx);
    }
    if (action === 'status') {
      const orderId = Number(arg);
      const status = parts[3];
      if (!STATUS_LABEL[status]) { await tgCtx.answerCbQuery('حالة غير معروفة', { showAlert: true }).catch(() => {}); return undefined; }
      this.ctx.db.run('UPDATE st_orders SET status = ?, updated_at = ? WHERE id = ?', status, nowIso(), orderId);
      const order = this.ctx.db.get('SELECT * FROM st_orders WHERE id = ?', orderId);
      if (order) {
        try { await this.bot.telegram.sendMessage(order.user_id, `📊 تحديث طلبك #${orderId}: ${STATUS_LABEL[status]}`, { parse_mode: 'HTML' }); } catch (_) { /* تجاهل */ }
      }
      await tgCtx.answerCbQuery('تم التحديث').catch(() => {});
      return undefined;
    }
    return undefined;
  }

  async handleAdminText(tgCtx, text) {
    const userId = String(tgCtx.from.id);
    const session = this.sessions.get(userId);
    if (!session.step) return false;
    if (session.step === 'product_name') {
      this.sessions.set(userId, { step: 'product_price', data: { name: text.slice(0, 80) } });
      await tgCtx.reply('💰 أرسل السعر (مثال: 150)');
      return true;
    }
    if (session.step === 'product_price') {
      const price = Number(String(text).replace(',', '.'));
      if (!Number.isFinite(price) || price < 0) {
        await tgCtx.reply('⚠️ أرسل رقماً صحيحاً للسعر.');
        return true;
      }
      this.sessions.set(userId, { step: 'product_category', data: { ...(session.data || {}), price } });
      await tgCtx.reply('📂 أرسل التصنيف (مثال: ملابس)');
      return true;
    }
    if (session.step === 'product_category') {
      const data = session.data || {};
      this.ctx.db.run('INSERT INTO st_products (name, price, category, description, active) VALUES (?, ?, ?, ?, 1)',
        data.name || 'منتج', Number(data.price) || 0, text.slice(0, 40), '');
      this.sessions.clear(userId);
      await tgCtx.reply('✅ تمت إضافة المنتج.');
      await this.sendAdmin(tgCtx);
      return true;
    }
    return false;
  }

  register() {
    const bot = this.bot;

    bot.start(async (tgCtx) => {
      await tgCtx.reply(
        [
          '🛍 <b>أهلاً بك في المتجر</b>',
          '',
          '/shop — تصفح المنتجات',
          '/cart — سلتك',
          '/orders — مشترياتي',
          this.isOwner(tgCtx.from.id) ? '/adminstore — لوحة الإدارة' : '',
        ].filter(Boolean).join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.command('shop', async (tgCtx) => this.sendShop(tgCtx));
    bot.command('cart', async (tgCtx) => this.sendCart(tgCtx));
    bot.command('orders', async (tgCtx) => this.sendOrders(tgCtx));
    bot.command('adminstore', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر للإدارة فقط.');
      return this.sendAdmin(tgCtx);
    });
    bot.command('help', async (tgCtx) => {
      await tgCtx.reply(
        ['❓ <b>المساعدة</b>', '', '/shop تصفح المتجر', '/cart سلتك', '/orders مشترياتك', '', 'الدفع يتم بالتواصل مع الإدارة؛ لا توجد مدفوعات مدمجة.'].join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.on('text', async (tgCtx) => {
      const text = (tgCtx.message && tgCtx.message.text) || '';
      if (!text || text.startsWith('/')) return;
      try {
        if (this.isOwner(tgCtx.from.id) && await this.handleAdminText(tgCtx, text)) return;
        await tgCtx.reply('استخدم /shop لتصفح المنتجات أو /help للمساعدة.');
      } catch (err) {
        this.ctx.logger.error('خطأ في المتجر', { error: err.message });
        await tgCtx.reply('⚠️ حدث خطأ، حاول مرة أخرى.');
      }
    });

    bot.on('callback_query', async (tgCtx) => {
      const data = tgCtx.callbackQuery && tgCtx.callbackQuery.data;
      if (!data || !String(data).startsWith('st:')) return;
      try {
        await this.handleCallback(tgCtx, data);
      } catch (err) {
        this.ctx.logger.error('خطأ في زر المتجر', { error: err.message });
        await tgCtx.answerCbQuery('حدث خطأ', { showAlert: true }).catch(() => {});
      }
    });
  }
}

module.exports = {
  id: 'store',
  name: 'متجر إلكتروني',
  description: 'بوت متجر: منتجات وتصنيفات وأسعار، سلة، طلبات وحالاتها، سجل مشتريات، ولوحة إدارة بدون مدفوعات مدمجة.',
  version: '1.0.0',
  needsToken: true,
  register(bot, ctx) {
    const instance = new StoreBot(bot, ctx);
    instance.register();
    return instance;
  },
  StoreBot,
  STATUS_LABEL,
};
