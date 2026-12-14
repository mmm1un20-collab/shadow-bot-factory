'use strict';

/**
 * قالب SHADOW BOT FACTORY: إدارة الملفات (files)
 *
 * بيسجّل بيانات وصفية للملفات اللي بترفع في المحادثة، وبيخلي صاحب الملف
 * ينظّمها ويعيد إرسالها بـ file_id. مفيش تنزيل للملف، مفيش فك ضغط، مفيش
 * تشغيل أو قراءة لمحتوى أي ملف — أسماء وأنواع وأحجام ومعرّفات تليجرام بس.
 *
 * عزل البيانات: السجل مفتاحه (نسخة البوت + المحادثة + آيدي المستخدم)،
 * وكل أمر بيقرأ سجل اللي كتبه الأمر بس. النسخة نفسها مربوطة وقت register،
 * فمفيش أي وسيط لاختيار نسخة تانية.
 *
 * مفيش SQL schema في القالب، فمفيش migrations ولا DDL وقت التشغيل.
 *
 * الهوية المقترحة للقالب: files (نهائية بعد تأكيد ريجستري المنصة).
 */

const MAX_ENTRIES = 100;
const MAX_LIST = 10;
const MAX_TEXT_FIELD = 120;

const KIND_LABELS = {
  document: 'ملف',
  photo: 'صورة',
  video: 'فيديو',
  audio: 'صوت',
  voice: 'رسالة صوتية'
};

const KIND_METHODS = {
  document: 'sendDocument',
  photo: 'sendPhoto',
  video: 'sendVideo',
  audio: 'sendAudio',
  voice: 'sendVoice'
};

const MAX_TAGS_PER_ENTRY = 5;
const MAX_TAG_LENGTH = 20;

const HELP_TEXT = [
  'أوامر الملفات (كل واحد بيشوف ملفاته هو بس):',
  '/files — آخر ملفاتك المسجلة في المحادثة',
  '/file <رقم> — تفاصيل ملف ومعرّفاته',
  '/send <رقم> — إعادة إرسال الملف من تليجرام',
  '/fileid — اعمل رد على ملف انت رافعه لعرض معرّفاته',
  '/tag <رقم> <وسوم> — إضافة وسوم لملف (مثال: /tag 3 فواتير مهم)',
  '/search <نص> — بحث بالاسم أو الوسوم',
  '/forget <رقم> — حذف ملف من سجلك',
  'ملاحظة: البوت بيسجّل البيانات الوصفية بس، ومش بينزّل الملفات.',
  'أي ملف أكبر من حد الرفع في المنصة بيترفض ومش بيتسجل.'
].join('\n');

function storeKey(chatId, userId) {
  return 'f:' + chatId + ':' + userId;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const limit = max || MAX_TEXT_FIELD;
  return trimmed.length > limit ? trimmed.slice(0, limit) + '…' : trimmed;
}

function humanSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'غير معروف';
  if (bytes < 1024) return bytes + ' بايت';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' كيلوبايت';
  return (bytes / (1024 * 1024)).toFixed(1) + ' ميجابايت';
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'غير معروف';
  return date.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function metadataOf(message, kind) {
  if (!message) return null;
  if (kind === 'photo') {
    const sizes = Array.isArray(message.photo) ? message.photo : [];
    if (!sizes.length) return null;
    const best = sizes[sizes.length - 1];
    if (!best || !best.file_id) return null;
    return {
      file_id: best.file_id,
      file_unique_id: best.file_unique_id || '',
      name: 'صورة',
      mime_type: 'image/jpeg',
      size: Number(best.file_size) || 0,
      width: Number(best.width) || 0,
      height: Number(best.height) || 0,
      duration: 0
    };
  }
  const payload = message[kind];
  if (!payload || !payload.file_id) return null;
  return {
    file_id: payload.file_id,
    file_unique_id: payload.file_unique_id || '',
    name: cleanText(payload.file_name, 80) || KIND_LABELS[kind] || 'ملف',
    mime_type: cleanText(payload.mime_type, 80),
    size: Number(payload.file_size) || 0,
    width: Number(payload.width) || 0,
    height: Number(payload.height) || 0,
    duration: Number(payload.duration) || 0
  };
}

function describeEntry(entry) {
  const lines = [
    'رقم: ' + entry.n,
    'النوع: ' + (KIND_LABELS[entry.kind] || entry.kind),
    'الاسم: ' + entry.name,
    'الحجم: ' + humanSize(entry.size),
    'التاريخ: ' + formatDate(entry.at),
    'file_id: ' + entry.file_id,
    'file_unique_id: ' + (entry.file_unique_id || 'غير متاح')
  ];
  if (entry.mime_type) lines.splice(4, 0, 'النوع الفني: ' + entry.mime_type);
  if (Array.isArray(entry.tags) && entry.tags.length) lines.splice(5, 0, 'الوسوم: ' + entry.tags.join('، '));
  if (entry.width && entry.height) lines.splice(5, 0, 'الأبعاد: ' + entry.width + '×' + entry.height);
  return lines.join('\n');
}

module.exports = {
  id: 'files',
  name: 'إدارة الملفات',
  description: 'فهرس بيانات وصفية لملفات المحادثة مع إعادة إرسال بالـfile_id، من غير تنزيل أو فك أو تشغيل.',
  version: '1.0.0',
  needsToken: true,
  // القالب مفيهوش SQL schema، فالمصفوفة فاضية. المنصة بتشغّل migrations
  // قبل register وبتسجّل الإصدارات؛ القالب مبيفتحش db.sqlite بنفسه.
  migrations: [],

  register(bot, ctx) {
    const logger = ctx.logger;
    const repos = ctx.repos;
    const limits = (ctx.config && ctx.config.limits) || {};
    const maxUploadMb = Number(limits.maxUploadMb) > 0 ? Number(limits.maxUploadMb) : 0;
    const maxBytes = maxUploadMb > 0 ? maxUploadMb * 1024 * 1024 : 0;

    async function safeReply(c, text) {
      try {
        await c.reply(text);
      } catch (err) {
        logger.warn('files: تعذّر إرسال الرد');
      }
    }

    function actorIdOf(c) {
      if (c && c.from && typeof c.from.id === 'number') return c.from.id;
      if (c && c.message && c.message.from && typeof c.message.from.id === 'number') return c.message.from.id;
      return null;
    }

    async function readStore(chatId, userId) {
      let raw = null;
      try {
        raw = await repos.settings.get(storeKey(chatId, userId));
      } catch (err) {
        logger.warn('files: فشل قراءة سجل الملفات');
        return { seq: 0, items: [] };
      }
      if (raw == null || raw === '') return { seq: 0, items: [] };
      let parsed = null;
      try {
        parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (err) {
        logger.warn('files: سجل الملفات تالف، تم البدء من جديد');
        return { seq: 0, items: [] };
      }
      if (!parsed || !Array.isArray(parsed.items)) return { seq: 0, items: [] };
      const seq = Number.isFinite(Number(parsed.seq)) ? Number(parsed.seq) : parsed.items.length;
      return { seq, items: parsed.items.filter((item) => item && item.file_id) };
    }

    async function writeStore(chatId, userId, store) {
      const trimmed = store.items.slice(-MAX_ENTRIES);
      await repos.settings.set(storeKey(chatId, userId), JSON.stringify({ seq: store.seq, items: trimmed }));
      return trimmed;
    }

    /** يوحّد الوسم: حروف صغيرة، بدون فراغات زائدة، بحد أقصى MAX_TAG_LENGTH */
    function normalizeTag(value) {
      const tag = String(value || '').trim().toLowerCase().replace(/^#/, '');
      if (!tag) return '';
      return tag.slice(0, MAX_TAG_LENGTH);
    }

    function parseTags(raw) {
      return String(raw || '')
        .split(/[\s,،]+/)
        .map(normalizeTag)
        .filter(Boolean)
        .slice(0, MAX_TAGS_PER_ENTRY);
    }

    function entryTags(entry) {
      return Array.isArray(entry && entry.tags) ? entry.tags : [];
    }

    /**
     * قفل لكل (محادثة + مستخدم) حتى لا يضيع تسجيل عند وصول تحديثين متزامنين
     * (قراءة-تعديل-كتابة على نفس السجل).
     */
    const storeLocks = new Map();

    function withStoreLock(key, fn) {
      const previous = storeLocks.get(key) || Promise.resolve();
      const run = previous.then(fn, fn);
      const guarded = run.then(() => undefined, () => undefined);
      storeLocks.set(key, guarded);
      guarded.then(() => {
        if (storeLocks.get(key) === guarded) storeLocks.delete(key);
      });
      return run;
    }

    function findEntry(store, rawIndex) {
      const value = String(rawIndex || '').trim();
      if (!/^\d{1,6}$/.test(value)) return null;
      const index = Number(value);
      return store.items.find((item) => item.n === index) || null;
    }

    async function recordFile(c, kind) {
      const message = c.message;
      const chat = c.chat;
      if (!message || !chat) return;
      const userId = actorIdOf(c);
      if (userId === null) return;
      const file = metadataOf(message, kind);
      if (!file) return;
      if (maxBytes && file.size && file.size > maxBytes) {
        await safeReply(c, 'الملف أكبر من حد الرفع في المنصة (' + maxUploadMb + ' ميجابايت)، فمش هسجله. ارفع ملف أصغر.');
        return;
      }
      return withStoreLock(chat.id + ':' + userId, async () => {
      const store = await readStore(chat.id, userId);
      store.seq += 1;
      const entry = {
        n: store.seq,
        kind,
        file_id: file.file_id,
        file_unique_id: file.file_unique_id,
        name: file.name,
        mime_type: file.mime_type,
        size: file.size,
        width: file.width,
        height: file.height,
        duration: file.duration,
        message_id: message.message_id || 0,
        from_id: userId,
        at: new Date().toISOString()
      };
      store.items.push(entry);
      const kept = await writeStore(chat.id, userId, store);
      if (!kept.some((item) => item.n === entry.n)) return;
      const isPrivate = chat.type === 'private';
      if (isPrivate) {
        await safeReply(c, 'تم تسجيل الملف رقم ' + entry.n + '. اعرضه بـ /file ' + entry.n + ' أو أعد إرساله بـ /send ' + entry.n + '.');
      }
      });
    }

    async function handleHelp(c) {
      await safeReply(c, HELP_TEXT);
    }

    async function handleList(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      const store = await readStore(c.chat.id, userId);
      if (!store.items.length) {
        await safeReply(c, 'مفيش ملفات مسجلة ليك في المحادثة دي.');
        return;
      }
      const recent = store.items.slice(-MAX_LIST).reverse();
      const lines = ['آخر ' + recent.length + ' من ' + store.items.length + ' ملف ليك:'];
      for (const item of recent) {
        lines.push(item.n + '. ' + (KIND_LABELS[item.kind] || item.kind) + ' — ' + item.name + ' (' + humanSize(item.size) + ')');
      }
      lines.push('التفاصيل: /file <رقم>');
      await safeReply(c, lines.join('\n'));
    }

    async function handleShow(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      const store = await readStore(c.chat.id, userId);
      const entry = findEntry(store, c.match);
      if (!entry) {
        await safeReply(c, 'مفيش ملف بالرقم ده في سجلك. اكتب /files لعرض الأرقام المتاحة.');
        return;
      }
      await safeReply(c, describeEntry(entry));
    }

    async function handleSend(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      const store = await readStore(c.chat.id, userId);
      const entry = findEntry(store, c.match);
      if (!entry) {
        await safeReply(c, 'مفيش ملف بالرقم ده في سجلك. اكتب /files لعرض الأرقام المتاحة.');
        return;
      }
      const method = KIND_METHODS[entry.kind];
      if (!method || typeof bot.telegram[method] !== 'function') {
        await safeReply(c, 'مش قادر أعيد إرسال النوع ده من الملفات.');
        return;
      }
      try {
        await bot.telegram[method](c.chat.id, entry.file_id);
      } catch (err) {
        logger.warn('files: فشل إعادة إرسال ملف');
        await safeReply(c, 'تليجرام رفض إعادة إرسال الملف ده. ممكن يكون اتمسح أو البوت مش عنده صلاحية.');
        return;
      }
      await safeReply(c, 'تم إعادة إرسال الملف رقم ' + entry.n + '.');
    }

    async function handleFileId(c) {
      const userId = actorIdOf(c);
      const message = c.message || {};
      const replied = message.reply_to_message;
      if (!replied) {
        await safeReply(c, 'اعمل رد على رسالة فيها ملف أو صورة.');
        return;
      }
      const ownerId = replied.from && replied.from.id;
      if (userId === null || ownerId !== userId) {
        await safeReply(c, 'الأمر ده بيعرض معرّفات ملفاتك انت بس. اعمل رد على ملف انت رافعه.');
        return;
      }
      let kind = null;
      for (const candidate of Object.keys(KIND_LABELS)) {
        if (metadataOf(replied, candidate)) {
          kind = candidate;
          break;
        }
      }
      if (!kind) {
        await safeReply(c, 'الرسالة المردود عليها مفيش فيها ملف.');
        return;
      }
      const file = metadataOf(replied, kind);
      await safeReply(c, [
        'النوع: ' + KIND_LABELS[kind],
        'الحجم: ' + humanSize(file.size),
        'file_id: ' + file.file_id,
        'file_unique_id: ' + (file.file_unique_id || 'غير متاح')
      ].join('\n'));
    }

    async function handleTag(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      const raw = String(c.match || '').trim();
      const parts = raw.split(/\s+/);
      const index = parts.shift();
      const tags = parseTags(parts.join(' '));
      if (!index || !tags.length) {
        await safeReply(c, 'اكتب رقم الملف ثم الوسوم: /tag 3 فواتير مهم');
        return;
      }
      await withStoreLock(c.chat.id + ':' + userId, async () => {
        const store = await readStore(c.chat.id, userId);
        const entry = findEntry(store, index);
        if (!entry) {
          await safeReply(c, 'مفيش ملف بالرقم ده في سجلك. اكتب /files لعرض الأرقام.');
          return;
        }
        const existing = entryTags(entry);
        const merged = existing.slice();
        for (const tag of tags) {
          if (!merged.includes(tag)) merged.push(tag);
        }
        entry.tags = merged.slice(0, MAX_TAGS_PER_ENTRY);
        await writeStore(c.chat.id, userId, store);
        await safeReply(c, 'تم تحديث وسوم الملف رقم ' + entry.n + ': ' + entry.tags.join('، '));
      });
    }

    async function handleSearch(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      const query = String(c.match || '').trim().toLowerCase();
      if (!query) {
        await safeReply(c, 'اكتب كلمة للبحث: /search فاتورة');
        return;
      }
      const store = await readStore(c.chat.id, userId);
      if (!store.items.length) {
        await safeReply(c, 'مفيش ملفات مسجلة ليك في المحادثة دي.');
        return;
      }
      const matches = store.items.filter((item) => {
        const name = String(item.name || '').toLowerCase();
        if (name.includes(query)) return true;
        return entryTags(item).some((tag) => tag.includes(query));
      });
      if (!matches.length) {
        await safeReply(c, 'مفيش نتائج لـ "' + query + '". جرّب كلمة تانية أو اكتب /files.');
        return;
      }
      const shown = matches.slice(-MAX_LIST).reverse();
      const lines = ['نتائج البحث عن "' + query + '" (' + matches.length + '):'];
      for (const item of shown) {
        const tags = entryTags(item);
        lines.push(item.n + '. ' + (KIND_LABELS[item.kind] || item.kind) + ' — ' + item.name + (tags.length ? ' [' + tags.join('، ') + ']' : ''));
      }
      lines.push('التفاصيل: /file <رقم>');
      await safeReply(c, lines.join('\n'));
    }

    async function handleForget(c) {
      const userId = actorIdOf(c);
      if (userId === null) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return;
      }
      await withStoreLock(c.chat.id + ':' + userId, async () => {
        const store = await readStore(c.chat.id, userId);
        const entry = findEntry(store, c.match);
        if (!entry) {
          await safeReply(c, 'مفيش ملف بالرقم ده في سجلك.');
          return;
        }
        store.items = store.items.filter((item) => item.n !== entry.n);
        await writeStore(c.chat.id, userId, store);
        await safeReply(c, 'تم حذف الملف رقم ' + entry.n + ' من سجلك.');
      });
    }

    for (const kind of Object.keys(KIND_LABELS)) {
      bot.on(kind, async function onFile(c) {
        try {
          await recordFile(c, kind);
        } catch (err) {
          logger.error('files: فشل تسجيل ملف');
        }
      });
    }

    bot.command('start', async (c) => handleHelp(c));
    bot.command('help', async (c) => handleHelp(c));
    bot.command('files', async (c) => {
      try {
        await handleList(c);
      } catch (err) {
        logger.error('files: فشل عرض السجل');
        await safeReply(c, 'حصل خطأ وأنا بعرض السجل. جرّب تاني.');
      }
    });
    bot.command('file', async (c) => {
      try {
        await handleShow(c);
      } catch (err) {
        logger.error('files: فشل عرض ملف');
        await safeReply(c, 'حصل خطأ وأنا بعرض الملف. جرّب تاني.');
      }
    });
    bot.command('send', async (c) => {
      try {
        await handleSend(c);
      } catch (err) {
        logger.error('files: فشل إعادة الإرسال');
        await safeReply(c, 'حصل خطأ وأنا بعيد الإرسال. جرّب تاني.');
      }
    });
    bot.command('fileid', async (c) => {
      try {
        await handleFileId(c);
      } catch (err) {
        logger.error('files: فشل عرض المعرّفات');
        await safeReply(c, 'حصل خطأ وأنا بعرض المعرّفات. جرّب تاني.');
      }
    });
    bot.command('tag', async (c) => {
      try {
        await handleTag(c);
      } catch (err) {
        logger.error('files: فشل تحديث الوسوم');
        await safeReply(c, 'حصل خطأ وأنا بحدّث الوسوم. جرّب تاني.');
      }
    });
    bot.command('search', async (c) => {
      try {
        await handleSearch(c);
      } catch (err) {
        logger.error('files: فشل البحث');
        await safeReply(c, 'حصل خطأ وأنا ببحث. جرّب تاني.');
      }
    });
    bot.command('forget', async (c) => {
      try {
        await handleForget(c);
      } catch (err) {
        logger.error('files: فشل حذف ملف من السجل');
        await safeReply(c, 'حصل خطأ وأنا بحذف الملف من السجل. جرّب تاني.');
      }
    });

    logger.info('files: تم تسجيل القالب');
  }
};
