'use strict';
/**
 * templates/python-hosting/index.js - بوت استضافة Python حقيقي.
 * المستخدم يرسل ملف .py أو أرشيف .zip، يثبّت البوت الاعتماديات (requirements.txt)
 * ويشغّل المشروع كعملية فرعية مع سجلات وتحكم كامل (تشغيل/إيقاف/إعادة تشغيل/حذف).
 *
 * عقد القالب: { id, name, description, version, needsToken, register(bot, ctx) }
 * لا ينشئ القالب كائن Telegraf بنفسه، ولا يقرأ process.env، ولا يكتب خارج ctx.instance.dataDir.
 */
const { MiniHost } = require('../_lib/miniHost');

module.exports = {
  id: 'python-hosting',
  name: 'استضافة Python',
  description: 'بوت يستضيف مشاريع Python: استقبال ملف أو ZIP، تثبيت requirements.txt، تشغيل وإدارة المشروع مع سجلات.',
  version: '1.0.0',
  needsToken: true,

  register(bot, ctx) {
    const host = new MiniHost({
      bot,
      ctx,
      runtime: 'python',
      overrides: ctx.__testOverrides || {},
    });
    host.register();
    return host;
  },
};
