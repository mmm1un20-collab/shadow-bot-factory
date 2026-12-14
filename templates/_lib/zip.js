'use strict';
/**
 * templates/_lib/zip.js - فك ضغط ZIP بدون أي حزم خارجية (store + deflate).
 * يحمي من مسارات الخروج (../) ومن القنابل المضغوطة بحدود حجم وعدد مداخل.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

function findEocd(buffer) {
  const maxBack = Math.min(buffer.length, 66000);
  for (let i = buffer.length - 22; i >= buffer.length - maxBack; i -= 1) {
    if (i < 0) break;
    if (buffer.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function isSafeName(name) {
  const normalized = name.replace(/\\/g, '/');
  if (!normalized || normalized.endsWith('/')) return false;
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const parts = normalized.split('/');
  if (parts.includes('..')) return false;
  return true;
}

/**
 * @param {Buffer} buffer محتوى ملف ZIP
 * @param {string} targetDir مجلد الاستخراج
 * @param {{maxTotalBytes?: number, maxEntries?: number}} limits
 * @returns {{files: string[], skipped: string[], totalBytes: number}}
 */
function extractZip(buffer, targetDir, limits = {}) {
  const maxTotalBytes = limits.maxTotalBytes || 50 * 1024 * 1024;
  const maxEntries = limits.maxEntries || 500;
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error('ملف ZIP غير صالح (لا توجد نهاية سجل)');

  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = [];
  const skipped = [];
  let totalBytes = 0;

  if (total > maxEntries) throw new Error(`عدد ملفات الأرشيف كبير (${total} > ${maxEntries})`);

  fs.mkdirSync(targetDir, { recursive: true });
  const root = path.resolve(targetDir);

  for (let i = 0; i < total; i += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIG) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.slice(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;

    if (!isSafeName(name)) {
      skipped.push(name);
      continue;
    }
    if (totalBytes + uncompressedSize > maxTotalBytes) {
      throw new Error('الأرشيف يتجاوز الحجم المسموح بعد فك الضغط');
    }
    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIG) {
      skipped.push(name);
      continue;
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.slice(dataStart, dataStart + compressedSize);

    let content;
    if (method === 0) content = data;
    else if (method === 8) content = zlib.inflateRawSync(data);
    else {
      skipped.push(name);
      continue;
    }

    const destination = path.resolve(root, name);
    if (!destination.startsWith(root + path.sep)) {
      skipped.push(name);
      continue;
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
    files.push(name);
    totalBytes += content.length;
  }

  return { files, skipped, totalBytes };
}

function isZip(buffer) {
  return buffer.length > 4 && buffer.readUInt32LE(0) === LOCAL_SIG;
}

module.exports = { extractZip, isZip, isSafeName, findEocd };
