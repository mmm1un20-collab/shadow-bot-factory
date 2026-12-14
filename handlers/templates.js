'use strict';
/**
 * handlers/templates.js - عرض قوالب البوتات المتاحة.
 */
const { show } = require('../core/ui');
const { btn, grid, backRow } = require('../utils/keyboards');
const { escapeHtml } = require('../utils/format');

async function renderTemplates(ctx, deps) {
  const templates = deps.services.templates.listAll(deps.db);
  if (!templates.length) {
    await show(ctx, '⚠️ لا توجد قوالب مثبتة.', [backRow('menu')]);
    return;
  }
  const lines = ['🧩 <b>قوالب البوتات</b>', '', 'كل قالب بوت كامل يعمل فور إنشائه:'];
  for (const t of templates) {
    lines.push(`• ${escapeHtml(t.name)} ${t.enabled ? '' : '(معطّل)'}`);
  }
  const rows = grid(templates.filter((t) => t.enabled).map((t) => btn(t.name, `tpl:show:${t.id}`)), 2);
  rows.push(...backRow('menu'));
  await show(ctx, lines.join('\n'), rows);
}

function register({ router, deps }) {
  router.nav('templates', async (ctx) => renderTemplates(ctx, deps));
}

module.exports = register;
module.exports.renderTemplates = renderTemplates;
