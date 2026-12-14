'use strict';
/**
 * utils/logger.js - سجلات منظمة مع تنقية الأسرار وإعادة توجيه للملفات.
 */
const fs = require('fs');
const path = require('path');

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

// أنماط الأسرار التي يجب ألا تظهر في أي سجل
const SECRET_PATTERNS = [
  /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g, // توكن بوت تيليجرام
  /\b(sk|rk)-[A-Za-z0-9_-]{16,}\b/g, // مفاتيح مزودي AI
  /\bAIza[0-9A-Za-z_-]{30,}\b/g, // مفاتيح Google
  /("?(?:token|api[_-]?key|password|secret|authorization)"?\s*[:=]\s*")([^"]{6,})(")/gi,
];

function redact(value) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : String(value);
  text = text.replace(SECRET_PATTERNS[0], '[TOKEN_REDACTED]');
  text = text.replace(SECRET_PATTERNS[1], '[KEY_REDACTED]');
  text = text.replace(SECRET_PATTERNS[2], '[KEY_REDACTED]');
  text = text.replace(SECRET_PATTERNS[3], '$1[REDACTED]$3');
  return text;
}

function createLogger(options = {}) {
  const level = options.level || process.env.LOG_LEVEL || 'info';
  const threshold = LEVELS[level] ?? LEVELS.info;
  const logDir = options.logDir || null;
  const scope = options.scope || 'app';
  let stream = null;

  if (logDir) {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      stream = fs.createWriteStream(path.join(logDir, `${day}.log`), { flags: 'a' });
    } catch (err) {
      stream = null;
    }
  }

  function write(levelName, message, meta) {
    if ((LEVELS[levelName] ?? 2) > threshold) return;
    const entry = {
      ts: new Date().toISOString(),
      level: levelName,
      scope,
      msg: redact(message),
    };
    if (meta && typeof meta === 'object') {
      const safe = {};
      for (const [k, v] of Object.entries(meta)) {
        safe[k] = typeof v === 'string' ? redact(v) : v;
      }
      entry.meta = safe;
    }
    const line = JSON.stringify(entry);
    if (levelName === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
    if (stream) {
      try { stream.write(line + '\n'); } catch (_) { /* تجاهل فشل الكتابة */ }
    }
  }

  return {
    level,
    error: (msg, meta) => write('error', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    debug: (msg, meta) => write('debug', msg, meta),
    child: (childScope) => createLogger({ level, logDir, scope: `${scope}:${childScope}` }),
    redact,
    close: () => { if (stream) stream.end(); },
  };
}

const logger = createLogger({ scope: 'shadow' });

module.exports = { createLogger, logger, redact };
