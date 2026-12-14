'use strict';
/**
 * templates/php-hosting/index.js - بوت استضافة PHP.
 * يقبل ملف .php واحد أو أرشيف .zip يحتوي مشروع PHP، يثبّت composer إن وُجد،
 * ويشغّل المشروع كعملية فرعية (php) مع سجلات وتشغيل/إيقاف/إعادة تشغيل/حذف.
 */
const { MiniHost } = require('../_lib/miniHost');

module.exports = {
  id: 'php-hosting',
  name: 'استضافة PHP',
  description: 'بوت يستضيف مشاريع PHP: استقبال ملف .php أو ZIP، تثبيت composer.json إن وُجد، تشغيل وإدارة المشروع مع سجلات.',
  version: '1.0.0',
  needsToken: true,

  register(bot, ctx) {
    const host = new MiniHost({
      bot,
      ctx,
      runtime: 'php',
      overrides: ctx.__testOverrides || {},
    });
    host.register();
    return host;
  },
};
