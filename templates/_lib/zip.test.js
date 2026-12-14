'use strict';
/**
 * اختبارات فك ZIP: ملفات عادية، منع الخروج من المسار، وحدود الحجم.
 * (لا حزم خارجية: نبني أرشيفاً بسيطاً بطريقة store.)
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extractZip, isSafeName } = require('./zip');

function buildStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(0, 14); // crc (غير مستخدم في القارئ)
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10); // store
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test('يفك أرشيفاً عادياً', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const zip = buildStoredZip([['main.py', 'print(1)'], ['requirements.txt', 'requests==2.0']]);
  const result = extractZip(zip, dir);
  assert.deepEqual(result.files.sort(), ['main.py', 'requirements.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'main.py'), 'utf8'), 'print(1)');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('يرفض مسارات الخروج من المجلد', () => {
  assert.equal(isSafeName('../etc/passwd'), false);
  assert.equal(isSafeName('/etc/passwd'), false);
  assert.equal(isSafeName('a/../../b'), false);
  assert.equal(isSafeName('src/main.py'), true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const zip = buildStoredZip([['../evil.py', 'print(1)']]);
  const result = extractZip(zip, dir);
  assert.equal(result.files.length, 0);
  assert.equal(result.skipped.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('يرفض الأرشيف الأكبر من الحد', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const zip = buildStoredZip([['big.py', 'x'.repeat(2048)]]);
  assert.throws(() => extractZip(zip, dir, { maxTotalBytes: 100 }), /الحجم المسموح/);
  fs.rmSync(dir, { recursive: true, force: true });
});
