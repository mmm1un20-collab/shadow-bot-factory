'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const template = require('../../templates/multitools/index.js');
const { createMockBot, createRepos, createRegisterCtx, createUpdate } = require('./helpers/harness.js');

const USER = 222222222;
const CHAT = -1001234567890;

function setup(options) {
  const opts = options || {};
  const mock = createMockBot();
  const repo = createRepos();
  const { ctx, logLines } = createRegisterCtx({
    repos: repo.repos,
    config: {
      publicBaseUrl: 'https://example.invalid',
      limits: { maxUploadMb: 5, ratePerMinute: opts.ratePerMinute || 20 }
    },
    templateId: 'multitools'
  });
  template.register(mock.bot, ctx);
  return { mock, repo, ctx, logLines, handlers: mock.handlers };
}

function run(handlers, name, options) {
  const update = createUpdate(Object.assign({ from: { id: USER }, chat: { id: CHAT, type: 'supergroup' } }, options || {}));
  return handlers.command[name](update.ctx).then(() => update);
}

test('القالب بيسجّل الأدوات', () => {
  const { handlers } = setup();
  for (const name of ['id', 'time', 'calc', 'hash', 'b64', 'uuid', 'help']) {
    assert.equal(typeof handlers.command[name], 'function', 'الأمر ' + name + ' مش مسجّل');
  }
});

test('الحاسبة بتحسب أولويات العمليات', async () => {
  const { handlers } = setup();
  const cases = [
    ['2+3*4', '14'],
    ['(1+2)^3', '27'],
    ['-5+2', '-3'],
    ['10%3', '1'],
    ['2^3^2', '512'],
    ['7.5/2.5', '3'],
    ['((4))', '4']
  ];
  for (const [expression, expected] of cases) {
    const update = await run(handlers, 'calc', { match: expression });
    assert.equal(update.replies[0].text, expression + ' = ' + expected);
  }
});

test('الحاسبة بترفض القسمة على صفر والناتج الكبير', async () => {
  const { handlers } = setup();
  const zero = await run(handlers, 'calc', { match: '1/0' });
  assert.match(zero.replies[0].text, /القسمة على صفر/);
  const big = await run(handlers, 'calc', { match: '999999^100' });
  assert.match(big.replies[0].text, /كبير أوي/);
});

test('الحاسبة بترفض أي كود أو رموز مش مدعومة', async () => {
  const { handlers } = setup();
  for (const expression of ['alert(1)', 'process.exit()', 'require("fs")', '2+abc', '1..2', '3*(2+1']) {
    const update = await run(handlers, 'calc', { match: expression });
    assert.equal(update.replies.length, 1);
    assert.ok(!/=/.test(update.replies[0].text), 'مينفعش يرجع نتيجة لـ' + expression);
  }
});

test('الحاسبة بترفض التعبير الطويل', async () => {
  const { handlers } = setup();
  const update = await run(handlers, 'calc', { match: '1+'.repeat(80) + '1' });
  assert.match(update.replies[0].text, /طويلة أوي/);
});

test('/id بيعرض آيدي المستخدم والمحادثة', async () => {
  const { handlers } = setup();
  const update = await run(handlers, 'id');
  assert.match(update.replies[0].text, new RegExp(String(USER)));
  assert.match(update.replies[0].text, new RegExp(String(CHAT)));
});

test('/time بيرجع وقت لمنطقة افتراضية ويرفض منطقة غلط', async () => {
  const { handlers } = setup();
  const ok = await run(handlers, 'time');
  assert.match(ok.replies[0].text, /Africa\/Cairo/);
  assert.match(ok.replies[0].text, /UTC:/);
  const bad = await run(handlers, 'time', { match: 'Bad/Zone' });
  assert.match(bad.replies[0].text, /مش معروفة/);
});

test('/hash بيرجع SHA-256 صح', async () => {
  const { handlers } = setup();
  const update = await run(handlers, 'hash', { match: 'abc' });
  assert.match(update.replies[0].text, /ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/);
});

test('/hash بيرفض النص الفاضي', async () => {
  const { handlers } = setup();
  const update = await run(handlers, 'hash', { match: '   ' });
  assert.match(update.replies[0].text, /اكتب النص/);
});

test('/b64 بيرمّز ويفك بشكل صحيح', async () => {
  const { handlers } = setup();
  const encoded = await run(handlers, 'b64', { match: 'enc مرحبا' });
  const base64 = encoded.replies[0].text;
  assert.equal(base64, Buffer.from('مرحبا', 'utf8').toString('base64'));
  const decoded = await run(handlers, 'b64', { match: 'dec ' + base64 });
  assert.equal(decoded.replies[0].text, 'مرحبا');
});

test('/b64 بيرفض المدخلات الغلط', async () => {
  const { handlers } = setup();
  const wrongMode = await run(handlers, 'b64', { match: 'hello' });
  assert.match(wrongMode.replies[0].text, /enc/);
  const invalid = await run(handlers, 'b64', { match: 'dec %%%' });
  assert.match(invalid.replies[0].text, /مش Base64/);
});

test('/uuid بيرجع UUID صالح', async () => {
  const { handlers } = setup();
  const update = await run(handlers, 'uuid');
  assert.match(update.replies[0].text, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('حد الاستخدام في الدقيقة بيتطبق', async () => {
  const { handlers } = setup({ ratePerMinute: 2 });
  await run(handlers, 'id');
  await run(handlers, 'id');
  const third = await run(handlers, 'id');
  assert.match(third.replies[0].text, /كتير في الدقيقة/);
  const fourth = await run(handlers, 'id');
  assert.equal(fourth.replies.length, 0, 'تنبيه الحد ميتكررش مع كل رسالة');
});

test('الحد منفصل لكل مستخدم', async () => {
  const { handlers } = setup({ ratePerMinute: 1 });
  await run(handlers, 'id', { from: { id: USER } });
  const other = await run(handlers, 'id', { from: { id: 444444444 } });
  assert.equal(other.replies.length, 1);
  assert.ok(!/كتير في الدقيقة/.test(other.replies[0].text));
});
