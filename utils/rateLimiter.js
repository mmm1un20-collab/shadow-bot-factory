'use strict';
/**
 * utils/rateLimiter.js - محدد معدل بسيط بنافذة زمنية منزلقة (في الذاكرة).
 * يستخدم لمنع إساءة الاستخدام وتكرار الضغط على الأزرار.
 */
class RateLimiter {
  constructor({ limit = 30, windowMs = 60000, clock = () => Date.now() } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.clock = clock;
    this.hits = new Map();
    this.lastSweep = this.clock();
  }

  /**
   * @returns {{allowed: boolean, remaining: number, retryAfterMs: number}}
   */
  check(key, limit = this.limit, windowMs = this.windowMs) {
    const now = this.clock();
    this.sweep(now);
    const bucket = this.hits.get(key) || [];
    const fresh = bucket.filter((ts) => now - ts < windowMs);
    if (fresh.length >= limit) {
      const oldest = fresh[0];
      return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, windowMs - (now - oldest)) };
    }
    fresh.push(now);
    this.hits.set(key, fresh);
    return { allowed: true, remaining: limit - fresh.length, retryAfterMs: 0 };
  }

  reset(key) {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(key);
  }

  sweep(now = this.clock()) {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [key, bucket] of this.hits.entries()) {
      const fresh = bucket.filter((ts) => now - ts < this.windowMs);
      if (fresh.length === 0) this.hits.delete(key);
      else this.hits.set(key, fresh);
    }
  }
}

module.exports = { RateLimiter };
