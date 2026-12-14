'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const template = require('../../templates/files/index.js');
const { createMockBot, createRepos, createRegisterCtx, createUpdate } = require('./helpers/harness.js');

const CHAT = -1001234567890;
const USER = 222222222;
const OTHER = 333333333;

function setup(options) {
  const opts = options || {};
  const mock = createMockBot({ members: opts.members || {} });
  const repo = createRepos(opts.settings);
  const { ctx, logLines } = createRegisterCtx({
    repos: repo.repos,
    config: { publicBaseUrl: 'https://example.invalid', limits: { maxUploadMb: 5, ratePerMinute: 20 } },
    templateId: 'files'
  });
  template.register(mock.bot, ctx);
  return { mock, repo, ctx, logLines, handlers: mock.handlers };
}

function documentMessage(overrides) {
  return Object.assign(
    {
      message_id: 21,
      from: { id: USER, is_bot: false },
      document: {
        file_id: 'BQACAgQAAx0-test-document',
        file_unique_id: 'AgADunique1',
        file_name: 'تقرير.pdf',
        mime_type: 'application/pdf',
        file_size: 2048
      }
    },
    overrides || {}
  );
}

function privateChat(userId) {
  return { id: userId, type: 'private' };
}

test('القالب بيسجّل أوامر الملفات ومستقبلات الوسائط', () => {
  const { handlers } = setup();
  for (const name of ['files', 'file', 'send', 'fileid', 'forget', 'help']) {
    assert.equal(typeof handlers.command[name], 'function', 'الأمر ' + name + ' مش مسجّل');
  }
  for (const kind of ['document', 'photo', 'video', 'audio', 'voice']) {
    assert.equal(typeof handlers.on[kind], 'function', 'مستقبل ' + kind + ' مش مسجّل');
  }
});

test('تسجيل ملف بيحفظ البيانات الوصفية بمفتاح فيه المحادثة والمستخدم', async () => {
  const { handlers, repo } = setup();
  const { ctx, replies } = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: documentMessage()
  });
  await handlers.on.document(ctx);

  const sets = repo.calls.filter((call) => call.name === 'settings.set');
  assert.equal(sets.length, 1);
  assert.equal(sets[0].args.length, 2, 'settings.set لازم تاخد مفتاح وقيمة بس');
  assert.equal(sets[0].args[0], 'f:' + USER + ':' + USER);
  const stored = JSON.parse(sets[0].args[1]);
  assert.equal(stored.items.length, 1);
  assert.equal(stored.items[0].file_id, 'BQACAgQAAx0-test-document');
  assert.equal(stored.items[0].name, 'تقرير.pdf');
  assert.match(replies[0].text, /تم تسجيل الملف رقم 1/);
});

test('البوت مبيطلبش تنزيل الملف من تليجرام', async () => {
  const { handlers, mock } = setup();
  const { ctx } = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(ctx);
  assert.equal(mock.called('getFile').length, 0);
});

test('الصورة بتتسجل بأكبر حجم', async () => {
  const { handlers, repo } = setup();
  const { ctx } = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: {
      message_id: 30,
      photo: [
        { file_id: 'small', file_unique_id: 'u1', file_size: 100, width: 90, height: 90 },
        { file_id: 'large', file_unique_id: 'u2', file_size: 5000, width: 800, height: 800 }
      ]
    }
  });
  await handlers.on.photo(ctx);
  const stored = JSON.parse(repo.store.get('f:' + USER + ':' + USER));
  assert.equal(stored.items[0].file_id, 'large');
  assert.equal(stored.items[0].kind, 'photo');
});

test('ملف أكبر من حد الرفع بيترفض ومبيتسجلش', async () => {
  const { handlers, repo } = setup();
  const { ctx, replies } = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: documentMessage({
      document: {
        file_id: 'big-file',
        file_unique_id: 'u3',
        file_name: 'كبير.zip',
        mime_type: 'application/zip',
        file_size: 6 * 1024 * 1024
      }
    })
  });
  await handlers.on.document(ctx);
  assert.match(replies[0].text, /أكبر من حد الرفع/);
  assert.equal(repo.calls.filter((call) => call.name === 'settings.set').length, 0);
  assert.equal(repo.store.size, 0);
});

test('قائمة الملفات بتعرض ملفات صاحب الأمر بس', async () => {
  const { handlers } = setup();
  const mine = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(mine.ctx);

  const otherUpload = createUpdate({
    from: { id: OTHER },
    chat: privateChat(USER),
    message: documentMessage({ from: { id: OTHER }, document: { file_id: 'other-file', file_name: 'تاني.pdf', file_size: 10 } })
  });
  await handlers.on.document(otherUpload.ctx);

  const list = createUpdate({ from: { id: USER }, chat: privateChat(USER) });
  await handlers.command.files(list.ctx);
  assert.match(list.replies[0].text, /تقرير\.pdf/);
  assert.ok(!/تاني\.pdf/.test(list.replies[0].text), 'مينفعش يعرض ملفات مستخدم تاني');
});

test('عرض تفاصيل ملف بيعرض file_id', async () => {
  const { handlers } = setup();
  const upload = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(upload.ctx);
  const show = createUpdate({ from: { id: USER }, chat: privateChat(USER), match: '1' });
  await handlers.command.file(show.ctx);
  assert.match(show.replies[0].text, /BQACAgQAAx0-test-document/);
  assert.match(show.replies[0].text, /AgADunique1/);
});

test('رقم غير موجود بيرجع رسالة وضوح', async () => {
  const { handlers } = setup();
  const show = createUpdate({ from: { id: USER }, chat: privateChat(USER), match: '99' });
  await handlers.command.file(show.ctx);
  assert.match(show.replies[0].text, /مفيش ملف بالرقم ده/);
});

test('إعادة الإرسال بتستخدم file_id من غير رفع جديد', async () => {
  const { handlers, mock } = setup();
  const upload = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(upload.ctx);
  const send = createUpdate({ from: { id: USER }, chat: privateChat(USER), match: '1' });
  await handlers.command.send(send.ctx);
  const calls = mock.called('sendDocument');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], USER);
  assert.equal(calls[0].args[1], 'BQACAgQAAx0-test-document');
  assert.match(send.replies[0].text, /تم إعادة إرسال/);
});

test('إعادة إرسال صورة بتستخدم sendPhoto', async () => {
  const { handlers, mock } = setup();
  const upload = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: { message_id: 31, photo: [{ file_id: 'photo-1', file_unique_id: 'p1', file_size: 900, width: 100, height: 100 }] }
  });
  await handlers.on.photo(upload.ctx);
  const send = createUpdate({ from: { id: USER }, chat: privateChat(USER), match: '1' });
  await handlers.command.send(send.ctx);
  assert.equal(mock.called('sendPhoto').length, 1);
});

test('fileid على ملف حد تاني بيترفض', async () => {
  const { handlers } = setup();
  const { ctx, replies } = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: { reply_to_message: { message_id: 40, from: { id: OTHER }, document: { file_id: 'secret-id', file_name: 'x.pdf' } } }
  });
  await handlers.command.fileid(ctx);
  assert.match(replies[0].text, /ملفاتك انت بس/);
  assert.ok(!/secret-id/.test(replies[0].text));
});

test('fileid على ملف المستخدم نفسه بيعرض المعرّفات', async () => {
  const { handlers } = setup();
  const { ctx, replies } = createUpdate({
    from: { id: USER },
    chat: privateChat(USER),
    message: { reply_to_message: { message_id: 41, from: { id: USER }, document: { file_id: 'my-file-id', file_unique_id: 'my-unique', file_name: 'x.pdf' } } }
  });
  await handlers.command.fileid(ctx);
  assert.match(replies[0].text, /my-file-id/);
});

test('حذف ملف من السجل', async () => {
  const { handlers, repo } = setup();
  const upload = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(upload.ctx);
  const forget = createUpdate({ from: { id: USER }, chat: privateChat(USER), match: '1' });
  await handlers.command.forget(forget.ctx);
  const stored = JSON.parse(repo.store.get('f:' + USER + ':' + USER));
  assert.equal(stored.items.length, 0);
  assert.match(forget.replies[0].text, /تم حذف الملف رقم 1/);
});

test('السجل بيتحدد بـ100 عنصر وبيحتفظ بالأحدث', async () => {
  const { handlers, repo } = setup();
  for (let i = 0; i < 105; i += 1) {
    const upload = createUpdate({
      from: { id: USER },
      chat: privateChat(USER),
      message: documentMessage({
        message_id: 100 + i,
        document: { file_id: 'file-' + i, file_unique_id: 'u' + i, file_name: 'f' + i + '.bin', file_size: 10 }
      })
    });
    await handlers.on.document(upload.ctx);
  }
  const stored = JSON.parse(repo.store.get('f:' + USER + ':' + USER));
  assert.equal(stored.items.length, 100);
  assert.equal(stored.items[stored.items.length - 1].file_id, 'file-104');
  assert.equal(stored.items[0].file_id, 'file-5');
});

test('سجل تالف مبيوقفش البوت', async () => {
  const { handlers, repo } = setup({ settings: { ['f:' + USER + ':' + USER]: 'not-json' } });
  const upload = createUpdate({ from: { id: USER }, chat: privateChat(USER), message: documentMessage() });
  await handlers.on.document(upload.ctx);
  const stored = JSON.parse(repo.store.get('f:' + USER + ':' + USER));
  assert.equal(stored.items.length, 1);
});

test('في المجموعة مفيش رد على كل ملف', async () => {
  const { handlers } = setup();
  const upload = createUpdate({
    from: { id: USER },
    chat: { id: CHAT, type: 'supergroup' },
    message: documentMessage()
  });
  await handlers.on.document(upload.ctx);
  assert.equal(upload.replies.length, 0);
});
