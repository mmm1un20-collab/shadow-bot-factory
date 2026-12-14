'use strict';
/**
 * templates/ai/index.js - بوت ذكاء اصطناعي حقيقي.
 * - مزود API قابل للتغيير (أي مزود متوافق مع OpenAI chat completions)
 * - المفتاح من أسرار المنصة (SHADOW_SECRET_AI_API_KEY) أو يُضبط من مالك البوت ويُشفَّر
 * - سياق محادثة محفوظ لكل مستخدم + حدود استخدام يومية
 * - رسائل واضحة عند غياب المفتاح أو فشل المزود (لا مفاتيح افتراضية)
 */
const https = require('node:https');

const DEFAULTS = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  dailyLimit: 30,
  systemPrompt: 'أنت مساعد ذكي ودود. أجب بالعربية بإيجاز ووضوح.',
  historyLength: 8,
};

function nowIso() {
  return new Date().toISOString();
}

class AiBot {
  constructor(bot, ctx) {
    this.bot = bot;
    this.ctx = ctx;
    this.overrides = ctx.__testOverrides || {};
    this.pending = new Set();
    this.initSchema();
  }

  initSchema() {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_usage (
        user_id TEXT NOT NULL,
        day TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day)
      );
    `);
  }

  isOwner(telegramId) {
    return this.ctx.repos.bots.isOwner(telegramId);
  }

  getApiKey() {
    const fromSecrets = this.ctx.secrets ? this.ctx.secrets.get('AI_API_KEY', null) : null;
    if (fromSecrets) return fromSecrets;
    const stored = this.ctx.repos.settings.get('api_key', null);
    if (!stored) return null;
    try { return this.ctx.crypto.decrypt(stored); } catch (_) { return null; }
  }

  getBaseUrl() {
    const value = this.ctx.repos.settings.get('base_url', null)
      || (this.ctx.secrets ? this.ctx.secrets.get('AI_BASE_URL', null) : null)
      || DEFAULTS.baseUrl;
    return String(value).replace(/\/+$/, '');
  }

  getModel() {
    return String(
      this.ctx.repos.settings.get('model', null)
      || (this.ctx.secrets ? this.ctx.secrets.get('AI_MODEL', null) : null)
      || DEFAULTS.model
    );
  }

  getDailyLimit() {
    const value = Number(this.ctx.repos.settings.get('daily_limit', DEFAULTS.dailyLimit));
    return Number.isFinite(value) && value > 0 ? value : DEFAULTS.dailyLimit;
  }

  todayCount(userId) {
    const day = nowIso().slice(0, 10);
    const row = this.ctx.db.get('SELECT count FROM ai_usage WHERE user_id = ? AND day = ?', String(userId), day);
    return row ? Number(row.count) : 0;
  }

  bumpUsage(userId) {
    const day = nowIso().slice(0, 10);
    this.ctx.db.run(
      `INSERT INTO ai_usage (user_id, day, count) VALUES (?, ?, 1)
       ON CONFLICT (user_id, day) DO UPDATE SET count = count + 1`,
      String(userId), day
    );
  }

  history(userId) {
    return this.ctx.db.all(
      'SELECT role, content FROM ai_messages WHERE user_id = ? ORDER BY id DESC LIMIT ?',
      String(userId), DEFAULTS.historyLength
    ).reverse();
  }

  saveMessage(userId, role, content) {
    this.ctx.db.run('INSERT INTO ai_messages (user_id, role, content, created_at) VALUES (?, ?, ?, ?)',
      String(userId), role, String(content).slice(0, 4000), nowIso());
    // نحتفظ بآخر 40 رسالة لكل مستخدم فقط
    this.ctx.db.run(
      'DELETE FROM ai_messages WHERE user_id = ? AND id NOT IN (SELECT id FROM ai_messages WHERE user_id = ? ORDER BY id DESC LIMIT 40)',
      String(userId), String(userId)
    );
  }

  resetHistory(userId) {
    this.ctx.db.run('DELETE FROM ai_messages WHERE user_id = ?', String(userId));
  }

  /** طلب HTTP حقيقي للمزود (قابل للاستبدال في الاختبارات) */
  async chatComplete({ apiKey, baseUrl, model, messages }) {
    if (this.overrides.httpChat) return this.overrides.httpChat({ apiKey, baseUrl, model, messages });

    const payload = JSON.stringify({ model, messages, max_tokens: 800, temperature: 0.7 });
    return new Promise((resolve) => {
      const request = https.request(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          timeout: 45000,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => {
            let parsed = null;
            try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
            if (res.statusCode >= 200 && res.statusCode < 300 && parsed && parsed.choices && parsed.choices[0]) {
              resolve({ ok: true, text: String(parsed.choices[0].message.content || '').trim() });
              return;
            }
            if (res.statusCode === 401 || res.statusCode === 403) {
              resolve({ ok: false, code: 'AUTH', message: 'مفتاح المزود غير صالح أو منتهي.' });
              return;
            }
            if (res.statusCode === 429) {
              resolve({ ok: false, code: 'QUOTA', message: 'المزود رفض الطلب: تجاوز حد الاستخدام. حاول لاحقاً.' });
              return;
            }
            const description = parsed && parsed.error && parsed.error.message ? String(parsed.error.message) : `HTTP ${res.statusCode}`;
            resolve({ ok: false, code: 'PROVIDER', message: description.slice(0, 160) });
          });
        }
      );
      request.on('timeout', () => { request.destroy(new Error('TIMEOUT')); });
      request.on('error', (err) => {
        resolve({
          ok: false,
          code: 'NETWORK',
          message: err.message === 'TIMEOUT' ? 'انتهت مهلة الاتصال بالمزود.' : 'تعذر الاتصال بمزود الذكاء الاصطناعي.',
        });
      });
      request.write(payload);
      request.end();
    });
  }

  async handleMessage(tgCtx, text) {
    const userId = String(tgCtx.from.id);
    if (this.pending.has(userId)) {
      await tgCtx.reply('⏳ لا يزال الرد السابق قيد التنفيذ. انتظر لحظة.');
      return;
    }
    const apiKey = this.getApiKey();
    if (!apiKey) {
      const message = this.isOwner(userId)
        ? '⚠️ لم يتم إعداد مفتاح المزود بعد.\nأرسل: <code>/setkey مفتاحك</code> (سيُشفَّر ويُحذف من المحادثة).'
        : '⚠️ بوت الذكاء الاصطناعي غير مُعد بعد. تواصل مع مالك البوت.';
      await tgCtx.reply(message, { parse_mode: 'HTML' });
      return;
    }
    if (this.todayCount(userId) >= this.getDailyLimit()) {
      await tgCtx.reply(`⏳ وصلت لحد الاستخدام اليومي (${this.getDailyLimit()} رسالة). جرّب غداً أو /reset لتصفير المحادثة.`);
      return;
    }

    this.pending.add(userId);
    try {
      const messages = [
        { role: 'system', content: DEFAULTS.systemPrompt },
        ...this.history(userId),
        { role: 'user', content: String(text).slice(0, 4000) },
      ];
      const result = await this.chatComplete({ apiKey, baseUrl: this.getBaseUrl(), model: this.getModel(), messages });
      if (!result.ok) {
        await tgCtx.reply(`⚠️ ${result.message}`);
        return;
      }
      this.saveMessage(userId, 'user', text);
      this.saveMessage(userId, 'assistant', result.text);
      this.bumpUsage(userId);
      await tgCtx.reply(result.text || 'لم يصل رد من المزود. حاول مرة أخرى.', { parse_mode: 'HTML' });
    } finally {
      this.pending.delete(userId);
    }
  }

  async sendWelcome(tgCtx) {
    const lines = [
      '🤖 <b>بوت ذكاء اصطناعي</b>',
      '',
      'أرسل سؤالك وسأجيبك مباشرة.',
      '',
      `/reset — بدء محادثة جديدة`,
      `/help — المساعدة`,
      `📊 حد الاستخدام اليومي: ${this.getDailyLimit()} رسالة`,
    ];
    if (this.isOwner(tgCtx.from.id)) {
      lines.push('', '🛡 أوامر المالك: /setkey /setmodel /setbase /setlimit /stats');
    }
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  }

  async sendHelp(tgCtx) {
    await tgCtx.reply(
      [
        '❓ <b>مساعدة</b>',
        '',
        'أرسل أي نص وسأرسله إلى مزود الذكاء الاصطناعي مع آخر رسائلك كسياق.',
        'إذا كان المزود غير متاح أو المفتاح غير صالح ستظهر رسالة واضحة (لا ردود وهمية).',
        '',
        'الأوامر:',
        '/reset — مسح سياق المحادثة',
        '/help — هذه الرسالة',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  }

  register() {
    const bot = this.bot;

    bot.start(async (tgCtx) => this.sendWelcome(tgCtx));
    bot.command('help', async (tgCtx) => this.sendHelp(tgCtx));
    bot.command('reset', async (tgCtx) => {
      this.resetHistory(tgCtx.from.id);
      await tgCtx.reply('🧹 تم مسح سياق المحادثة. ابدأ من جديد.');
    });

    bot.command('stats', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      const total = this.ctx.db.get('SELECT COUNT(*) AS c FROM ai_messages');
      const today = this.ctx.db.get('SELECT COALESCE(SUM(count),0) AS c FROM ai_usage WHERE day = ?', nowIso().slice(0, 10));
      await tgCtx.reply(
        [
          '📊 <b>إحصائيات</b>',
          '',
          `💬 رسائل محفوظة: ${total ? total.c : 0}`,
          `📅 استخدام اليوم: ${today ? today.c : 0}`,
          `🧠 المزود: ${this.getBaseUrl()}`,
          `🔧 الموديل: ${this.getModel()}`,
          `🔑 المفتاح: ${this.getApiKey() ? 'مضبوط' : 'غير مضبوط'}`,
        ].join('\n'),
        { parse_mode: 'HTML' }
      );
    });

    bot.command('setkey', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      const parts = String(tgCtx.message.text || '').split(' ').slice(1);
      const key = parts.join(' ').trim();
      try { await tgCtx.deleteMessage(); } catch (_) { /* تجاهل */ }
      if (!key) return tgCtx.reply('أرسل المفتاح هكذا: /setkey sk-xxxx');
      this.ctx.repos.settings.set('api_key', this.ctx.crypto.encrypt(key));
      return tgCtx.reply('✅ تم حفظ المفتاح مشفّراً. أرسل أي رسالة للتجربة.');
    });

    bot.command('setmodel', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      const model = String(tgCtx.message.text || '').split(' ').slice(1).join(' ').trim();
      if (!model) return tgCtx.reply('أرسل الموديل هكذا: /setmodel gpt-4o-mini');
      this.ctx.repos.settings.set('model', model);
      return tgCtx.reply(`✅ الموديل الآن: ${model}`);
    });

    bot.command('setbase', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      const url = String(tgCtx.message.text || '').split(' ').slice(1).join(' ').trim();
      if (!/^https?:\/\/.+/.test(url)) return tgCtx.reply('أرسل رابطاً صحيحاً هكذا: /setbase https://api.openai.com/v1');
      this.ctx.repos.settings.set('base_url', url.replace(/\/+$/, ''));
      return tgCtx.reply('✅ تم تحديث عنوان المزود.');
    });

    bot.command('setlimit', async (tgCtx) => {
      if (!this.isOwner(tgCtx.from.id)) return tgCtx.reply('⛔️ هذا الأمر لمالك البوت فقط.');
      const value = parseInt(String(tgCtx.message.text || '').split(' ')[1], 10);
      if (!Number.isFinite(value) || value < 1 || value > 500) return tgCtx.reply('أرسل رقماً بين 1 و500: /setlimit 30');
      this.ctx.repos.settings.set('daily_limit', value);
      return tgCtx.reply(`✅ حد الاستخدام اليومي: ${value}`);
    });

    bot.on('text', async (tgCtx) => {
      const text = (tgCtx.message && tgCtx.message.text) || '';
      if (!text || text.startsWith('/')) return;
      try {
        await this.handleMessage(tgCtx, text);
      } catch (err) {
        this.ctx.logger.error('فشل رد الذكاء الاصطناعي', { error: err.message });
        await tgCtx.reply('⚠️ حدث خطأ أثناء الرد. حاول مرة أخرى.');
      }
    });
  }
}

module.exports = {
  id: 'ai',
  name: 'ذكاء اصطناعي',
  description: 'بوت محادثة ذكاء اصطناعي بمزود API قابل للتغيير، سياق محادثة، وحدود استخدام يومية.',
  version: '1.0.0',
  needsToken: true,
  register(bot, ctx) {
    const instance = new AiBot(bot, ctx);
    instance.register();
    return instance;
  },
  AiBot,
  DEFAULTS,
};
