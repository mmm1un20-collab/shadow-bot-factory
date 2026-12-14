'use strict';
/**
 * utils/crypto.js - تشفير التوكنات ومفاتيح API بمفتاح من البيئة (AES-256-GCM).
 * لا يُخزَّن أي سر نصاً صريحاً، ولا يظهر في السجلات.
 */
const crypto = require('crypto');

const PREFIX = 'encv1';
const ALGO = 'aes-256-gcm';

/**
 * يشتق مفتاح 32 بايت من سلسلة البيئة (يدعم hex/base64 أو عبارة مرور)
 */
function deriveKey(secret) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('ENCRYPTION_KEY مطلوب لتشفير الأسرار');
  }
  const value = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  if (/^[A-Za-z0-9+/]{43}=?$/.test(value)) {
    const buf = Buffer.from(value, 'base64');
    if (buf.length === 32) return buf;
  }
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function createSecretBox(secret) {
  const key = deriveKey(secret);

  function encrypt(plainText) {
    if (plainText === null || plainText === undefined || plainText === '') {
      throw new Error('لا يمكن تشفير قيمة فارغة');
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGO, key, iv);
    const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [PREFIX, iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join('.');
  }

  function decrypt(payload) {
    if (typeof payload !== 'string' || !payload.startsWith(PREFIX + '.')) {
      throw new Error('صيغة النص المشفر غير صحيحة');
    }
    const parts = payload.split('.');
    if (parts.length !== 4) throw new Error('صيغة النص المشفر غير صحيحة');
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }

  function isEncrypted(value) {
    return typeof value === 'string' && value.startsWith(PREFIX + '.');
  }

  return { encrypt, decrypt, isEncrypted };
}

/** بصمة غير قابلة للعكس تُستخدم لمنع تكرار نفس التوكن دون تخزينه */
function fingerprint(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 24);
}

function randomId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

module.exports = { createSecretBox, deriveKey, fingerprint, randomId, timingSafeEqual };
