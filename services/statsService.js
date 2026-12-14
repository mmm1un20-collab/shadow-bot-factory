'use strict';
/**
 * services/statsService.js - إحصائيات المنصة للوحة الأدمن.
 */

function overview(db) {
  const one = (sql, ...params) => Number(db.prepare(sql).get(...params).c || 0);
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  return {
    users: one('SELECT COUNT(*) AS c FROM users'),
    bannedUsers: one('SELECT COUNT(*) AS c FROM users WHERE is_banned = 1'),
    bots: one("SELECT COUNT(*) AS c FROM bots WHERE status != 'deleted'"),
    runningBots: one("SELECT COUNT(*) AS c FROM bot_instances WHERE status = 'running'"),
    stoppedBots: one("SELECT COUNT(*) AS c FROM bot_instances WHERE status IN ('stopped', 'created')"),
    crashedBots: one("SELECT COUNT(*) AS c FROM bot_instances WHERE status IN ('crashed', 'error')"),
    templates: one('SELECT COUNT(*) AS c FROM bot_templates'),
    enabledTemplates: one('SELECT COUNT(*) AS c FROM bot_templates WHERE enabled = 1'),
    pendingRequests: one("SELECT COUNT(*) AS c FROM creation_requests WHERE status = 'pending'"),
    errors24h: one("SELECT COUNT(*) AS c FROM bot_logs WHERE level = 'error' AND created_at >= ?", dayAgo),
    memoryMb: Number(db.prepare('SELECT COALESCE(SUM(memory_rss_mb), 0) AS c FROM bot_instances').get().c || 0),
  };
}

module.exports = { overview };
