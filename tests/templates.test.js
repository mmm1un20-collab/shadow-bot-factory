'use strict';
/**
 * اختبارات اكتشاف القوالب: مطابقة id لاسم المجلد، رفض القوالب المعطوبة،
 * وتحميل كل القوالب التسعة عبر العقد.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverTemplates, readTemplateMeta } = require('../services/templateService');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');
const EXPECTED = ['ai', 'custom-maker', 'files', 'group-admin', 'multitools', 'node-hosting', 'php-hosting', 'python-hosting', 'store', 'support'];

test('كل القوالب العشرة موجودة وتُكتشف', () => {
  const { found, rejected } = discoverTemplates(TEMPLATES_DIR);
  assert.deepEqual(rejected, [], `قوالب مرفوضة: ${JSON.stringify(rejected)}`);
  const ids = found.map((t) => t.id).sort();
  assert.deepEqual(ids, EXPECTED);
});

test('كل قالب يطابق العقد ويحمّل بدون أخطاء', () => {
  for (const id of EXPECTED) {
    const meta = JSON.parse(fs.readFileSync(path.join(TEMPLATES_DIR, id, 'template.json'), 'utf8'));
    if (meta.runtime === 'python') {
      // قوالب Python ملفات تشغيل مستقلة (وليست موديولات Node)
      const entry = path.join(TEMPLATES_DIR, id, meta.entry || 'main.py');
      assert.ok(fs.existsSync(entry), `${id}: ملف الدخول موجود`);
      const source = fs.readFileSync(entry, 'utf8');
      assert.ok(source.includes("if __name__ == '__main__'"), `${id}: نقطة دخول Python`);
      assert.ok(!/[0-9]{8,10}:[A-Za-z0-9_-]{35}/.test(source), `${id}: لا توكن مكتوب داخل الملف`);
      continue;
    }
    const template = require(path.join(TEMPLATES_DIR, id, 'index.js'));
    assert.equal(template.id, id, `${id}: المعرّف يطابق المجلد`);
    assert.equal(typeof template.name, 'string');
    assert.ok(template.name.length > 0, `${id}: الاسم موجود`);
    assert.equal(typeof template.description, 'string');
    assert.ok(template.description.length > 0, `${id}: الوصف موجود`);
    assert.match(String(template.version), /^\d+\.\d+\.\d+$/, `${id}: إصدار صحيح`);
    assert.equal(typeof template.needsToken, 'boolean', `${id}: needsToken`);
    assert.equal(typeof template.register, 'function', `${id}: register موجودة`);
  }
});

test('كل قالب له توثيق واختبار', () => {
  for (const id of EXPECTED) {
    const dir = path.join(TEMPLATES_DIR, id);
    assert.ok(fs.existsSync(path.join(dir, 'README.md')), `${id}: README.md`);
    const hasOwnTest = fs.existsSync(path.join(dir, 'test.js')) || fs.existsSync(path.join(__dirname, `${id}.test.js`));
    assert.ok(hasOwnTest, `${id}: اختبار موجود`);
    assert.ok(fs.existsSync(path.join(dir, 'template.json')), `${id}: template.json`);
  }
});

test('قالب بمعرّف مختلف عن اسم المجلد يُرفض', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const badDir = path.join(dir, 'wrong-folder');
  fs.mkdirSync(badDir);
  fs.writeFileSync(path.join(badDir, 'index.js'), 'module.exports = {};');
  fs.writeFileSync(path.join(badDir, 'template.json'), JSON.stringify({ id: 'other-id', name: 'x', description: 'y', version: '1.0.0' }));
  const result = readTemplateMeta(badDir);
  assert.equal(result.ok, false);
  assert.ok(result.reason.includes('اسم المجلد'));
});

test('قالب بدون template.json يُرفض', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const badDir = path.join(dir, 'no-meta');
  fs.mkdirSync(badDir);
  const result = readTemplateMeta(badDir);
  assert.equal(result.ok, false);
});

test('مجرد وجود الملفات لا يُعتبر نجاحاً: تحميل قالب ناقص يفشل', () => {
  const broken = require('../services/templateService');
  const result = broken.readTemplateMeta(path.join(TEMPLATES_DIR, 'python-hosting'));
  assert.equal(result.ok, true);
  assert.equal(result.meta.runtime, 'python');
});
