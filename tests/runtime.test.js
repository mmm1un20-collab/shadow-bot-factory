'use strict';
/**
 * اختبارات تجهيز أدوات الاستضافة (php الثابت و pip):
 * يجب ألا ترمي أبداً، وأن تعيد null عند تعذّر التجهيز، وأن تتذكر ما جهّزته.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { archName, ensurePhp, ensurePip } = require('../core/runtimeBootstrap');

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function emptyPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-path-'));
  return dir;
}

test('archName يعيد اسماً معروفاً للمعمارية', () => {
  const name = archName();
  assert.ok(['x86_64', 'aarch64'].includes(name), `arch=${name}`);
});

test('ensurePhp لا يرمي ويعيد null عندما لا يوجد php ولا شبكة', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-php-'));
  const oldPath = process.env.PATH;
  const oldFetch = global.fetch;
  process.env.PATH = emptyPath();
  global.fetch = async () => { throw new Error('no network'); };
  try {
    const result = await ensurePhp({ config: { root, phpBinary: '' }, logger: silent });
    assert.equal(result, null, 'يعيد null بدل أن يرمي');
  } finally {
    process.env.PATH = oldPath;
    global.fetch = oldFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ensurePip لا يرمي ويعيد null عندما لا يوجد pip ولا شبكة', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-pip-'));
  const oldPath = process.env.PATH;
  const oldFetch = global.fetch;
  process.env.PATH = emptyPath();
  global.fetch = async () => { throw new Error('no network'); };
  try {
    const result = await ensurePip({ config: { root }, logger: silent });
    assert.equal(result, null, 'يعيد null بدل أن يرمي');
  } finally {
    process.env.PATH = oldPath;
    global.fetch = oldFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ensurePhp يستخدم PHP_BINARY الموجود ولا ينزّل شيئاً', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-php2-'));
  const fake = path.join(root, 'php');
  fs.writeFileSync(fake, '#!/bin/sh\necho "PHP 8.5.0"\n');
  fs.chmodSync(fake, 0o755);
  const oldFetch = global.fetch;
  let fetched = 0;
  global.fetch = async () => { fetched += 1; throw new Error('should not fetch'); };
  try {
    const result = await ensurePhp({ config: { root, phpBinary: fake }, logger: silent });
    assert.equal(result, fake);
    assert.equal(fetched, 0, 'لا تنزيل عندما يكون المسار موجوداً');
  } finally {
    global.fetch = oldFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
