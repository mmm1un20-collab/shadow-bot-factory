'use strict';
/**
 * core/telegramFile.js - تنزيل ملف من تيليجرام إلى الذاكرة بحد أقصى للحجم.
 * يُستخدم لرفع ملفات الأزرار الجاهزة (لا يُخزَّن أي توكن هنا).
 */
const https = require('node:https');

function downloadUrl(url, maxBytes) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 60000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`فشل التحميل (HTTP ${res.statusCode})`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          reject(new Error('حجم الملف أكبر من الحد المسموح'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

/** @returns {Promise<Buffer>} */
async function downloadDocument(bot, fileId, maxBytes = 20 * 1024 * 1024) {
  const link = await bot.telegram.getFileLink(fileId);
  const url = typeof link === 'string' ? link : link.href;
  if (!url) throw new Error('تعذر الحصول على رابط الملف');
  return downloadUrl(url, maxBytes);
}

module.exports = { downloadDocument, downloadUrl };
