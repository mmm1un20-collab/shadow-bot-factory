'use strict';
/**
 * utils/format.js - تنسيق النصوص والأرقام والتواريخ للواجهة العربية.
 */

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 بايت';
  const units = ['بايت', 'كيلوبايت', 'ميجابايت', 'جيجابايت'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const value = n / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [];
  if (days) parts.push(`${days} يوم`);
  if (hours) parts.push(`${hours} ساعة`);
  if (minutes) parts.push(`${minutes} دقيقة`);
  if (!days && !hours) parts.push(`${seconds} ثانية`);
  return parts.join(' و');
}

function formatDate(value, timezone = 'Africa/Cairo') {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch (_) {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function statusLabel(status) {
  const map = {
    running: '🟢 يعمل',
    stopped: '⚪️ متوقف',
    starting: '🟡 يبدأ',
    crashed: '🔴 تعطل',
    error: '🔴 خطأ',
    created: '⚪️ لم يبدأ',
    draft: '⚪️ مسودة',
    deleted: '🗑 محذوف',
    pending: '🟡 قيد المراجعة',
    approved: '🟢 مقبول',
    rejected: '🔴 مرفوض',
    online: '🟢 متصل',
    offline: '🔴 غير متصل',
    maintenance: '🟡 صيانة',
    active: '🟢 نشط',
    expired: '🔴 منتهي',
    canceled: '⚪️ ملغى',
  };
  return map[status] || status || '-';
}

function truncate(text, max = 120) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function percent(part, total) {
  if (!total) return '0%';
  return `${Math.round((Number(part) / Number(total)) * 100)}%`;
}

module.exports = { escapeHtml, formatBytes, formatDuration, formatDate, statusLabel, truncate, num, percent };
