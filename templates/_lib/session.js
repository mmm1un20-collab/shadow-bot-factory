'use strict';
/**
 * templates/_lib/session.js - حالة محادثة بسيطة داخل عملية النسخة (في الذاكرة، بصلاحية زمنية).
 * لا تُخزَّن أي أسرار هنا.
 */
class MemorySessions {
  constructor({ ttlMs = 30 * 60 * 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(String(key));
    if (!entry) return { step: null, data: {} };
    if (Date.now() - entry.updatedAt > this.ttlMs) {
      this.map.delete(String(key));
      return { step: null, data: {} };
    }
    return entry.value;
  }

  set(key, value) {
    this.map.set(String(key), { value, updatedAt: Date.now() });
    return value;
  }

  clear(key) {
    this.map.delete(String(key));
  }
}

module.exports = { MemorySessions };
