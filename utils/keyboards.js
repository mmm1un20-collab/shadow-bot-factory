'use strict';
/**
 * utils/keyboards.js - بناء لوحات الأزرار (Inline) بشكل موحد.
 */

function btn(text, data) {
  return { text, callback_data: data };
}

function urlBtn(text, url) {
  return { text, url };
}

function inline(rows) {
  return { inline_keyboard: rows.filter((row) => Array.isArray(row) && row.length > 0) };
}

function backRow(target = 'menu') {
  return [btn('🔙 رجوع', `nav:${target}`)];
}

function backCancelRow(backTarget = 'menu', cancelTarget = 'menu') {
  return [btn('🔙 رجوع', `nav:${backTarget}`), btn('❌ إلغاء', `nav:${cancelTarget}`)];
}

/** صفان في كل سطر للأزرار العادية كما في التصميم المطلوب */
function grid(items, perRow = 2) {
  const rows = [];
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(items.slice(i, i + perRow));
  }
  return rows;
}

const MAIN_MENU = [
  [btn('🤖 إنشاء بوت', 'menu:create'), btn('📦 بوتاتي', 'menu:mybots')],
  [btn('🧩 بوتات جاهزة', 'menu:buttons')],
  [btn('🖥 الاستضافة', 'menu:hosting'), btn('🧩 قوالب البوتات', 'menu:templates')],
  [btn('❓ المساعدة', 'menu:help'), btn('👤 حسابي', 'menu:account')],
  [btn('⚙️ الإعدادات', 'menu:settings')],
];

/** صفوف القائمة الرئيسية (مصفوفة صفوف جاهزة لتمريرها إلى show) */
function mainMenu() {
  return MAIN_MENU;
}

/** نفس القائمة بصيغة inline_keyboard كاملة (لمن يحتاج reply_markup جاهزاً) */
function mainMenuMarkup() {
  return inline(MAIN_MENU);
}

function adminRow(isAdmin) {
  return isAdmin ? [[btn('🛡 لوحة الأدمن', 'adm:home')]] : [];
}

module.exports = { btn, urlBtn, inline, backRow, backCancelRow, grid, mainMenu, mainMenuMarkup, adminRow, MAIN_MENU };
