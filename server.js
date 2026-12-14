'use strict';
/**
 * server.js - نقطة الدخول عند النشر على Render (أو أي منصة تتطلب منفذاً مفتوحاً).
 * 1) يفتح خادم HTTP صغيراً على PORT حتى ترى المنصة منفذاً مفتوحاً وفحص صحة ناجحاً.
 * 2) ثم يشغّل منصة SHADOW BOT FACTORY كما هي.
 * لا يحتوي أي أسرار.
 */
const http = require('http');
const { main } = require('./index');

const PORT = parseInt(process.env.PORT || '10000', 10);
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      service: 'shadow-bot-factory',
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.on('error', (err) => {
  console.error('[health] تعذر فتح المنفذ', err && err.message ? err.message : err);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('[health] HTTP server listening on 0.0.0.0:' + PORT);
});

main().catch((err) => {
  console.error('[main] فشل تشغيل المنصة', err && err.stack ? err.stack : err);
  process.exit(1);
});
