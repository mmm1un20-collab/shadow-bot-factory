'use strict';
/**
 * templates/custom-maker/index.js - صانع بوتات مخصصة.
 * يكوّن المالك بوتاً كاملاً من داخل تيليجرام: رسالة ترحيب، أزرار، أوامر، وردود.
 * لا يتم تنفيذ أي JavaScript من المستخدم: كل شيء بيانات نصية محفوظة (قالب آمن).
 */
const { MemorySessions } = require('../_lib/session');

function nowIso() {
  return new Date().toISOString();
}

class CustomMaker {
  constructor(bot, ctx) {
    this.bot = bot;
    this.ctx = ctx;
    this.sessions = new MemorySessions();
    this.initSchema();
  }

  initSchema() {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS cm_config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cm_buttons (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, reply_text TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS cm_commands (id INTEGER PRIMARY KEY AUTOINCREMENT, command TEXT NOT NULL UNIQUE, reply_text TEXT NOT NULL);
    `);
  }

  isOwner(telegramId) {
    return this.ctx.repos.bots.isOwner(telegramId);
  }

  config(key, fallback = '') {
    const row = this.ctx.db.get('SELECT value FROM cm_config WHERE key = ?', key);
    return row ? row.value : fallback;
  }

  setConfig(key, value) {
    this.ctx.db.run('INSERT INTO cm_config (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value));
  }

  buttons() {
    return this.ctx.db.all('SELECT * FROM cm_buttons ORDER BY position, id');
  }

  commands() {
    return this.ctx.db.all('SELECT * FROM cm_commands ORDER BY id');
  }

  greeting() {
    return this.config('greeting', 'أهلاً بك 👋\nاختر من الأزرار أدناه.');
  }

  async sendUserMenu(tgCtx) {
    const buttons = this.buttons();
    const rows = [];
    for (let i = 0; i < buttons.length; i += 2) {
      rows.push(buttons.slice(i, i + 2).map((b) => ({ text: b.label, callback_data: `cm:btn:${b.id}` })));
    }
    const commands = this.commands();
    let text = this.greeting();
    if (commands.length) {
      text += '\n\n<b>الأوامر:</b>\n' + commands.map((c) => `/${c.command}`).join(' — ');
    }
    await tgCtx.reply(text, { parse_mode: 'HTML', ...(rows.length ? { reply_markup: { inline_keyboard: rows } } : {}) });
  }

  async sendAdminPanel(tgCtx) {
    const buttons = this.buttons();
    const commands = this.commands();
    const lines = [
      '🛠 <b>لوحة صانع البوت</b>',
      '',
      `📝 الترحيب: ${this.greeting().slice(0, 80)}`,
      `🔘 الأزرار: ${buttons.length}`,
      `⌨️ الأوامر: ${commands.length}`,
      '',
      'كل التعديلات تُحفظ فوراً وتظهر للمستخدمين.',
    ];
    const rows = [
      [{ text: '📝 تعديل الترحيب', callback_data: 'cm:editgreeting' }],
      [{ text: '➕ إضافة زر', callback_data: 'cm:addbutton' }, { text: '➖ حذف زر', callback_data: 'cm:delbuttonlist' }],
      [{ text: '➕ إضافة أمر', callback_data: 'cm:addcmd' }, { text: '➖ حذف أمر', callback_data: 'cm:delcmdlist' }],
      [{ text: '👁 معاينة', callback_data: 'cm:preview' }],
      [{ text: '🗑 تصفير الكل', callback_data: 'cm:reset' }],
    ];
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
  }

  async handleCallback(tgCtx, data) {
    const [, action, arg] = String(data).split(':');
    const userId = String(tgCtx.from.id);

    if (action === 'btn') {
      const button = this.ctx.db.get('SELECT * FROM cm_buttons WHERE id = ?', Number(arg));
      if (!button) return tgCtx.answerCbQuery('هذا الزر لم يعد موجوداً', { showAlert: true }).catch(() => {});
      await tgCtx.answerCbQuery().catch(() => {});
      return tgCtx.reply(button.reply_text);
    }

    if (!this.isOwner(userId)) {
      return tgCtx.answerCbQuery('هذا الإجراء لمالك البوت فقط', { showAlert: true }).catch(() => {});
    }
    await tgCtx.answerCbQuery().catch(() => {});

    if (action === 'admin') return this.sendAdminPanel(tgCtx);

    if (action === 'editgreeting') {
      this.sessions.set(userId, { step: 'greeting' });
      return tgCtx.reply('أرسل رسالة الترحيب الجديدة (يمكن أن تكون عدة أسطر).');
    }
    if (action === 'addbutton') {
      this.sessions.set(userId, { step: 'button_label' });
      return tgCtx.reply('أرسل نص الزر (مثال: 📞 تواصل معنا).');
    }
    if (action === 'addcmd') {
      this.sessions.set(userId, { step: 'command_name' });
      return tgCtx.reply('أرسل اسم الأمر بدون / (مثال: about).');
    }
    if (action === 'delbuttonlist') {
      const buttons = this.buttons();
      if (!buttons.length) return tgCtx.reply('لا توجد أزرار.');
      return tgCtx.reply('اختر زراً لحذفه:', {
        reply_markup: { inline_keyboard: buttons.map((b) => [{ text: `🗑 ${b.label}`, callback_data: `cm:delbutton:${b.id}` }]) },
      });
    }
    if (action === 'delcmdlist') {
      const commands = this.commands();
      if (!commands.length) return tgCtx.reply('لا توجد أوامر.');
      return tgCtx.reply('اختر أمراً لحذفه:', {
        reply_markup: { inline_keyboard: commands.map((c) => [{ text: `🗑 /${c.command}`, callback_data: `cm:delcmd:${c.id}` }]) },
      });
    }
    if (action === 'delbutton') {
      this.ctx.db.run('DELETE FROM cm_buttons WHERE id = ?', Number(arg));
      return this.sendAdminPanel(tgCtx);
    }
    if (action === 'delcmd') {
      this.ctx.db.run('DELETE FROM cm_commands WHERE id = ?', Number(arg));
      return this.sendAdminPanel(tgCtx);
    }
    if (action === 'preview') return this.sendUserMenu(tgCtx);
    if (action === 'reset') {
      this.ctx.db.run('DELETE FROM cm_buttons');
      this.ctx.db.run('DELETE FROM cm_commands');
      this.ctx.db.run('DELETE FROM cm_config');
      return this.sendAdminPanel(tgCtx);
    }
    return undefined;
  }

  async handleText(tgCtx, text) {
    const userId = String(tgCtx.from.id);
    const session = this.sessions.get(userId);
    if (!session.step) {
      if (this.isOwner(userId)) {
        await tgCtx.reply('أرسل /admin لإدارة بوتك، أو /start لمعاينة ما يراه المستخدمون.');
        return;
      }
      await this.sendUserMenu(tgCtx);
      return;
    }
    if (!this.isOwner(userId)) {
      this.sessions.clear(userId);
      return;
    }

    if (session.step === 'greeting') {
      this.setConfig('greeting', text.slice(0, 1000));
      this.sessions.clear(userId);
      await tgCtx.reply('✅ تم تحديث رسالة الترحيب.');
      return this.sendAdminPanel(tgCtx);
    }
    if (session.step === 'button_label') {
      this.sessions.set(userId, { step: 'button_reply', data: { label: text.slice(0, 64) } });
      await tgCtx.reply(`✅ الزر: ${text.slice(0, 64)}\nالآن أرسل الرد الذي يظهر عند الضغط.`);
      return;
    }
    if (session.step === 'button_reply') {
      const label = session.data && session.data.label ? session.data.label : 'زر';
      this.ctx.db.run('INSERT INTO cm_buttons (label, reply_text, position) VALUES (?, ?, ?)', label, text.slice(0, 2000), Date.now());
      this.sessions.clear(userId);
      await tgCtx.reply('✅ تم إضافة الزر.');
      return this.sendAdminPanel(tgCtx);
    }
    if (session.step === 'command_name') {
      const name = String(text).replace(/^\//, '').trim().toLowerCase();
      if (!/^[a-z0-9_]{1,32}$/.test(name)) {
        await tgCtx.reply('⚠️ اسم الأمر يجب أن يكون حروفاً إنجليزية أو أرقاماً أو _ فقط.');
        return;
      }
      this.sessions.set(userId, { step: 'command_reply', data: { name } });
      await tgCtx.reply(`✅ الأمر: /${name}\nأرسل الرد.`);
      return;
    }
    if (session.step === 'command_reply') {
      const name = session.data && session.data.name ? session.data.name : 'info';
      this.ctx.db.run('INSERT INTO cm_commands (command, reply_text) VALUES (?, ?) ON CONFLICT (command) DO UPDATE SET reply_text = excluded.reply_text', name, text.slice(0, 2000));
      this.sessions.clear(userId);
      await tgCtx.reply(`✅ تم حفظ /${name}`);
      return this.sendAdminPanel(tgCtx);
    }
  }

  register() {
    const bot = this.bot;

    bot.start(async (tgCtx) => this.sendUserMenu(tgCtx));
    bot.command('admin', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      return this.sendAdminPanel(tgCtx);
    });
    bot.command('help', async (tgCtx) => {
      const commands = this.commands();
      const lines = ['❓ <b>المساعدة</b>', '', this.greeting()];
      if (commands.length) lines.push('', '<b>الأوامر:</b>', ...commands.map((c) => `/${c.command}`));
      await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML' });
    });

    bot.on('text', async (tgCtx) => {
      const text = (tgCtx.message && tgCtx.message.text) || '';
      if (!text) return;
      if (text.startsWith('/')) {
        const name = text.slice(1).split(' ')[0].toLowerCase();
        const command = this.ctx.db.get('SELECT * FROM cm_commands WHERE command = ?', name);
        if (command) {
          await tgCtx.reply(command.reply_text);
          return;
        }
        if (['start', 'admin', 'help'].includes(name)) return; // لها معالجاتها
      }
      try {
        await this.handleText(tgCtx, text);
      } catch (err) {
        this.ctx.logger.error('خطأ في صانع البوت', { error: err.message });
        await tgCtx.reply('⚠️ حدث خطأ. حاول مرة أخرى.');
      }
    });

    bot.on('callback_query', async (tgCtx) => {
      const data = tgCtx.callbackQuery && tgCtx.callbackQuery.data;
      if (!data || !String(data).startsWith('cm:')) return;
      try {
        await this.handleCallback(tgCtx, data);
      } catch (err) {
        this.ctx.logger.error('خطأ في زر صانع البوت', { error: err.message });
        await tgCtx.answerCbQuery('حدث خطأ', { showAlert: true }).catch(() => {});
      }
    });
  }
}

module.exports = {
  id: 'custom-maker',
  name: 'صانع بوتات مخصصة',
  description: 'بوت يبني بوتاً مخصصاً من داخل تيليجرام: ترحيب، أزرار، أوامر وردود، بحفظ وتعديل آمن بدون تنفيذ كود.',
  version: '1.0.0',
  needsToken: true,
  register(bot, ctx) {
    const instance = new CustomMaker(bot, ctx);
    instance.register();
    return instance;
  },
  CustomMaker,
};
