'use strict';

/**
 * توافق مع الـfixture اللي بعته فريق الدمج: نفس شكل instance/config/users/logger،
 * ونفس فكرة البوت الوهمي اللي بيسجّل command/on/action/hears، وctx للرسالة فيه
 * from.id وchat.id وreply وanswerCbQuery، وstubs لـrepos وdb مربوطة بالنسخة.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const templates = {
  'group-admin': require('../../templates/group-admin/index.js'),
  files: require('../../templates/files/index.js'),
  multitools: require('../../templates/multitools/index.js')
};

function peerFixture(templateId) {
  return {
    instance: { id: 'inst_test_1', userId: 111111111, templateId, dataDir: '/tmp/inst_test_1' },
    config: { publicBaseUrl: 'https://example.invalid', limits: { maxUploadMb: 5, ratePerMinute: 20 } },
    users: [
      { id: 111111111, first_name: 'المالك', username: 'owner_test' },
      { id: 222222222, first_name: 'عضو', username: 'member_test' }
    ],
    logger: { info() {}, warn() {}, error() {} }
  };
}

function mockBot(members) {
  const handlers = { command: {}, on: {}, action: {}, hears: {} };
  const calls = [];
  const telegram = {
    async getChatMember(chatId, userId) {
      calls.push(['getChatMember', chatId, userId]);
      return { status: (members && members[String(userId)]) || 'member' };
    },
    async banChatMember(chatId, userId) {
      calls.push(['banChatMember', chatId, userId]);
    },
    async unbanChatMember(chatId, userId) {
      calls.push(['unbanChatMember', chatId, userId]);
    },
    async restrictChatMember(chatId, userId, permissions, extra) {
      calls.push(['restrictChatMember', chatId, userId, permissions, extra]);
    },
    async pinChatMessage(chatId, messageId) {
      calls.push(['pinChatMessage', chatId, messageId]);
    },
    async unpinChatMessage(chatId, messageId) {
      calls.push(['unpinChatMessage', chatId, messageId]);
    },
    async deleteMessage(chatId, messageId) {
      calls.push(['deleteMessage', chatId, messageId]);
    },
    async sendDocument(chatId, document) {
      calls.push(['sendDocument', chatId, document]);
    },
    async sendPhoto(chatId, photo) {
      calls.push(['sendPhoto', chatId, photo]);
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
  return { bot, handlers, calls };
}

function stubRepos() {
  const store = new Map();
  const calls = [];
  return {
    store,
    calls,
    repos: {
      users: {
        async getById(userId) {
          calls.push(['users.getById', userId]);
          return null;
        },
        async ensure(userId, profile) {
          calls.push(['users.ensure', userId, profile]);
          return { id: userId, profile };
        }
      },
      bots: {
        async getById(botId) {
          calls.push(['bots.getById', botId]);
          return null;
        },
        async assertOwner(botId, userId) {
          calls.push(['bots.assertOwner', botId, userId]);
        }
      },
      settings: {
        async get(key) {
          calls.push(['settings.get', key]);
          return store.has(key) ? store.get(key) : null;
        },
        async set(key, value) {
          calls.push(['settings.set', key, value]);
          store.set(key, value);
        }
      },
      logs: {
        async append(level, message) {
          calls.push(['logs.append', level, message]);
        }
      }
    }
  };
}

function register(templateId, options) {
  const opts = options || {};
  const fixture = peerFixture(templateId);
  const mock = mockBot(opts.members);
  const stub = stubRepos();
  const ctx = {
    instance: fixture.instance,
    config: fixture.config,
    logger: fixture.logger,
    repos: stub.repos,
    db: {
      async get() {
        throw new Error('db.get مش مستخدم في القوالب دي');
      },
      async all() {
        throw new Error('db.all مش مستخدم في القوالب دي');
      },
      async run() {
        throw new Error('db.run مش مستخدم في القوالب دي');
      }
    },
    isAdmin: opts.isAdmin || (async () => false)
  };
  templates[templateId].register(mock.bot, ctx);
  return { mock, stub, ctx };
}

function messageCtx(overrides) {
  const opts = overrides || {};
  const replies = [];
  const ctx = {
    from: opts.from || { id: 222222222, first_name: 'عضو' },
    chat: opts.chat || { id: -1001234567890, type: 'supergroup' },
    message: opts.message || { message_id: 5 },
    match: opts.match || '',
    reply: async (text) => {
      replies.push(text);
    },
    answerCbQuery: async () => {}
  };
  return { ctx, replies };
}

test('التلات قوالب بتتسجل بالـfixture بتاع فريق الدمج', () => {
  for (const id of Object.keys(templates)) {
    const { mock } = register(id);
    const count = Object.keys(mock.handlers.command).length + Object.keys(mock.handlers.on).length;
    assert.ok(count > 0, id + ': مفيش handlers');
  }
});

test('group-admin بيشتغل على شكل الـfixture', async () => {
  const { mock, stub } = register('group-admin', { members: { '111111111': 'creator' } });
  const { ctx, replies } = messageCtx({
    from: { id: 111111111, first_name: 'المالك' },
    message: { message_id: 6, reply_to_message: { message_id: 4, from: { id: 222222222 } } }
  });
  await mock.handlers.command.ban(ctx);
  assert.equal(mock.calls.filter((call) => call[0] === 'banChatMember').length, 1);
  assert.match(replies[0], /تم حظر/);
  assert.ok(stub.calls.every((call) => call[0] !== 'settings.get' || call.length === 2));
});

test('files بيسجل بمفاتيح مربوطة بالنسخة والمستخدم', async () => {
  const { mock, stub } = register('files');
  const { ctx, replies } = messageCtx({
    from: { id: 222222222 },
    chat: { id: 222222222, type: 'private' },
    message: { message_id: 7, document: { file_id: 'fixture-file', file_name: 'fixture.pdf', file_size: 100 } }
  });
  await mock.handlers.on.document(ctx);
  assert.equal(stub.store.size, 1);
  assert.ok(stub.store.has('f:222222222:222222222'));
  assert.match(replies[0], /تم تسجيل الملف/);
});

test('multitools بيشتغل من غير أي تخزين', async () => {
  const { mock, stub } = register('multitools');
  const { ctx, replies } = messageCtx({ match: '6*7' });
  await mock.handlers.command.calc(ctx);
  assert.equal(replies[0], '6*7 = 42');
  assert.equal(stub.calls.length, 0);
});
