'use strict';
/**
 * core/session.js - حفظ حالة المحادثة في SQLite بدل الذاكرة.
 * كل جلسة مرتبطة بـ chat_id وتحتوي الخطوة الحالية وبياناتها ومكدس الرجوع.
 */

const EMPTY_SESSION = { step: null, data: {}, nav: [], messageId: null, updatedAt: null };

class SessionStore {
  constructor(db, { ttlMs = 6 * 60 * 60 * 1000 } = {}) {
    this.db = db;
    this.ttlMs = ttlMs;
    this.cache = new Map();
    this.selectStmt = db.prepare('SELECT data, updated_at FROM sessions WHERE chat_id = ?');
    this.upsertStmt = db.prepare(
      'INSERT INTO sessions (chat_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (chat_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
    );
    this.deleteStmt = db.prepare('DELETE FROM sessions WHERE chat_id = ?');
  }

  get(chatId) {
    const key = String(chatId);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const row = this.selectStmt.get(key);
    if (!row) return { ...EMPTY_SESSION, data: {}, nav: [] };
    let data = {};
    try { data = JSON.parse(row.data); } catch (_) { data = {}; }
    const session = { ...EMPTY_SESSION, ...data };
    this.cache.set(key, session);
    return session;
  }

  set(chatId, session) {
    const key = String(chatId);
    const payload = { ...session, updatedAt: new Date().toISOString() };
    this.cache.set(key, payload);
    this.upsertStmt.run(key, JSON.stringify(payload), payload.updatedAt);
    return payload;
  }

  reset(chatId) {
    const key = String(chatId);
    this.cache.set(key, { ...EMPTY_SESSION, data: {}, nav: [] });
    this.deleteStmt.run(key);
  }

  /** middleware: يحمّل الجلسة ويحفظها بعد انتهاء المعالجة */
  middleware() {
    return async (ctx, next) => {
      if (!ctx.chat) return next();
      ctx.session = this.get(ctx.chat.id);
      const before = JSON.stringify(ctx.session);
      await next();
      const after = JSON.stringify(ctx.session);
      if (before !== after) this.set(ctx.chat.id, ctx.session);
    };
  }

  pruneExpired() {
    const cutoff = new Date(Date.now() - this.ttlMs).toISOString();
    this.db.prepare('DELETE FROM sessions WHERE updated_at < ?').run(cutoff);
  }
}

module.exports = { SessionStore, EMPTY_SESSION };
