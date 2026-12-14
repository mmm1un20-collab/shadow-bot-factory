'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMockBot, createRepos, createRegisterCtx, createUpdate } = require('./helpers/harness.js');

const ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATES = [
  { id: 'group-admin', dir: path.join(ROOT, 'templates', 'group-admin', 'index.js') },
  { id: 'files', dir: path.join(ROOT, 'templates', 'files', 'index.js') },
  { id: 'multitools', dir: path.join(ROOT, 'templates', 'multitools', 'index.js') }
];

function readSource(relative) {
  return fs.readFileSync(relative, 'utf8');
}

test('كل قالب بيصدّر الشكل المطلوب في العقد', () => {
  for (const item of TEMPLATES) {
    const template = require(item.dir);
    assert.equal(template.id, item.id);
    assert.equal(typeof template.name, 'string');
    assert.ok(template.name.length > 0);
    assert.equal(typeof template.description, 'string');
    assert.ok(template.description.length > 0);
    assert.match(template.version, /^\d+\.\d+\.\d+$/);
    assert.equal(typeof template.needsToken, 'boolean');
    assert.equal(typeof template.register, 'function');
    assert.equal(template.register.length, 2, 'register(bot, ctx)');
    assert.ok(Array.isArray(template.migrations), item.id + ': migrations لازم تكون مصفوفة');
    assert.equal(template.migrations.length, 0, item.id + ': مفيش migrations مطلوبة');
  }
});

test('مفيش قراءة لبيئة التشغيل ولا توكن جوّه أي قالب', () => {
  for (const item of TEMPLATES) {
    const source = readSource(item.dir);
    assert.ok(!/process\.env/.test(source), item.id + ': ممنوع process.env');
    assert.ok(!/tokenEnc/.test(source), item.id + ': ممنوع tokenEnc');
    assert.ok(!/TELEGRAM_BOT_TOKEN|BOT_TOKEN/.test(source), item.id + ': ممنوع أي اسم توكن');
  }
});

test('مفيش إنشاء بوت تاني ولا مكتبة تليجرام جوّه القالب', () => {
  for (const item of TEMPLATES) {
    const source = readSource(item.dir);
    assert.ok(!/require\(\s*['"]telegraf['"]\s*\)/.test(source), item.id + ': ممنوع require telegraf');
    assert.ok(!/new\s+Telegraf/.test(source), item.id + ': ممنوع إنشاء بوت جديد');
  }
});

test('مفيش تنفيذ كود ديناميكي ولا عمليات نظام', () => {
  for (const item of TEMPLATES) {
    const source = readSource(item.dir);
    assert.ok(!/\beval\s*\(/.test(source), item.id + ': ممنوع eval');
    assert.ok(!/new\s+Function\s*\(/.test(source), item.id + ': ممنوع new Function');
    assert.ok(!/child_process|execSync|spawnSync/.test(source), item.id + ': ممنوع تشغيل عمليات');
    assert.ok(!/require\(\s*['"](fs|node:fs|http|https|node:http|node:https|net|dgram|vm)['"]\s*\)/.test(source), item.id + ': ممنوع شبكة أو ملفات');
    assert.ok(!/\bfetch\s*\(/.test(source), item.id + ': ممنوع fetch');
  }
});

test('مفيش CREATE TABLE ولا وسيط اختيار نسخة', () => {
  for (const item of TEMPLATES) {
    const source = readSource(item.dir);
    assert.ok(!/CREATE\s+TABLE/i.test(source), item.id + ': ممنوع DDL وقت التشغيل');
    assert.ok(!/instanceId/.test(source), item.id + ': ممنوع أي وسيط اختيار نسخة');
    assert.ok(!/botId\s*[,)]/.test(source), item.id + ': مفيش تمرير botId من عندنا');
  }
});

test('القالب بيستخدم البوت اللي اتمرر له ومبينشئش اتصال بقاعدة البيانات', () => {
  for (const item of TEMPLATES) {
    const template = require(item.dir);
    const mock = createMockBot();
    const repo = createRepos();
    const { ctx } = createRegisterCtx({ repos: repo.repos, templateId: item.id });
    template.register(mock.bot, ctx);
    const registered = Object.keys(mock.handlers.command).length + Object.keys(mock.handlers.on).length;
    assert.ok(registered > 0, item.id + ': مفيش handlers اتسجلت');
    assert.equal(repo.calls.filter((call) => call.name === 'bots.assertOwner').length, 0, item.id + ': assertOwner لعمليات المالك بس');
  }
});

test('كل نسخة ليها تخزينها المستقل وقت التسجيل', async () => {
  const template = require(path.join(ROOT, 'templates', 'files', 'index.js'));
  const mockA = createMockBot();
  const repoA = createRepos();
  const a = createRegisterCtx({ repos: repoA.repos, templateId: 'files' });
  template.register(mockA.bot, a.ctx);

  const mockB = createMockBot();
  const repoB = createRepos();
  const b = createRegisterCtx({ repos: repoB.repos, templateId: 'files' });
  template.register(mockB.bot, b.ctx);

  const upload = createUpdate({
    from: { id: 222222222 },
    chat: { id: 222222222, type: 'private' },
    message: { message_id: 1, document: { file_id: 'instance-a-file', file_name: 'a.pdf', file_size: 10 } }
  });
  await mockA.handlers.on.document(upload.ctx);

  assert.equal(repoA.store.size, 1);
  assert.equal(repoB.store.size, 0);

  const listB = createUpdate({ from: { id: 222222222 }, chat: { id: 222222222, type: 'private' } });
  await mockB.handlers.command.files(listB.ctx);
  assert.match(listB.replies[0].text, /مفيش ملفات/);
});
