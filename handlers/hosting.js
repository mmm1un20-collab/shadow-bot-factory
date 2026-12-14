'use strict';
/**
 * handlers/hosting.js - صفحة الاستضافة: البنية المتاحة، حدود الموارد، حالة بوتات المستخدم.
 */
const { show } = require('../core/ui');
const { btn, backRow } = require('../utils/keyboards');
const { escapeHtml, statusLabel, formatBytes } = require('../utils/format');

async function renderHosting(ctx, deps) {
  const hosting = deps.pm.hosting || { available: false, reason: 'لم يتم التهيئة', runtimes: {} };
  const bots = deps.services.bots.listByUser(deps.db, ctx.state.user.id);
  const running = bots.filter((b) => b.instance_status === 'running');
  const totalMemory = running.reduce((sum, b) => sum + Number(b.memory_rss_mb || 0), 0);

  const lines = [
    '🖥 <b>الاستضافة</b>',
    '',
    `${hosting.available ? '🟢' : '🔴'} الحالة: ${hosting.available ? 'متاحة' : 'غير متاحة'}`,
    hosting.available ? `⚙️ المشغّل: ${escapeHtml(hosting.driver === 'docker' ? 'Docker (حاويات معزولة)' : 'عمليات منفصلة (نفس مستخدم النظام — ليست حداً أمنياً)')}` : `⚠️ السبب: ${escapeHtml(hosting.reason || '')}`,
    `🐍 Python: ${hosting.runtimes && hosting.runtimes.python ? 'متاح' : 'غير متاح'}`,
    `🟩 Node.js: ${hosting.runtimes && hosting.runtimes.node ? 'متاح' : 'غير متاح'}`,
    '',
    '<b>حدود الموارد لكل بوت</b>',
    `💾 الذاكرة: ${deps.config.defaultMemoryMb} ميجابايت (الحد الأقصى ${deps.config.maxMemoryMb})`,
    `🧮 المعالج: ${deps.config.defaultCpuLimit} نواة`,
    `🗄 التخزين: ${formatBytes(deps.config.defaultDiskMb * 1024 * 1024)}`,
    `⏱ المراقبة كل ${Math.round(deps.config.monitorIntervalMs / 1000)} ثانية`,
    '',
    '<b>بوتاتك</b>',
    `🟢 تعمل: ${running.length}`,
    `💾 إجمالي الذاكرة المستهلكة: ${totalMemory.toFixed(1)} ميجابايت`,
    bots.length ? '' : 'لا يوجد لديك بوتات بعد.',
    ...bots.slice(0, 5).map((b) => `• ${escapeHtml(b.name)} — ${statusLabel(b.instance_status || 'created')}`),
  ].filter((line) => line !== '');

  await show(ctx, lines.join('\n'), [
    [btn('🔄 تحديث', 'menu:hosting')],
    ...backRow('menu'),
  ]);
}

function register({ router, deps }) {
  router.nav('hosting', async (ctx) => renderHosting(ctx, deps));
}

module.exports = register;
module.exports.renderHosting = renderHosting;
