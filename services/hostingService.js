'use strict';
/**
 * services/hostingService.js - كشف بنية الاستضافة المتاحة على هذا الخادم.
 * لا يبدأ أي شيء إن لم تكن البنية متاحة، ويعيد سبباً واضحاً بالعربية.
 */
const fs = require('fs');
const { execFileSync } = require('child_process');

function commandExists(binary, args = ['--version']) {
  try {
    execFileSync(binary, args, { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (_) {
    return false;
  }
}

function detectRuntimes(config) {
  return {
    node: commandExists(config.nodeBinary || 'node', ['--version']),
    python: commandExists(config.pythonBinary || 'python3', ['--version']),
  };
}

function dockerAvailable() {
  return commandExists('docker', ['version', '--format', '{{.Server.Version}}']);
}

/**
 * @returns {{available: boolean, driver: 'process'|'docker'|null, reason: string, runtimes: object}}
 */
function detectHosting(config, options = {}) {
  const runtimes = options.runtimes || detectRuntimes(config);
  const mode = config.hostingMode;

  if (mode === 'disabled') {
    return { available: false, driver: null, runtimes, reason: 'الاستضافة معطّلة بإعداد HOSTING_MODE=disabled.' };
  }

  const hasRuntime = runtimes.node || runtimes.python;
  if (!hasRuntime) {
    return { available: false, driver: null, runtimes, reason: 'لا يوجد Node.js ولا Python على الخادم لتشغيل البوتات.' };
  }

  if (mode === 'docker' || (mode === 'auto' && config.dockerEnabled !== 'false' && dockerAvailable())) {
    if (dockerAvailable()) {
      return { available: true, driver: 'docker', runtimes, reason: 'الاستضافة متاحة عبر Docker (عزل على مستوى الحاوية — لم يُتحقق تشغيلياً في بيئة التطوير).' };
    }
    return {
      available: false,
      driver: null,
      runtimes,
      reason: 'Docker غير متاح على الخادم. استخدم HOSTING_MODE=process أو ثبّت Docker.',
    };
  }

  return {
    available: true,
    driver: 'process',
    runtimes,
    reason: 'الاستضافة متاحة عبر عمليات منفصلة (child processes) مع حدود ومراقبة.',
  };
}

/** يضمن وجود سجل خادم افتراضي واحد على الأقل */
function ensureDefaultServer(db, config, driver) {
  const existing = db.prepare('SELECT * FROM hosting_servers ORDER BY id LIMIT 1').get();
  if (existing) return existing;
  const result = db.prepare(
    'INSERT INTO hosting_servers (name, driver, max_instances, max_memory_mb, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    driver === 'docker' ? 'خادم Docker المحلي' : 'الخادم المحلي',
    driver || 'process',
    Math.max(1, Math.floor((config.maxMemoryMb * 4) / config.defaultMemoryMb)),
    config.maxMemoryMb,
    'online',
    new Date().toISOString()
  );
  return db.prepare('SELECT * FROM hosting_servers WHERE id = ?').get(result.lastInsertRowid);
}

function listServers(db) {
  return db.prepare('SELECT * FROM hosting_servers ORDER BY id').all();
}

function setServerStatus(db, serverId, status) {
  db.prepare('UPDATE hosting_servers SET status = ? WHERE id = ?').run(status, Number(serverId));
}

function countInstancesOnServer(db, serverId) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM bot_instances WHERE hosting_server_id = ?').get(Number(serverId)).c);
}

/** استهلاك الذاكرة الفعلي لعملية (Linux فقط) */
function readRssMb(pid) {
  if (!pid) return 0;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
    if (!match) return 0;
    return Math.round((Number(match[1]) / 1024) * 10) / 10;
  } catch (_) {
    return 0;
  }
}

function isProcessAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

module.exports = {
  detectRuntimes,
  detectHosting,
  dockerAvailable,
  ensureDefaultServer,
  listServers,
  setServerStatus,
  countInstancesOnServer,
  readRssMb,
  isProcessAlive,
  commandExists,
};
