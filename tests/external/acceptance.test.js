'use strict';

/**
 * حالات القبول اللي بعتها فريق الدمج، مطبقة على التلات قوالب.
 *
 * ملاحظة مهمة: أي حالة بتخص مسار مالك بوت أو تحميل migrations أو فرض عزل
 * على السيرفر هي مسؤولية المنصة، مش ميزة في القوالب دي. الاختبارات هنا
 * بتأكد إن القوالب مبتحاولش تعمل الحاجات دي بنفسها، وبتستخدم منصة وهمية
 * للتحقق من شكل التعاقد بس — مش دليل على سلوك محمّل المنصة الحقيقي.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMockBot, createRepos, createRegisterCtx, createUpdate } = require('./helpers/harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
const MODULES = [
  { id: 'group-admin', file: path.join(ROOT, 'templates', 'group-admin', 'index.js') },
  { id: 'files', file: path.join(ROOT, 'templates', 'files', 'index.js') },
  { id: 'multitools', file: path.join(ROOT, 'templates', 'multitools', 'index.js') }
];

const GROUP = -1001234567890;
const OWNER = 111111111;
const USER_A = 222222222;
const USER_B = 333333333;

const META_ALLOWLIST = new Set([
  'n',
  'kind',
  'file_id',
  'file_unique_id',
  'name',
  'mime_type',
  'size',
  'width',
  'height',
  'duration',
  'message_id',
  'from_id',
  'at'
]);

function register(templateId, options) {
  const opts = options || {};
  const template = require(MODULES.find((item) => item.id === templateId).file);
  const mock = createMockBot({ members: opts.members, failOn: opts.failOn });
  const repo = createRepos(opts.settings);
  const { ctx, logLines } = createRegisterCtx({
    repos: repo.repos,
    config: opts.config || { publicBaseUrl: 'https://example.invalid', limits: { maxUploadMb: 5, ratePerMinute: 20 } },
    isAdmin: opts.isAdmin,
    templateId
  });
  template.register(mock.bot, ctx);
  return { template, mock, repo, logLines, handlers: mock.handlers };
}

function documentMessage(userId, overrides) {
  return Object.assign(
    {
      message_id: 21,
      from: { id: userId, is_bot: false },
      document: {
        file_id: 'doc-' + userId,
        file_unique_id: 'unique-' + userId,
        file_name: 'file-' + userId + '.pdf',
        mime_type: 'application/pdf',
        file_size: 1024
      }
    },
    overrides || {}
  );
}

// 1) مسار المالك: القوالب مفيهاش owner actions، فمفيش assertOwner ولا كتابة.
test('مفيش owner-action في القوالب: assertOwner مش بيتنادى ولا كتابة بتحصل من عضو عادي', async () => {
  const results = [];
  for (const module of MODULES) {
    const { mock, repo, handlers } = register(module.id, { members: {} });
    for (const name of Object.keys(handlers.command)) {
      const update = createUpdate({ from: { id: USER_A }, chat: { id: GROUP, type: 'supergroup' }, match: '1' });
      await handlers.command[name](update.ctx);
    }
    for (const kind of Object.keys(handlers.on)) {
      const update = createUpdate({
        from: { id: USER_A },
        chat: { id: GROUP, type: 'supergroup' },
        message: documentMessage(USER_A)
      });
      await handlers.on[kind](update.ctx);
    }
    results.push({
      id: module.id,
      assertOwner: repo.calls.filter((call) => call.name === 'bots.assertOwner').length,
      writes: repo.calls.filter((call) => call.name === 'settings.set').length,
      registered: Object.keys(handlers.command).length + Object.keys(handlers.on).length,
      telegramWrites: mock.state.telegramCalls.filter((call) => /ban|restrict|pin|delete|send/.test(call.name)).length
    });
  }
  for (const result of results) {
    assert.ok(result.registered > 0, result.id + ': مفيش handlers');
    assert.equal(result.assertOwner, 0, result.id + ': القالب مش المفروض ينادي assertOwner');
  }
  const groupAdmin = results.find((result) => result.id === 'group-admin');
  assert.equal(groupAdmin.writes, 0, 'عضو عادي مينفعش يكتب أي إعدادات');
  assert.equal(groupAdmin.telegramWrites, 0, 'عضو عادي مينفعش ينفذ إجراء إشراف');
  const multitools = results.find((result) => result.id === 'multitools');
  assert.equal(multitools.writes, 0, 'multitools مفيش فيه أي تخزين');
});

// 2) مستخدم A ميقدرش يوصل لسجلات B في نفس المحادثة.
test('مستخدم A ميقدرش يسترجع سجلات B في نفس المجموعة', async () => {
  const { handlers, repo } = register('files');
  const chat = { id: GROUP, type: 'supergroup' };

  const uploadA = createUpdate({ from: { id: USER_A }, chat, message: documentMessage(USER_A) });
  await handlers.on.document(uploadA.ctx);
  const uploadB = createUpdate({ from: { id: USER_B }, chat, message: documentMessage(USER_B) });
  await handlers.on.document(uploadB.ctx);

  assert.ok(repo.store.has('f:' + GROUP + ':' + USER_A));
  assert.ok(repo.store.has('f:' + GROUP + ':' + USER_B));

  const listA = createUpdate({ from: { id: USER_A }, chat });
  await handlers.command.files(listA.ctx);
  assert.match(listA.replies[0].text, /file-222222222\.pdf/);
  assert.ok(!/file-333333333\.pdf/.test(listA.replies[0].text), 'A شاف ملف B');

  const showA = createUpdate({ from: { id: USER_A }, chat, match: '1' });
  await handlers.command.file(showA.ctx);
  assert.match(showA.replies[0].text, /doc-222222222/);
  assert.ok(!/doc-333333333/.test(showA.replies[0].text), 'A شاف معرّف ملف B');

  const beforeSend = repo.calls.length;
  const sendA = createUpdate({ from: { id: USER_A }, chat, match: '1' });
  await handlers.command.send(sendA.ctx);
  const sendKeys = repo.calls
    .slice(beforeSend)
    .filter((call) => call.name === 'settings.get' || call.name === 'settings.set')
    .map((call) => call.args[0]);
  assert.ok(sendKeys.length > 0);
  for (const key of sendKeys) assert.ok(key.endsWith(':' + USER_A), 'قراءة من سجل مستخدم تاني: ' + key);
});

// 3) رفض صلاحية الأدمن من السيرفر حتى مع النداء المباشر للhandler.
test('رفض صلاحية الأدمن من السيرفر بيمنع التنفيذ حتى مع النداء المباشر', async () => {
  const { handlers, mock } = register('group-admin', {
    members: { [USER_A]: 'member' },
    isAdmin: async () => false
  });
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    message: { message_id: 30, reply_to_message: { message_id: 29, from: { id: USER_B } } }
  });
  await handlers.command.ban(update.ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(update.replies[0].text, /للمشرفين/);
});

test('لو فحص ADMIN_ID نفسه فشل، القالب بيرفض من غير ما يرمي استثناء', async () => {
  const { handlers, mock } = register('group-admin', {
    members: { [USER_A]: 'member' },
    isAdmin: async () => {
      throw new Error('admin lookup failed');
    }
  });
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    message: { message_id: 31, reply_to_message: { message_id: 30, from: { id: USER_B } } }
  });
  await handlers.command.ban(update.ctx);
  assert.equal(mock.called('banChatMember').length, 0);
  assert.match(update.replies[0].text, /للمشرفين/);
});

test('دور المنصة (ADMIN_ID) مش بيتجاوز صلاحية المجموعة', async () => {
  const { handlers, mock } = register('group-admin', {
    members: { [OWNER]: 'member' },
    isAdmin: async (userId) => userId === OWNER
  });
  const update = createUpdate({
    from: { id: OWNER },
    chat: { id: GROUP, type: 'supergroup' },
    message: { message_id: 32, reply_to_message: { message_id: 31, from: { id: USER_B } } }
  });
  await handlers.command.ban(update.ctx);
  assert.equal(mock.called('banChatMember').length, 0, 'ADMIN_ID مينفعش يمنح صلاحية حظر');
  assert.match(update.replies[0].text, /للمشرفين/);
});

test('مشرف تليجرام من غير الصلاحية المطلوبة بيترفض ومبيدّعيش نجاح', async () => {
  const { handlers, mock } = register('group-admin', {
    members: {
      [USER_A]: { status: 'administrator', can_restrict_members: false, can_pin_messages: true }
    }
  });
  const mute = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    match: '15',
    message: { message_id: 33, reply_to_message: { message_id: 32, from: { id: USER_B } } }
  });
  await handlers.command.mute(mute.ctx);
  assert.equal(mock.called('restrictChatMember').length, 0);
  assert.match(mute.replies[0].text, /صلاحية/);
  assert.ok(!/تم كتم/.test(mute.replies[0].text));

  const del = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    message: { message_id: 34, reply_to_message: { message_id: 33, from: { id: USER_B } } }
  });
  await handlers.command.del(del.ctx);
  assert.equal(mock.called('deleteMessage').length, 0);
  assert.match(del.replies[0].text, /حذف الرسائل/);
});

// 4) رد حد الاستخدام بالعربي ومن غير استثناء غير متعامل معه.
test('رد حد الاستخدام بالعربي ومن غير استثناء غير متعامل معه', async () => {
  const { handlers } = register('multitools', {
    config: { publicBaseUrl: 'https://example.invalid', limits: { maxUploadMb: 5, ratePerMinute: 1 } }
  });
  const first = createUpdate({ from: { id: USER_A }, chat: { id: GROUP, type: 'supergroup' } });
  await handlers.command.id(first.ctx);
  const second = createUpdate({ from: { id: USER_A }, chat: { id: GROUP, type: 'supergroup' } });
  await handlers.command.id(second.ctx);
  assert.equal(second.replies.length, 1);
  assert.match(second.replies[0].text, /[\u0600-\u06FF]/, 'الرد لازم يكون عربي');
  assert.match(second.replies[0].text, /كتير في الدقيقة/);

  const failing = createUpdate({ from: { id: USER_A }, chat: { id: GROUP, type: 'supergroup' } });
  failing.ctx.reply = async () => {
    throw new Error('reply failed');
  };
  await assert.doesNotReject(() => handlers.command.id(failing.ctx));
});

// 5) migrations: القوالب مفيهاش SQL، ومحاكاة المنصة متكررش سجلات الإصدارات.
function createMockMigrationRunner() {
  const versionRows = [];
  const executed = [];
  function applyModule(module, instanceId) {
    const migrations = Array.isArray(module.migrations) ? module.migrations.slice() : [];
    migrations.sort((a, b) => a.version - b.version);
    for (const migration of migrations) {
      const exists = versionRows.some(
        (row) => row.instanceId === instanceId && row.templateId === module.id && row.version === migration.version
      );
      if (exists) continue;
      migration.up();
      executed.push(migration.id);
      versionRows.push({ instanceId, templateId: module.id, version: migration.version });
    }
  }
  return { applyModule, versionRows, executed };
}

test('migrations مصفوفة فاضية في كل قالب، فتطبيقها مرتين مش بيسجل ولا إصدار', () => {
  const runner = createMockMigrationRunner();
  for (const module of MODULES) {
    const template = require(module.file);
    assert.ok(Array.isArray(template.migrations), module.id + ': migrations لازم تكون مصفوفة');
    assert.equal(template.migrations.length, 0, module.id + ': مفيش migrations متوقعة');
    runner.applyModule(template, 'inst_test_1');
    runner.applyModule(template, 'inst_test_1');
  }
  assert.equal(runner.executed.length, 0);
  assert.equal(runner.versionRows.length, 0);
});

test('محاكاة سجلات الإصدارات متكررش نفس الـmigration (تعاقد المنصة الوهمي مش المحمّل الحقيقي)', () => {
  const runner = createMockMigrationRunner();
  let ups = 0;
  const fakeModule = {
    id: 'group-admin',
    migrations: [
      { id: 'group-admin-001', version: 1, up() { ups += 1; } },
      { id: 'group-admin-002', version: 2, up() { ups += 1; } }
    ]
  };
  runner.applyModule(fakeModule, 'inst_test_1');
  runner.applyModule(fakeModule, 'inst_test_1');
  assert.equal(ups, 2, 'كل migration لازم تتنفذ مرة واحدة');
  assert.equal(runner.versionRows.length, 2, 'مفيش سجلات إصدار مكررة');
  assert.deepEqual(runner.executed, ['group-admin-001', 'group-admin-002']);
});

// 6) group-admin بيرفض من غير ما يدّعي نجاح لما البوت مش عنده الصلاحية.
test('كتم بيفشل من تليجرام بيرد بخطأ وميدّعيش النجاح', async () => {
  const { handlers } = register('group-admin', {
    members: { [USER_A]: 'creator', [USER_B]: 'member' },
    failOn: { restrictChatMember: new Error('Bad Request: not enough rights to restrict') }
  });
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    match: '30',
    message: { message_id: 40, reply_to_message: { message_id: 39, from: { id: USER_B } } }
  });
  await handlers.command.mute(update.ctx);
  assert.equal(update.replies.length, 1);
  assert.ok(!/تم كتم/.test(update.replies[0].text), 'مينفعش يدّعي إن الكتم نجح');
  assert.match(update.replies[0].text, /حصل خطأ/);
});

test('تثبيت بيفشل من تليجرام بيرد بخطأ وميدّعيش النجاح', async () => {
  const { handlers } = register('group-admin', {
    members: { [USER_A]: { status: 'administrator', can_pin_messages: true } },
    failOn: { pinChatMessage: new Error('Bad Request: not enough rights to pin') }
  });
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: GROUP, type: 'supergroup' },
    message: { message_id: 41, reply_to_message: { message_id: 40, from: { id: USER_B } } }
  });
  await handlers.command.pin(update.ctx);
  assert.ok(!/تم تثبيت/.test(update.replies[0].text));
  assert.match(update.replies[0].text, /حصل خطأ/);
});

// 7) files بيرفض الأكبر من الحد، وبيسجل بيانات مسموحة بس.
test('files بيرفض الملف الأكبر من الحد ومبيسجلش أي حاجة', async () => {
  const { handlers, repo } = register('files');
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: USER_A, type: 'private' },
    message: documentMessage(USER_A, {
      document: { file_id: 'too-big', file_name: 'big.zip', mime_type: 'application/zip', file_size: 6 * 1024 * 1024 }
    })
  });
  await handlers.on.document(update.ctx);
  assert.match(update.replies[0].text, /أكبر من حد الرفع/);
  assert.equal(repo.calls.filter((call) => call.name === 'settings.set').length, 0);
  assert.equal(repo.store.size, 0);
});

test('files بيسجل معرّف تليجرام وبيانات وصفية مسموحة بس، من غير تنزيل أو استخراج', async () => {
  const { handlers, repo, mock } = register('files');
  const update = createUpdate({
    from: { id: USER_A },
    chat: { id: USER_A, type: 'private' },
    message: documentMessage(USER_A)
  });
  await handlers.on.document(update.ctx);

  const sets = repo.calls.filter((call) => call.name === 'settings.set');
  assert.equal(sets.length, 1);
  const entry = JSON.parse(sets[0].args[1]).items[0];
  assert.equal(entry.file_id, 'doc-222222222');
  for (const key of Object.keys(entry)) {
    assert.ok(META_ALLOWLIST.has(key), 'حقل غير مسموح في السجل: ' + key);
  }
  assert.equal(entry.content, undefined);
  assert.equal(entry.path, undefined);
  assert.equal(mock.called('getFile').length, 0, 'ممنوع تنزيل الملف');
});

test('كل callbacks الملفات بتشتغل على سجل صاحب الرسالة بس', async () => {
  const { handlers, repo } = register('files');
  const chat = { id: GROUP, type: 'supergroup' };

  const uploadB = createUpdate({ from: { id: USER_B }, chat, message: documentMessage(USER_B) });
  await handlers.on.document(uploadB.ctx);
  const bSnapshot = JSON.parse(repo.store.get('f:' + GROUP + ':' + USER_B));

  for (const kind of Object.keys(handlers.on)) {
    const before = repo.calls.length;
    const update = createUpdate({
      from: { id: USER_A },
      chat,
      message: documentMessage(USER_A, {
        message_id: 60,
        document: { file_id: 'doc-a-' + kind, file_unique_id: 'ua-' + kind, file_name: 'a-' + kind + '.bin', file_size: 10 }
      })
    });
    await handlers.on[kind](update.ctx);
    const keys = repo.calls
      .slice(before)
      .filter((call) => call.name === 'settings.get' || call.name === 'settings.set')
      .map((call) => call.args[0]);
    for (const key of keys) assert.ok(key.endsWith(':' + USER_A), kind + ': قراءة من سجل مستخدم تاني');
  }

  assert.deepEqual(JSON.parse(repo.store.get('f:' + GROUP + ':' + USER_B)), bSnapshot, 'سجل B اتغيّر');
  const listA = createUpdate({ from: { id: USER_A }, chat });
  await handlers.command.files(listA.ctx);
  assert.ok(!/file-333333333\.pdf/.test(listA.replies[0].text));
});

test('files مش بيعمل أي استخراج أو تشغيل لمحتوى', () => {
  const source = fs.readFileSync(path.join(ROOT, 'templates', 'files', 'index.js'), 'utf8');
  assert.ok(!/unzip|extract|readFile|createReadStream|spawn|exec\(/.test(source));
  assert.ok(!/getFile/.test(source));
});

// 8) multitools بترجع نتايج حقيقية.
test('multitools بترجع نتايج حقيقية مش أزرار فاضية', async () => {
  const { handlers } = register('multitools');
  const chat = { id: GROUP, type: 'supergroup' };

  const calc = createUpdate({ from: { id: USER_A }, chat, match: '12*12' });
  await handlers.command.calc(calc.ctx);
  assert.equal(calc.replies[0].text, '12*12 = 144');

  const hash = createUpdate({ from: { id: USER_A }, chat, match: 'abc' });
  await handlers.command.hash(hash.ctx);
  assert.match(hash.replies[0].text, /ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/);

  const encoded = createUpdate({ from: { id: USER_A }, chat, match: 'enc SHADOW' });
  await handlers.command.b64(encoded.ctx);
  assert.equal(encoded.replies[0].text, Buffer.from('SHADOW', 'utf8').toString('base64'));

  const uuid = createUpdate({ from: { id: USER_A }, chat });
  await handlers.command.uuid(uuid.ctx);
  assert.match(uuid.replies[0].text, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  const time = createUpdate({ from: { id: USER_A }, chat });
  await handlers.command.time(time.ctx);
  assert.match(time.replies[0].text, /UTC:/);
});
