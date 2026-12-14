'use strict';
/**
 * database/driver.js - طبقة توافق حول SQLite.
 * تعمل مع node:sqlite المدمج في Node.js 22.5+ أو مع better-sqlite3 إن كان مثبتاً.
 * كل الاستعلامات في المشروع تستخدم معاملات موضعية (?) لتوحيد السلوك بين المشغلين.
 */
const fs = require('fs');
const path = require('path');

function loadNodeSqlite() {
  try {
    // eslint-disable-next-line global-require
    const mod = require('node:sqlite');
    if (mod && typeof mod.DatabaseSync === 'function') return mod.DatabaseSync;
  } catch (_) {
    /* غير متوفر في هذه النسخة من Node */
  }
  return null;
}

function loadBetterSqlite() {
  try {
    // eslint-disable-next-line global-require
    return require('better-sqlite3');
  } catch (_) {
    return null;
  }
}

function toPlain(row) {
  if (row === undefined || row === null) return row;
  if (Array.isArray(row)) return row.map(toPlain);
  return { ...row };
}

class SqliteConnection {
  constructor(raw, driverName, file) {
    this.raw = raw;
    this.driverName = driverName;
    this.file = file;
    this.closed = false;
    this.txDepth = 0;
  }

  exec(sql) {
    this.raw.exec(sql);
  }

  prepare(sql) {
    const stmt = this.raw.prepare(sql);
    return {
      run: (...params) => {
        const result = stmt.run(...params);
        return {
          changes: Number(result && result.changes !== undefined ? result.changes : 0),
          lastInsertRowid: Number(result && result.lastInsertRowid !== undefined ? result.lastInsertRowid : 0),
        };
      },
      get: (...params) => toPlain(stmt.get(...params)),
      all: (...params) => toPlain(stmt.all(...params)),
    };
  }

  /** ينفّذ دالة داخل معاملة واحدة (يدعم التداخل عبر حفظ نقطة) */
  transaction(fn) {
    const isOuter = this.txDepth === 0;
    if (isOuter) this.exec('BEGIN IMMEDIATE');
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (isOuter) this.exec('COMMIT');
      return result;
    } catch (err) {
      this.txDepth -= 1;
      if (isOuter) {
        try { this.exec('ROLLBACK'); } catch (_) { /* تجاهل */ }
      }
      throw err;
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.raw.close(); } catch (_) { /* تجاهل */ }
  }
}

/**
 * @param {string} file مسار ملف قاعدة البيانات أو :memory:
 * @param {string} preferred auto | node | better
 */
function openDatabase(file, preferred = 'auto') {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  const tryNode = () => {
    const DatabaseSync = loadNodeSqlite();
    if (!DatabaseSync) return null;
    const raw = new DatabaseSync(file);
    return new SqliteConnection(raw, 'node:sqlite', file);
  };

  const tryBetter = () => {
    const Better = loadBetterSqlite();
    if (!Better) return null;
    const raw = new Better(file);
    return new SqliteConnection(raw, 'better-sqlite3', file);
  };

  let conn = null;
  if (preferred === 'node') conn = tryNode();
  else if (preferred === 'better') conn = tryBetter();
  else conn = tryNode() || tryBetter();

  if (!conn) {
    throw new Error(
      'لا يوجد مشغّل SQLite متاح. استخدم Node.js 22.5 أو أحدث (مدمج معه node:sqlite) أو نفّذ: npm install better-sqlite3'
    );
  }

  conn.exec('PRAGMA foreign_keys = ON;');
  conn.exec('PRAGMA journal_mode = WAL;');
  conn.exec('PRAGMA busy_timeout = 5000;');
  if (conn.driverName === 'better-sqlite3') conn.raw.pragma('synchronous = NORMAL');
  return conn;
}

module.exports = { openDatabase, SqliteConnection };
