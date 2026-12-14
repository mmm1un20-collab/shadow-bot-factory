'use strict';
/**
 * templates/node-hosting/index.js - بوت استضافة Node.js حقيقي.
 * نفس محرك الاستضافة المصغّر (templates/_lib/miniHost.js) لكن ببيئة Node.js:
 * تثبيت package.json، وتشغيل `node index.js` كعملية فرعية مع سجلات وتحكم.
 */
const { MiniHost } = require('../_lib/miniHost');

module.exports = {
  id: 'node-hosting',
  name: 'استضافة Node.js',
  description: 'بوت يستضيف مشاريع Node.js: استقبال ملف أو ZIP، تثبيت package.json، تشغيل وإدارة المشروع مع سجلات.',
  version: '1.0.0',
  needsToken: true,

  register(bot, ctx) {
    const host = new MiniHost({
      bot,
      ctx,
      runtime: 'node',
      overrides: ctx.__testOverrides || {},
    });
    host.register();
    return host;
  },
};
