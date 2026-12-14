'use strict';
/**
 * templates/support/index.js - بوت تواصل ودعم فني.
 * - المستخدم يرسل رسالة → تُفتح محادثة (طلب جديد) → يراها فريق الدعم
 * - قبول أو رفض الطلب، ثم ردود مرتبطة بالمحادثة فقط (منع اختلاط المحادثات)
 * - سجل المحادثات المنتهية
 */
const { MemorySessions } = require('../_lib/session');

function nowIso() {
  return new Date().toISOString();
}

class SupportBot {
  constructor(bot, ctx) {
    this.bot = bot;
    this.ctx = ctx;
    this.sessions = new MemorySessions();
    this.initSchema();
  }

  initSchema() {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS sup_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        username TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sup_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sup_messages ON sup_messages (conversation_id, id);
    `);
  }

  isSupport(tgId) {
    const id = String(tgId);
    if (this.ctx.repos.bots.isOwner(id)) return true;
    const extra = this.ctx.repos.settings.get('support_admin_id', null);
    return Boolean(extra && String(extra) === id);
  }

  openConversationFor(userId) {
    return this.ctx.db.get("SELECT * FROM sup_conversations WHERE user_id = ? AND status IN ('pending','open') ORDER BY id DESC LIMIT 1", String(userId));
  }

  getConversation(id) {
    return this.ctx.db.get('SELECT * FROM sup_conversations WHERE id = ?', Number(id));
  }

  addMessage(conversationId, sender, text) {
    this.ctx.db.run('INSERT INTO sup_messages (conversation_id, sender, text, created_at) VALUES (?, ?, ?, ?)',
      Number(conversationId), sender, String(text).slice(0, 3000), nowIso());
    this.ctx.db.run('UPDATE sup_conversations SET updated_at = ? WHERE id = ?', nowIso(), Number(conversationId));
  }

  history(conversationId, limit = 10) {
    return this.ctx.db.all('SELECT sender, text FROM sup_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?', Number(conversationId), Number(limit)).reverse();
  }

  async notifySupport(conversation, firstMessage) {
    const owner = this.ctx.repos.bots.getById();
    const supportId = this.ctx.repos.settings.get('support_admin_id', null);
    const targets = new Set([supportId, this.ownerTelegramId()].filter(Boolean));
    const text = [
      '📨 <b>طلب محادثة جديد</b>',
      '',
      `#${conversation.id} — من: ${conversation.username ? '@' + conversation.username : conversation.user_id}`,
      '',
      firstMessage,
    ].join('\n');
    const markup = {
      inline_keyboard: [[
        { text: '✅ قبول', callback_data: `sp:accept:${conversation.id}` },
        { text: '❌ رفض', callback_data: `sp:reject:${conversation.id}` },
      ]],
    };
    for (const target of targets) {
      try {
        await this.bot.telegram.sendMessage(target, text, { parse_mode: 'HTML', reply_markup: markup });
      } catch (err) {
        this.ctx.logger.warn('تعذر إشعار الدعم', { error: err.message });
      }
    }
  }

  ownerTelegramId() {
    const owner = this.ctx.repos.users.getById(this.ctx.instance.userId);
    return owner ? owner.telegramId : null;
  }

  async handleUserMessage(tgCtx, text) {
    const userId = String(tgCtx.from.id);
    if (this.isSupport(userId)) return false;
    let conversation = this.openConversationFor(userId);
    if (!conversation) {
      const result = this.ctx.db.run('INSERT INTO sup_conversations (user_id, username, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        userId, tgCtx.from.username || null, 'pending', nowIso(), nowIso());
      conversation = this.getConversation(result.lastInsertRowid);
      this.addMessage(conversation.id, 'user', text);
      await this.notifySupport(conversation, text);
      await tgCtx.reply(`✅ تم إرسال طلبك (#${conversation.id}). سيتم الرد عليك هنا في أقرب وقت.`);
      return true;
    }
    this.addMessage(conversation.id, 'user', text);
    if (conversation.status === 'open') {
      const supportId = this.ctx.repos.settings.get('support_admin_id', null) || this.ownerTelegramId();
      if (supportId) {
        try {
          await this.bot.telegram.sendMessage(supportId, `💬 <b>رسالة جديدة في #${conversation.id}</b>\n\n${String(text).slice(0, 500)}`, { parse_mode: 'HTML' });
        } catch (_) { /* تجاهل */ }
      }
      await tgCtx.reply('✅ وصلت رسالتك.');
    } else {
      await tgCtx.reply(`⏳ طلبك #${conversation.id} ما زال بانتظار القبول.`);
    }
    return true;
  }

  async sendInbox(tgCtx) {
    const rows = this.ctx.db.all("SELECT * FROM sup_conversations WHERE status IN ('pending','open') ORDER BY id DESC LIMIT 10");
    if (!rows.length) {
      await tgCtx.reply('📭 لا توجد محادثات نشطة.');
      return;
    }
    const lines = ['📥 <b>المحادثات النشطة</b>', ''];
    const buttons = [];
    for (const row of rows) {
      lines.push(`#${row.id} — ${row.username ? '@' + row.username : row.user_id} — ${row.status === 'pending' ? '🟡 طلب جديد' : '🟢 مفتوحة'}`);
      buttons.push([{ text: `فتح #${row.id}`, callback_data: `sp:open:${row.id}` }]);
    }
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML', reply_markup: { inline_keyboard: buttons } });
  }

  async openConversation(tgCtx, id) {
    const conversation = this.getConversation(id);
    if (!conversation) {
      await tgCtx.answerCbQuery('المحادثة غير موجودة', { showAlert: true }).catch(() => {});
      return;
    }
    this.sessions.set(String(tgCtx.from.id), { step: 'replying', data: { conversationId: conversation.id } });
    const history = this.history(conversation.id, 10);
    const lines = [
      `🗂 <b>محادثة #${conversation.id}</b> — ${conversation.username ? '@' + conversation.username : conversation.user_id}`,
      `الحالة: ${conversation.status}`,
      '',
      ...history.map((m) => `${m.sender === 'user' ? '👤' : '🛡'} ${m.text}`),
      '',
      'أرسل ردك الآن (سيُرسل لهذا المستخدم فقط).',
      '/close لإغلاق المحادثة، /inbox للعودة.',
    ];
    await tgCtx.answerCbQuery().catch(() => {});
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  }

  async handleSupportReply(tgCtx, text) {
    const session = this.sessions.get(String(tgCtx.from.id));
    if (session.step !== 'replying' || !session.data.conversationId) return false;
    const conversation = this.getConversation(session.data.conversationId);
    if (!conversation) {
      this.sessions.clear(String(tgCtx.from.id));
      return false;
    }
    this.addMessage(conversation.id, 'support', text);
    if (conversation.status === 'pending') {
      this.ctx.db.run("UPDATE sup_conversations SET status = 'open', updated_at = ? WHERE id = ?", nowIso(), conversation.id);
    }
    try {
      await this.bot.telegram.sendMessage(conversation.user_id, `🛡 <b>رد الدعم (#${conversation.id})</b>\n\n${text}`, { parse_mode: 'HTML' });
    } catch (err) {
      await tgCtx.reply('⚠️ تعذر إرسال الرد للمستخدم (ربما حظر البوت).');
      return true;
    }
    await tgCtx.reply(`✅ تم إرسال الرد إلى المستخدم في المحادثة #${conversation.id}.`);
    return true;
  }

  register() {
    const bot = this.bot;

    bot.start(async (tgCtx) => {
      if (this.isSupport(tgCtx.from.id)) {
        await tgCtx.reply('🛡 لوحة الدعم: /inbox لعرض المحادثات، /closed لسجل المنتهية.');
        return;
      }
      await tgCtx.reply(
        ['👋 أهلاً بك في الدعم الفني.', '', 'أرسل رسالتك الآن وسيتم تحويلها لفريق الدعم.', 'اكتب /help للمساعدة.'].join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.command('help', async (tgCtx) => {
      await tgCtx.reply(
        [
          '❓ <b>الدعم الفني</b>',
          '',
          'أرسل أي رسالة وسيتم فتح محادثة مع فريق الدعم.',
          'كل ردودك تبقى في نفس المحادثة حتى إغلاقها.',
          '',
          this.isSupport(tgCtx.from.id) ? '🛡 /inbox المحادثات النشطة — /closed المنتهية' : '',
        ].filter(Boolean).join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.command('inbox', async (tgCtx) => {
      if (!this.isSupport(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لفريق الدعم فقط.');
      return this.sendInbox(tgCtx);
    });

    bot.command('closed', async (tgCtx) => {
      if (!this.isSupport(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لفريق الدعم فقط.');
      const rows = this.ctx.db.all("SELECT * FROM sup_conversations WHERE status IN ('closed','rejected') ORDER BY id DESC LIMIT 10");
      if (!rows.length) return tgCtx.reply('لا توجد محادثات منتهية.');
      return tgCtx.reply(
        ['🗄 <b>سجل المحادثات المنتهية</b>', '', ...rows.map((r) => `#${r.id} — ${r.username ? '@' + r.username : r.user_id} — ${r.status}`)].join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.command('close', async (tgCtx) => {
      if (!this.isSupport(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لفريق الدعم فقط.');
      const session = this.sessions.get(String(tgCtx.from.id));
      if (!session.data || !session.data.conversationId) return tgCtx.reply('افتح محادثة أولاً من /inbox');
      const conversation = this.getConversation(session.data.conversationId);
      if (conversation) {
        this.ctx.db.run("UPDATE sup_conversations SET status = 'closed', updated_at = ? WHERE id = ?", nowIso(), conversation.id);
        try { await this.bot.telegram.sendMessage(conversation.user_id, '✅ تم إغلاق المحادثة. يمكنك فتح محادثة جديدة في أي وقت بإرسال رسالة.'); } catch (_) { /* تجاهل */ }
      }
      this.sessions.clear(String(tgCtx.from.id));
      return tgCtx.reply('تم إغلاق المحادثة.');
    });

    bot.command('setagent', async (tgCtx) => {
      if (!this.ctx.repos.bots.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ لمالك البوت فقط.');
      const value = String(tgCtx.message.text || '').split(' ')[1];
      if (!/^\d{5,}$/.test(String(value))) return tgCtx.reply('أرسل رقم تيليجرام للدعم: /setagent 123456789');
      this.ctx.repos.settings.set('support_admin_id', String(value));
      return tgCtx.reply('✅ تم تعيين مسؤول الدعم.');
    });

    bot.on('text', async (tgCtx) => {
      const text = (tgCtx.message && tgCtx.message.text) || '';
      if (!text || text.startsWith('/')) return;
      try {
        if (this.isSupport(tgCtx.from.id)) {
          const handled = await this.handleSupportReply(tgCtx, text);
          if (!handled) await tgCtx.reply('استخدم /inbox لاختيار محادثة قبل الرد.');
          return;
        }
        await this.handleUserMessage(tgCtx, text);
      } catch (err) {
        this.ctx.logger.error('خطأ في الدعم', { error: err.message });
        await tgCtx.reply('⚠️ حدث خطأ، حاول مرة أخرى.');
      }
    });

    bot.on('callback_query', async (tgCtx) => {
      const data = tgCtx.callbackQuery && tgCtx.callbackQuery.data;
      if (!data || !String(data).startsWith('sp:')) return;
      if (!this.isSupport(tgCtx.from.id)) {
        await tgCtx.answerCbQuery('غير مسموح', { showAlert: true }).catch(() => {});
        return;
      }
      const [, action, arg] = String(data).split(':');
      const conversation = this.getConversation(arg);
      if (!conversation) {
        await tgCtx.answerCbQuery('المحادثة غير موجودة', { showAlert: true }).catch(() => {});
        return;
      }
      if (action === 'accept') {
        this.ctx.db.run("UPDATE sup_conversations SET status = 'open', updated_at = ? WHERE id = ?", nowIso(), conversation.id);
        await tgCtx.answerCbQuery('تم القبول').catch(() => {});
        try { await this.bot.telegram.sendMessage(conversation.user_id, `✅ تم قبول طلبك (#${conversation.id}). فريق الدعم سيرد عليك هنا.`); } catch (_) { /* تجاهل */ }
        await tgCtx.reply(`✅ المحادثة #${conversation.id} مفتوحة الآن. أرسل ردك بعد فتحها من /inbox.`);
        return;
      }
      if (action === 'reject') {
        this.ctx.db.run("UPDATE sup_conversations SET status = 'rejected', updated_at = ? WHERE id = ?", nowIso(), conversation.id);
        await tgCtx.answerCbQuery('تم الرفض').catch(() => {});
        try { await this.bot.telegram.sendMessage(conversation.user_id, `❌ لا يمكن قبول طلبك (#${conversation.id}) حالياً.`); } catch (_) { /* تجاهل */ }
        await tgCtx.reply(`تم رفض المحادثة #${conversation.id}.`);
        return;
      }
      if (action === 'open') {
        await this.openConversation(tgCtx, conversation.id);
      }
    });
  }
}

module.exports = {
  id: 'support',
  name: 'تواصل ودعم فني',
  description: 'بوت دعم: يحوّل رسائل المستخدمين إلى فريق الدعم، قبول ورفض، ردود مرتبطة بالمحادثة، وسجل منتهٍ.',
  version: '1.0.0',
  needsToken: true,
  register(bot, ctx) {
    const instance = new SupportBot(bot, ctx);
    instance.register();
    return instance;
  },
  SupportBot,
};
