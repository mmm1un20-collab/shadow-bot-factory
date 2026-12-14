'use strict';

/**
 * قالب SHADOW BOT FACTORY: إدارة المجموعات (group-admin)
 *
 * أوامر إشراف عادية للمجموعات. كل أمر إداري بيتأكد الأول إن اللي كتبه مشرف
 * في نفس المجموعة وعنده الصلاحية الأصلية المطلوبة للأمر ده من تليجرام،
 * وبعدها بيتأكد إن الهدف مش مشرف. مفيش تجاوز من ADMIN_ID أو أي دور على
 * مستوى المنصة. مفيش أي قراءة أو كتابة لبيانات بوت المالك، ومفيش أي توكن
 * أو اتصال مباشر بقاعدة البيانات.
 *
 * الهوية المقترحة للقالب: group-admin (نهائية بعد تأكيد ريجستري المنصة).
 */

const ADMIN_STATUSES = new Set(['creator', 'administrator']);
const RIGHT_LABELS = {
  can_restrict_members: 'حظر وتقييد الأعضاء',
  can_delete_messages: 'حذف الرسائل',
  can_pin_messages: 'تثبيت الرسائل'
};
const DEFAULT_MUTE_MINUTES = 60;
const MAX_MUTE_MINUTES = 10080; // 7 أيام
const DEFAULT_WARN_LIMIT = 3;
const MAX_WARN_LIMIT = 10;
const MAX_TARGET_ARG = 20;

const MUTE_PERMISSIONS = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_manage_topics: false
};

const UNMUTE_PERMISSIONS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true
};

const HELP_TEXT = [
  'أوامر إدارة المجموعة (للمشرفين):',
  '/ban — حظر عضو (بالرد على رسالته أو بالآيدي)',
  '/unban — فك الحظر',
  '/kick — طرد عضو',
  '/mute [دقائق] — كتم عضو (افتراضي 60 دقيقة)',
  '/unmute — فك الكتم',
  '/warn — تسجيل تحذير لعضو',
  '/warns — عرض تحذيرات عضو',
  '/resetwarns — تصفير تحذيرات عضو',
  '/setwarnlimit [1-10] — تحديد حد التحذيرات',
  '/pin — تثبيت الرسالة المردود عليها',
  '/unpin — إلغاء تثبيت آخر رسالة',
  '/del — حذف الرسالة المردود عليها',
  'كل أمر إداري محتاج صلاحية المشرف المناسبة في المجموعة.'
].join('\n');

function isGroupChat(chat) {
  return !!chat && (chat.type === 'group' || chat.type === 'supergroup');
}

function formatMinutes(minutes) {
  if (minutes === 1) return 'دقيقة واحدة';
  if (minutes === 2) return 'دقيقتين';
  if (minutes <= 10) return minutes + ' دقايق';
  return minutes + ' دقيقة';
}

function formatCount(n) {
  return String(n);
}

module.exports = {
  id: 'group-admin',
  name: 'إدارة المجموعات',
  description: 'أوامر إشراف أساسية للمجموعات: حظر، طرد، كتم، تحذيرات، تثبيت وحذف، بصلاحيات مشرف.',
  version: '1.0.0',
  needsToken: true,
  // القالب مفيهوش SQL schema، فالمصفوفة فاضية. المنصة بتشغّل migrations
  // قبل register وبتسجّل الإصدارات؛ القالب مبيفتحش db.sqlite بنفسه.
  migrations: [],

  register(bot, ctx) {
    const logger = ctx.logger;
    const repos = ctx.repos;

    async function safeReply(c, text) {
      try {
        await c.reply(text);
      } catch (err) {
        logger.warn('group-admin: تعذّر إرسال الرد');
      }
    }

    async function getMember(chatId, userId) {
      try {
        return await bot.telegram.getChatMember(chatId, userId);
      } catch (err) {
        logger.warn('group-admin: فشل فحص عضوية المستخدم');
        return null;
      }
    }

    function permissionFailure(right) {
      return {
        ok: false,
        reason: right
          ? 'الأمر ده محتاج صلاحية ' + RIGHT_LABELS[right] + ' في المجموعة.'
          : 'الأمر ده للمشرفين بس.'
      };
    }

    // الصلاحية بتتقرا من تليجرام لكل أمر على حدة. مفيش أي تجاوز من ADMIN_ID
    // أو أي دور على مستوى المنصة: اللي مش عنده الصلاحية الأصلية بيترفض.
    async function checkPermission(chatId, userId, right) {
      const member = await getMember(chatId, userId);
      if (!member) return { ok: false, reason: 'مش قادر أتأكد من صلاحياتك في المجموعة.' };
      if (member.status === 'creator') return { ok: true };
      if (member.status !== 'administrator') return permissionFailure(null);
      if (!right) return { ok: true };
      if (member[right] === true) return { ok: true };
      return permissionFailure(right);
    }

    async function isGroupAdmin(chatId, userId) {
      const member = await getMember(chatId, userId);
      return !!member && ADMIN_STATUSES.has(member.status);
    }

    function resolveTarget(c) {
      const message = c.message || {};
      const replied = message.reply_to_message;
      if (replied && replied.from && typeof replied.from.id === 'number') {
        return {
          id: replied.from.id,
          messageId: replied.message_id || null,
          isBot: !!replied.from.is_bot
        };
      }
      const arg = String(c.match || '').trim().split(/\s+/)[0];
      if (arg && arg.length <= MAX_TARGET_ARG && /^\d{3,20}$/.test(arg)) {
        return { id: Number(arg), messageId: null, isBot: false };
      }
      return null;
    }

    function parseMinutes(c, fallback) {
      const arg = String(c.match || '').trim().split(/\s+/)[0];
      if (!arg) return fallback;
      if (!/^\d{1,5}$/.test(arg)) return null;
      const value = Number(arg);
      if (value < 1) return null;
      return Math.min(value, MAX_MUTE_MINUTES);
    }

    function warnKey(chatId, userId) {
      return 'w:' + chatId + ':' + userId;
    }

    function warnLimitKey(chatId) {
      return 'wl:' + chatId;
    }

    async function readWarnCount(chatId, userId) {
      const raw = await repos.settings.get(warnKey(chatId, userId));
      const value = Number.parseInt(String(raw == null ? '0' : raw), 10);
      return Number.isFinite(value) && value > 0 ? value : 0;
    }

    async function readWarnLimit(chatId) {
      const raw = await repos.settings.get(warnLimitKey(chatId));
      const value = Number.parseInt(String(raw == null ? '' : raw), 10);
      if (!Number.isFinite(value) || value < 1 || value > MAX_WARN_LIMIT) return DEFAULT_WARN_LIMIT;
      return value;
    }

    async function guardMemberAction(c, options) {
      const opts = options || {};
      if (!isGroupChat(c.chat)) {
        await safeReply(c, 'الأمر ده بيشتغل جوه المجموعات بس.');
        return null;
      }
      const actorId = c.from && c.from.id;
      if (!actorId) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return null;
      }
      const permission = await checkPermission(c.chat.id, actorId, opts.right);
      if (!permission.ok) {
        await safeReply(c, permission.reason);
        return null;
      }
      const target = resolveTarget(c);
      if (!target) {
        await safeReply(c, 'اعمل رد على رسالة العضو، أو اكتب آيدي العضو بعد الأمر.');
        return null;
      }
      if (target.id === actorId && !opts.allowSelf) {
        await safeReply(c, 'مش هطبّق الأمر على نفسك.');
        return null;
      }
      if (await isGroupAdmin(c.chat.id, target.id)) {
        await safeReply(c, 'مش هطبّق الأمر على مشرف.');
        return null;
      }
      return target;
    }

    async function guardAdminOnly(c, right) {
      if (!isGroupChat(c.chat)) {
        await safeReply(c, 'الأمر ده بيشتغل جوه المجموعات بس.');
        return false;
      }
      const actorId = c.from && c.from.id;
      if (!actorId) {
        await safeReply(c, 'مش قادر أتأكد مين اللي بعت الأمر.');
        return false;
      }
      const permission = await checkPermission(c.chat.id, actorId, right);
      if (!permission.ok) {
        await safeReply(c, permission.reason);
        return false;
      }
      return true;
    }

    function repliedMessageId(c) {
      const message = c.message || {};
      return message.reply_to_message ? message.reply_to_message.message_id : null;
    }

    function wrap(name, handler) {
      return async function wrapped(c) {
        try {
          await handler(c);
        } catch (err) {
          logger.error('group-admin: فشل تنفيذ الأمر ' + name);
          await safeReply(c, 'حصل خطأ وأنا بنفّذ الأمر. جرّب تاني، ولو استمر راجع صلاحيات البوت في المجموعة.');
        }
      };
    }

    async function handleHelp(c) {
      await safeReply(c, HELP_TEXT);
    }

    async function handleBan(c) {
      const target = await guardMemberAction(c, { right: 'can_restrict_members' });
      if (!target) return;
      await bot.telegram.banChatMember(c.chat.id, target.id, { revoke_messages: false });
      await safeReply(c, 'تم حظر العضو.');
    }

    async function handleKick(c) {
      const target = await guardMemberAction(c, { right: 'can_restrict_members' });
      if (!target) return;
      await bot.telegram.banChatMember(c.chat.id, target.id, { revoke_messages: false });
      await bot.telegram.unbanChatMember(c.chat.id, target.id, { only_if_banned: true });
      await safeReply(c, 'تم طرد العضو.');
    }

    async function handleUnban(c) {
      const target = await guardMemberAction(c, { allowSelf: true, right: 'can_restrict_members' });
      if (!target) return;
      await bot.telegram.unbanChatMember(c.chat.id, target.id, { only_if_banned: true });
      await safeReply(c, 'تم فك الحظر.');
    }

    async function handleMute(c) {
      const minutes = parseMinutes(c, DEFAULT_MUTE_MINUTES);
      if (minutes === null) {
        await safeReply(c, 'اكتب مدة الكتم بالدقايق، من 1 لـ' + MAX_MUTE_MINUTES + '.');
        return;
      }
      const target = await guardMemberAction(c, { right: 'can_restrict_members' });
      if (!target) return;
      const untilDate = Math.floor(Date.now() / 1000) + minutes * 60;
      await bot.telegram.restrictChatMember(c.chat.id, target.id, MUTE_PERMISSIONS, {
        until_date: untilDate,
        use_independent_chat_permissions: true
      });
      await safeReply(c, 'تم كتم العضو لمدة ' + formatMinutes(minutes) + '.');
    }

    async function handleUnmute(c) {
      const target = await guardMemberAction(c, { allowSelf: true, right: 'can_restrict_members' });
      if (!target) return;
      await bot.telegram.restrictChatMember(c.chat.id, target.id, UNMUTE_PERMISSIONS, {
        use_independent_chat_permissions: true
      });
      await safeReply(c, 'تم فك الكتم.');
    }

    async function handleWarn(c) {
      const target = await guardMemberAction(c, { right: 'can_restrict_members' });
      if (!target) return;
      const current = await readWarnCount(c.chat.id, target.id);
      const limit = await readWarnLimit(c.chat.id);
      const next = current + 1;
      await repos.settings.set(warnKey(c.chat.id, target.id), String(next));
      if (next >= limit) {
        await safeReply(c, 'تحذيرات العضو: ' + formatCount(next) + '/' + formatCount(limit) + ' — وصل للحد. راجع قرار الكتم أو الحظر.');
        return;
      }
      await safeReply(c, 'تحذيرات العضو: ' + formatCount(next) + '/' + formatCount(limit) + '.');
    }

    async function handleWarns(c) {
      if (!(await guardAdminOnly(c, 'can_restrict_members'))) return;
      const target = resolveTarget(c);
      if (!target) {
        await safeReply(c, 'اعمل رد على رسالة العضو، أو اكتب آيدي العضو بعد الأمر.');
        return;
      }
      const current = await readWarnCount(c.chat.id, target.id);
      const limit = await readWarnLimit(c.chat.id);
      await safeReply(c, 'تحذيرات العضو: ' + formatCount(current) + '/' + formatCount(limit) + '.');
    }

    async function handleResetWarns(c) {
      const target = await guardMemberAction(c, { allowSelf: true, right: 'can_restrict_members' });
      if (!target) return;
      await repos.settings.set(warnKey(c.chat.id, target.id), '0');
      await safeReply(c, 'تم تصفير تحذيرات العضو.');
    }

    async function handleSetWarnLimit(c) {
      if (!(await guardAdminOnly(c, 'can_restrict_members'))) return;
      const arg = String(c.match || '').trim().split(/\s+/)[0];
      if (!/^\d{1,2}$/.test(arg)) {
        await safeReply(c, 'اكتب رقم من 1 لـ' + MAX_WARN_LIMIT + ' بعد الأمر.');
        return;
      }
      const value = Number(arg);
      if (value < 1 || value > MAX_WARN_LIMIT) {
        await safeReply(c, 'الحد لازم يكون من 1 لـ' + MAX_WARN_LIMIT + '.');
        return;
      }
      await repos.settings.set(warnLimitKey(c.chat.id), String(value));
      await safeReply(c, 'حد التحذيرات بقى ' + formatCount(value) + '.');
    }

    async function handlePin(c) {
      if (!(await guardAdminOnly(c, 'can_pin_messages'))) return;
      const messageId = repliedMessageId(c);
      if (!messageId) {
        await safeReply(c, 'اعمل رد على الرسالة اللي عايز تثبتها.');
        return;
      }
      await bot.telegram.pinChatMessage(c.chat.id, messageId, { disable_notification: true });
      await safeReply(c, 'تم تثبيت الرسالة.');
    }

    async function handleUnpin(c) {
      if (!(await guardAdminOnly(c, 'can_pin_messages'))) return;
      const messageId = repliedMessageId(c);
      if (messageId) {
        await bot.telegram.unpinChatMessage(c.chat.id, messageId);
      } else {
        await bot.telegram.unpinChatMessage(c.chat.id);
      }
      await safeReply(c, 'تم إلغاء التثبيت.');
    }

    async function handleDelete(c) {
      if (!(await guardAdminOnly(c, 'can_delete_messages'))) return;
      const messageId = repliedMessageId(c);
      if (!messageId) {
        await safeReply(c, 'اعمل رد على الرسالة اللي عايز تحذفها.');
        return;
      }
      try {
        await bot.telegram.deleteMessage(c.chat.id, messageId);
      } catch (err) {
        // الرسالة قد تكون قديمة أو محذوفة أصلاً
        await safeReply(c, 'مش قادر أحذف الرسالة دي (ممكن تكون قديمة أو محذوفة أصلاً).');
        return;
      }
      // حذف رسالة الأمر اختياري: لو كانت محذوفة، التأكيد لازم يوصل برضه
      if (c.message && c.message.message_id) {
        try {
          await bot.telegram.deleteMessage(c.chat.id, c.message.message_id);
        } catch (err) {
          logger.warn('group-admin: تعذّر حذف رسالة الأمر');
        }
      }
      await safeReply(c, 'تم حذف الرسالة.');
    }

    bot.command('start', wrap('start', handleHelp));
    bot.command('help', wrap('help', handleHelp));
    bot.command('ban', wrap('ban', handleBan));
    bot.command('kick', wrap('kick', handleKick));
    bot.command('unban', wrap('unban', handleUnban));
    bot.command('mute', wrap('mute', handleMute));
    bot.command('unmute', wrap('unmute', handleUnmute));
    bot.command('warn', wrap('warn', handleWarn));
    bot.command('warns', wrap('warns', handleWarns));
    bot.command('resetwarns', wrap('resetwarns', handleResetWarns));
    bot.command('setwarnlimit', wrap('setwarnlimit', handleSetWarnLimit));
    bot.command('pin', wrap('pin', handlePin));
    bot.command('unpin', wrap('unpin', handleUnpin));
    bot.command('del', wrap('del', handleDelete));

    logger.info('group-admin: تم تسجيل القالب');
  }
};
