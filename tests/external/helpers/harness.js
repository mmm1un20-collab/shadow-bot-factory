'use strict';

/**
 * أدوات اختبار محلية: بوت وهمي بيسجّل الـhandlers، وctx وهمي،
 * ومستودعات (repos) بتسجّل كل نداء وبتتأكد إن مفيش وسيط اختيار نسخة.
 * مفيش أي شبكة ومفيش أي توكن.
 */

function createMockBot(options) {
  const opts = options || {};
  const state = {
    members: opts.members || {},
    telegramCalls: [],
    failOn: opts.failOn || {}
  };
  const handlers = { command: {}, on: {}, action: {}, hears: {} };

  function record(name, args) {
    state.telegramCalls.push({ name, args });
    if (state.failOn[name]) throw state.failOn[name];
  }

  function called(name) {
    return state.telegramCalls.filter((call) => call.name === name);
  }

  const telegram = {
    async getChatMember(chatId, userId) {
      record('getChatMember', [chatId, userId]);
      const raw = state.members[String(userId)];
      if (raw == null) return { status: 'member', user: { id: userId, is_bot: false } };
      if (typeof raw === 'string') return { status: raw, user: { id: userId, is_bot: false } };
      return Object.assign({ status: 'administrator', user: { id: userId, is_bot: false } }, raw);
    },
    async banChatMember(chatId, userId, extra) {
      record('banChatMember', [chatId, userId, extra]);
      return true;
    },
    async unbanChatMember(chatId, userId, extra) {
      record('unbanChatMember', [chatId, userId, extra]);
      return true;
    },
    async restrictChatMember(chatId, userId, permissions, extra) {
      record('restrictChatMember', [chatId, userId, permissions, extra]);
      return true;
    },
    async pinChatMessage(chatId, messageId, extra) {
      record('pinChatMessage', [chatId, messageId, extra]);
      return true;
    },
    async unpinChatMessage(chatId, messageId) {
      record('unpinChatMessage', [chatId, messageId]);
      return true;
    },
    async deleteMessage(chatId, messageId) {
      record('deleteMessage', [chatId, messageId]);
      return true;
    },
    async sendMessage(chatId, text, extra) {
      record('sendMessage', [chatId, text, extra]);
      return { message_id: 1 };
    },
    async sendDocument(chatId, document, extra) {
      record('sendDocument', [chatId, document, extra]);
      return { message_id: 2 };
    },
    async sendPhoto(chatId, photo, extra) {
      record('sendPhoto', [chatId, photo, extra]);
      return { message_id: 3 };
    },
    async sendVideo(chatId, video, extra) {
      record('sendVideo', [chatId, video, extra]);
      return { message_id: 4 };
    },
    async sendAudio(chatId, audio, extra) {
      record('sendAudio', [chatId, audio, extra]);
      return { message_id: 5 };
    },
    async sendVoice(chatId, voice, extra) {
      record('sendVoice', [chatId, voice, extra]);
      return { message_id: 6 };
    },
    async getFile() {
      record('getFile', []);
      throw new Error('getFile must not be called by templates');
    }
  };

  const bot = {
    telegram,
    command(name, handler) {
      handlers.command[name] = handler;
    },
    on(event, handler) {
      handlers.on[event] = handler;
    },
    action(name, handler) {
      handlers.action[name] = handler;
    },
    hears(name, handler) {
      handlers.hears[name] = handler;
    }
  };

  return { bot, handlers, state, called };
}

function createRepos(initialSettings) {
  const store = new Map();
  if (initialSettings) {
    for (const key of Object.keys(initialSettings)) store.set(key, initialSettings[key]);
  }
  const calls = [];
  const logs = [];

  const repos = {
    users: {
      async getById(userId) {
        calls.push({ name: 'users.getById', args: [userId] });
        return null;
      },
      async ensure(userId, profile) {
        calls.push({ name: 'users.ensure', args: [userId, profile] });
        return { id: userId, profile };
      }
    },
    bots: {
      async getById(botId) {
        calls.push({ name: 'bots.getById', args: [botId] });
        return null;
      },
      async assertOwner(botId, userId) {
        calls.push({ name: 'bots.assertOwner', args: [botId, userId] });
        const error = new Error('OwnershipError');
        error.name = 'OwnershipError';
        throw error;
      }
    },
    settings: {
      async get(key) {
        calls.push({ name: 'settings.get', args: [key] });
        return store.has(key) ? store.get(key) : null;
      },
      async set(key, value) {
        calls.push({ name: 'settings.set', args: [key, value] });
        store.set(key, value);
      }
    },
    logs: {
      async append(level, message) {
        calls.push({ name: 'logs.append', args: [level, message] });
        logs.push({ level, message });
      }
    }
  };

  return { repos, calls, store, logs };
}

function createRegisterCtx(options) {
  const opts = options || {};
  const logLines = [];
  const ctx = {
    instance: opts.instance || {
      id: 'inst_test_1',
      userId: 111111111,
      templateId: opts.templateId || 'test',
      dataDir: '/tmp/inst_test_1'
    },
    config: opts.config || {
      publicBaseUrl: 'https://example.invalid',
      limits: { maxUploadMb: 5, ratePerMinute: 20 }
    },
    repos: opts.repos,
    db: opts.db || {
      async get() {
        throw new Error('db.get must not be called by these templates');
      },
      async all() {
        throw new Error('db.all must not be called by these templates');
      },
      async run() {
        throw new Error('db.run must not be called by these templates');
      }
    },
    isAdmin: opts.isAdmin || (async () => false),
    logger: {
      info(message) {
        logLines.push({ level: 'info', message });
      },
      warn(message) {
        logLines.push({ level: 'warn', message });
      },
      error(message) {
        logLines.push({ level: 'error', message });
      }
    }
  };
  return { ctx, logLines };
}

function createUpdate(options) {
  const opts = options || {};
  const replies = [];
  const answers = [];
  const from = opts.from || { id: 222222222, is_bot: false, first_name: 'عضو' };
  const chat = opts.chat || { id: -1001234567890, type: 'supergroup', title: 'مجموعة اختبار' };
  const message = Object.assign(
    { message_id: 10, date: Math.floor(Date.now() / 1000), text: '/test', from, chat },
    opts.message || {}
  );
  const ctx = {
    from,
    chat,
    message,
    match: opts.match || '',
    reply: async (text, extra) => {
      replies.push({ text, extra });
      return { message_id: 900 + replies.length };
    },
    answerCbQuery: async (text) => {
      answers.push(text);
    }
  };
  return { ctx, replies, answers };
}

module.exports = {
  createMockBot,
  createRepos,
  createRegisterCtx,
  createUpdate
};
