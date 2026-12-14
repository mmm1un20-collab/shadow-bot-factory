'use strict';
/**
 * اختبارات تشفير الأسرار: لا نص صريح، كشف التلاعب، وبصمة غير قابلة للعكس.
 */
const test = require('node:test');
const assert = require('node:assert');
const { createSecretBox, fingerprint } = require('../utils/crypto');

const KEY = 'test-key-0123456789-abcdefghijklmnop';

test('التشفير وفك التشفير يعيدان نفس القيمة', () => {
  const box = createSecretBox(KEY);
  const token = '123456789:AAaaBBbbCCccDDddEEeeFFffGGggHHhhIIi';
  const encrypted = box.encrypt(token);
  assert.ok(!encrypted.includes(token));
  assert.notEqual(encrypted, token);
  assert.equal(box.decrypt(encrypted), token);
});

test('نفس القيمة تعطي نصوصاً مشفرة مختلفة (IV عشوائي)', () => {
  const box = createSecretBox(KEY);
  assert.notEqual(box.encrypt('same'), box.encrypt('same'));
});

test('التلاعب بالنص المشفر يُكتشف', () => {
  const box = createSecretBox(KEY);
  const encrypted = box.encrypt('secret-value');
  const parts = encrypted.split('.');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => box.decrypt(parts.join('.')));
});

test('مفتاح خاطئ لا يفك التشفير', () => {
  const a = createSecretBox(KEY);
  const b = createSecretBox('another-key-0123456789-abcdefghijkl');
  assert.throws(() => b.decrypt(a.encrypt('x')));
});

test('البصمة ثابتة وغير قابلة للعكس', () => {
  const fp1 = fingerprint('token-1');
  const fp2 = fingerprint('token-1');
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fingerprint('token-2'));
  assert.ok(!fp1.includes('token'));
  assert.equal(fp1.length, 24);
});

test('مفتاح مفقود يرفض التشفير', () => {
  assert.throws(() => createSecretBox(''), /ENCRYPTION_KEY/);
});
