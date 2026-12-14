'use strict';

/**
 * قالب SHADOW BOT FACTORY: أدوات بسيطة (multitools)
 *
 * أدوات عامة غير ضارة: معرّفات المحادثة، الوقت، حاسبة آمنة من غير eval،
 * هاش SHA-256، Base64، وUUID. مفيش تخزين ولا قراءة ملفات ولا اتصال بأي
 * خدمة خارجية. في حد استخدام لكل مستخدم من ctx.config.limits.ratePerMinute.
 *
 * الهوية المقترحة للقالب: multitools (نهائية بعد تأكيد ريجستري المنصة).
 */

const crypto = require('node:crypto');

const MAX_EXPR_LENGTH = 120;
const MAX_EXPR_VALUE = 1e15;
const MAX_EXPONENT = 100;
const MAX_TEXT_LENGTH = 1000;
const DEFAULT_RATE_PER_MINUTE = 20;
const RATE_WINDOW_MS = 60000;
const DEFAULT_TIMEZONE = 'Africa/Cairo';

const HELP_TEXT = [
  'أدوات بسيطة:',
  '/id — آيدي المستخدم والمحادثة',
  '/time [منطقة] — الوقت الحالي (افتراضي Africa/Cairo)',
  '/calc <عملية> — حاسبة: + - * / % ^ والأقواس',
  '/hash <نص> — SHA-256 للنص',
  '/b64 enc|dec <نص> — ترميز أو فك Base64',
  '/uuid — معرّف عشوائي',
  '/help — القائمة دي'
].join('\n');

function tokenize(input) {
  const tokens = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let num = '';
      while (i < input.length && input[i] >= '0' && input[i] <= '9') {
        num += input[i];
        i += 1;
      }
      if (input[i] === '.') {
        num += '.';
        i += 1;
        let digits = 0;
        while (i < input.length && input[i] >= '0' && input[i] <= '9') {
          num += input[i];
          i += 1;
          digits += 1;
        }
        if (!digits) throw new Error('رقم غير صالح');
      }
      tokens.push({ type: 'num', value: Number(num) });
      continue;
    }
    if (ch === '.') {
      throw new Error('رقم غير صالح');
    }
    if ('+-*/%^()'.includes(ch)) {
      tokens.push({ type: ch });
      i += 1;
      continue;
    }
    throw new Error('فيه رموز مش مدعومة');
  }
  return tokens;
}

function toRpn(tokens) {
  const output = [];
  const stack = [];
  const precedence = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, 'u-': 3, '^': 4 };
  let prev = null;

  for (const token of tokens) {
    if (token.type === 'num') {
      output.push(token);
    } else if (token.type === '(') {
      stack.push(token);
    } else if (token.type === ')') {
      while (stack.length && stack[stack.length - 1].type !== '(') {
        output.push(stack.pop());
      }
      if (!stack.length) throw new Error('أقواس مش متطابقة');
      stack.pop();
    } else {
      let type = token.type;
      const isUnary = type === '-' && (prev === null || prev.type === '(' || (prev.type !== 'num' && prev.type !== ')'));
      if (isUnary) type = 'u-';
      if (type === '+') {
        // علامة جمع زايدة في الأول أو بعد قوس
        const isUnaryPlus = prev === null || prev.type === '(' || (prev.type !== 'num' && prev.type !== ')');
        if (isUnaryPlus) {
          prev = token;
          continue;
        }
      }
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.type === '(') break;
        const topPrec = precedence[top.type];
        const curPrec = precedence[type];
        if (topPrec > curPrec || (topPrec === curPrec && type !== '^')) {
          output.push(stack.pop());
        } else {
          break;
        }
      }
      stack.push({ type });
    }
    prev = token;
  }

  while (stack.length) {
    const top = stack.pop();
    if (top.type === '(') throw new Error('أقواس مش متطابقة');
    output.push(top);
  }
  return output;
}

function evaluateRpn(rpn) {
  const stack = [];
  for (const token of rpn) {
    if (token.type === 'num') {
      stack.push(token.value);
      continue;
    }
    if (token.type === 'u-') {
      if (!stack.length) throw new Error('العملية ناقصة');
      stack.push(-stack.pop());
      continue;
    }
    if (stack.length < 2) throw new Error('العملية ناقصة');
    const b = stack.pop();
    const a = stack.pop();
    let result;
    switch (token.type) {
      case '+':
        result = a + b;
        break;
      case '-':
        result = a - b;
        break;
      case '*':
        result = a * b;
        break;
      case '/':
        if (b === 0) throw new Error('القسمة على صفر');
        result = a / b;
        break;
      case '%':
        if (b === 0) throw new Error('القسمة على صفر');
        result = a % b;
        break;
      case '^':
        if (Math.abs(b) > MAX_EXPONENT) throw new Error('الأس كبير أوي');
        result = Math.pow(a, b);
        break;
      default:
        throw new Error('عملية غير مدعومة');
    }
    if (!Number.isFinite(result) || Math.abs(result) > MAX_EXPR_VALUE) throw new Error('الناتج كبير أوي');
    stack.push(result);
  }
  if (stack.length !== 1) throw new Error('العملية ناقصة');
  return stack[0];
}

function calculate(expression) {
  const input = String(expression || '').trim();
  if (!input) throw new Error('اكتب العملية بعد الأمر');
  if (input.length > MAX_EXPR_LENGTH) throw new Error('العملية طويلة أوي');
  const tokens = tokenize(input);
  if (!tokens.length) throw new Error('اكتب العملية بعد الأمر');
  const result = evaluateRpn(toRpn(tokens));
  const rounded = Math.round(result * 1e10) / 1e10;
  return rounded;
}

function isUtf8(buffer) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * عدّاد معدل بعدادات لكل (محادثة + مستخدم) مع تنظيف المفاتيح الخاملة.
 * يحذف المفاتيح التي انتهت نافذتها، ويحتفظ بسقف صلب لعدد المفاتيح،
 * فلا تكبر الذاكرة مع كل مستخدم جديد.
 */
class RateBuckets {
  constructor({ ratePerMinute, windowMs, maxKeys = 2000, clock = () => Date.now() }) {
    this.ratePerMinute = ratePerMinute;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.clock = clock;
    this.buckets = new Map();
    this.lastSweep = this.clock();
  }

  /** سقف صلب لعدد المفاتيح (يُطبَّق في كل فحص حتى لا يتضخم أبداً) */
  enforceCap() {
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }

  sweep(now = this.clock()) {
    if (now - this.lastSweep < this.windowMs) {
      this.enforceCap();
      return 0;
    }
    this.lastSweep = now;
    let removed = 0;
    for (const [key, entry] of this.buckets) {
      const fresh = (entry.hits || []).filter((ts) => now - ts < this.windowMs);
      if (!fresh.length && now - (entry.noticeAt || 0) > this.windowMs) {
        this.buckets.delete(key);
        removed += 1;
      } else if (fresh.length !== (entry.hits || []).length) {
        entry.hits = fresh;
        this.buckets.set(key, entry);
      }
    }
    this.enforceCap();
    return removed;
  }

  check(key) {
    const now = this.clock();
    this.sweep(now);
    const entry = this.buckets.get(key) || { hits: [], noticeAt: 0 };
    entry.hits = entry.hits.filter((ts) => now - ts < this.windowMs);
    if (entry.hits.length >= this.ratePerMinute) {
      const notify = now - entry.noticeAt > this.windowMs;
      if (notify) entry.noticeAt = now;
      this.buckets.set(key, entry);
      return { limited: true, notify };
    }
    entry.hits.push(now);
    this.buckets.set(key, entry);
    this.enforceCap();
    return { limited: false, notify: false };
  }

  get size() {
    return this.buckets.size;
  }
}

module.exports = {
  RateBuckets,
  id: 'multitools',
  name: 'أدوات بسيطة',
  description: 'أدوات عامة غير ضارة: آيدي، وقت، حاسبة آمنة، هاش، Base64، وUUID.',
  version: '1.0.0',
  needsToken: true,
  // القالب مفيهوش SQL schema، فالمصفوفة فاضية. المنصة بتشغّل migrations
  // قبل register وبتسجّل الإصدارات؛ القالب مبيفتحش db.sqlite بنفسه.
  migrations: [],

  register(bot, ctx) {
    const logger = ctx.logger;
    const limits = (ctx.config && ctx.config.limits) || {};
    const ratePerMinute = Number(limits.ratePerMinute) > 0 ? Number(limits.ratePerMinute) : DEFAULT_RATE_PER_MINUTE;
    const buckets = new RateBuckets({ ratePerMinute, windowMs: RATE_WINDOW_MS });

    async function safeReply(c, text) {
      try {
        await c.reply(text);
      } catch (err) {
        logger.warn('multitools: تعذّر إرسال الرد');
      }
    }

    function rateKey(c) {
      const chatId = c.chat && c.chat.id ? c.chat.id : 0;
      const userId = c.from && c.from.id ? c.from.id : 0;
      return chatId + ':' + userId;
    }

    function rateCheck(c) {
      return buckets.check(rateKey(c));
    }

    function wrap(name, handler) {
      return async function wrapped(c) {
        try {
          const rate = rateCheck(c);
          if (rate.limited) {
            if (rate.notify) await safeReply(c, 'استخدمت الأدوات كتير في الدقيقة. جرّب بعد شوية.');
            return;
          }
          await handler(c);
        } catch (err) {
          logger.error('multitools: فشل تنفيذ الأمر ' + name);
          const message = err && err.message ? err.message : '';
          if (message && /رقم|عملية|أقواس|الأس|القسمة|الناتج|اكتب|طويلة|رموز|مدعومة|صالح/.test(message)) {
            await safeReply(c, message + '.');
            return;
          }
          await safeReply(c, 'حصل خطأ وأنا بنفّذ الأمر. جرّب تاني.');
        }
      };
    }

    async function handleHelp(c) {
      await safeReply(c, HELP_TEXT);
    }

    async function handleId(c) {
      const chatType = (c.chat && c.chat.type) || 'غير معروف';
      await safeReply(c, [
        'آيدي المستخدم: ' + ((c.from && c.from.id) || 'غير متاح'),
        'آيدي المحادثة: ' + ((c.chat && c.chat.id) || 'غير متاح'),
        'نوع المحادثة: ' + chatType
      ].join('\n'));
    }

    async function handleTime(c) {
      const zone = String(c.match || '').trim() || DEFAULT_TIMEZONE;
      if (zone.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(zone)) {
        await safeReply(c, 'اكتب اسم منطقة صالح زي Africa/Cairo أو Europe/London.');
        return;
      }
      let formatted;
      try {
        formatted = new Intl.DateTimeFormat('ar-EG', {
          timeZone: zone,
          dateStyle: 'full',
          timeStyle: 'long'
        }).format(new Date());
      } catch (err) {
        await safeReply(c, 'المنطقة الزمنية مش معروفة. جرّب زي Africa/Cairo.');
        return;
      }
      await safeReply(c, formatted + '\nالمنطقة: ' + zone + '\nUTC: ' + new Date().toISOString());
    }

    async function handleCalc(c) {
      const expression = String(c.match || '').trim();
      const result = calculate(expression);
      await safeReply(c, expression + ' = ' + result);
    }

    async function handleHash(c) {
      const text = String(c.match || '');
      if (!text.trim()) {
        await safeReply(c, 'اكتب النص بعد الأمر.');
        return;
      }
      if (text.length > MAX_TEXT_LENGTH) {
        await safeReply(c, 'النص طويل أوي، الحد ' + MAX_TEXT_LENGTH + ' حرف.');
        return;
      }
      const digest = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
      await safeReply(c, 'SHA-256:\n' + digest);
    }

    async function handleBase64(c) {
      const raw = String(c.match || '').trim();
      const spaceAt = raw.indexOf(' ');
      const mode = spaceAt === -1 ? raw.toLowerCase() : raw.slice(0, spaceAt).toLowerCase();
      const payload = spaceAt === -1 ? '' : raw.slice(spaceAt + 1);
      if (mode !== 'enc' && mode !== 'dec') {
        await safeReply(c, 'اكتب /b64 enc <نص> أو /b64 dec <نص>.');
        return;
      }
      if (!payload) {
        await safeReply(c, 'اكتب النص بعد enc أو dec.');
        return;
      }
      if (payload.length > MAX_TEXT_LENGTH) {
        await safeReply(c, 'النص طويل أوي، الحد ' + MAX_TEXT_LENGTH + ' حرف.');
        return;
      }
      if (mode === 'enc') {
        await safeReply(c, Buffer.from(payload, 'utf8').toString('base64'));
        return;
      }
      const compact = payload.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
        await safeReply(c, 'النص مش Base64 صالح.');
        return;
      }
      const decoded = Buffer.from(compact, 'base64');
      if (!isUtf8(decoded)) {
        await safeReply(c, 'الناتج مش نص UTF-8 صالح.');
        return;
      }
      await safeReply(c, decoded.toString('utf8'));
    }

    async function handleUuid(c) {
      await safeReply(c, crypto.randomUUID());
    }

    bot.command('start', wrap('start', handleHelp));
    bot.command('help', wrap('help', handleHelp));
    bot.command('id', wrap('id', handleId));
    bot.command('time', wrap('time', handleTime));
    bot.command('calc', wrap('calc', handleCalc));
    bot.command('hash', wrap('hash', handleHash));
    bot.command('b64', wrap('b64', handleBase64));
    bot.command('uuid', wrap('uuid', handleUuid));

    logger.info('multitools: تم تسجيل القالب');
  }
};
