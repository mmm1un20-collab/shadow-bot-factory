'use strict';
/**
 * اختبار أدوات الاختبار نفسها: عقد ctx والبوت الوهمي.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createTestContext } = require('./harness/context');
const { createFakeBot, createFakeCtx } = require('./harness/bot');
const fixtures = require('./harness/fixtures');
const { OwnershipError } = require('../utils/errors');

test('createTestContext يعطي db و repos مربوطة بالنسخة', (t) => {
  const ctx = createTestContext();
  t.after(() => ctx.__cleanup());
  assert.equal(ctx.instance.id, fixtures.INSTANCE.id);
  ctx.db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
  ctx.db.run('INSERT INTO t (name) VALUES (?)', 'أحمد');
  assert.equal(ctx.db.get('SELECT name FROM t WHERE id = ?', 1).name, 'أحمد');
  assert.equal(ctx.db.all('SELECT * FROM t').length, 1);

  ctx.repos.settings.set('k', 'v');
  assert.equal(ctx.repos.settings.get('k'), 'v');
  ctx.store.set('items', 'a', { x: 1 });
  assert.deepEqual(ctx.store.get('items', 'a'), { x: 1 });

  assert.throws(() => ctx.repos.users.getById(999), OwnershipError);
  assert.throws(() => ctx.repos.bots.getById(999), OwnershipError);
  assert.throws(() => ctx.repos.bots.assertOwner('100000002'), OwnershipError);
  assert.equal(ctx.repos.bots.assertOwner('100000001'), true);
});

test('createFakeBot يسجّل الأوامر والأزرار ويستدعيها', async (t) => {
  const ctx = createTestContext();
  t.after(() => ctx.__cleanup());
  const bot = createFakeBot();
  bot.command('start', async (c) => c.reply('أهلاً'));
  bot.action(/^x:/, async (c) => c.answerCbQuery('تم'));
  bot.on('text', async (c) => c.reply('نص'));

  const fakeCtx = createFakeCtx();
  await bot.invokeCommand('start', fakeCtx);
  assert.equal(fakeCtx.__sent[0].text, 'أهلاً');
  await bot.invokeAction('x:y', fakeCtx);
  assert.equal(fakeCtx.__answers[0].text, 'تم');
  await bot.invokeText(fakeCtx);
  assert.equal(fakeCtx.__sent.length, 2);
});
