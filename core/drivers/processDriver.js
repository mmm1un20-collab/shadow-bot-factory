'use strict';
/**
 * core/drivers/processDriver.js - تشغيل نسخة كعملية فرعية منفصلة مع حدود ومراقبة.
 * هذا المشغّل لا يحتاج Docker ويعمل على أي خادم Linux/Unix.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

class ProcessDriver {
  constructor({ config, logger }) {
    this.name = 'process';
    this.config = config;
    this.logger = logger;
    this.processes = new Map(); // instanceId -> { child, startedAt, stopping }
  }

  buildCommand(spec) {
    if (spec.runtime === 'python') {
      return { cmd: spec.pythonBinary || this.config.pythonBinary || 'python3', args: [spec.entryPath] };
    }
    if (spec.runtime === 'php') {
      return { cmd: spec.phpBinary || this.config.phpBinary || 'php', args: [spec.entryPath] };
    }
    return { cmd: spec.nodeBinary || this.config.nodeBinary || 'node', args: [spec.entryPath] };
  }

  /**
   * @param {object} spec { instanceId, runtime, entryPath, cwd, env, onLine, onExit }
   */
  start(spec) {
    if (this.processes.has(spec.instanceId)) {
      const existing = this.processes.get(spec.instanceId);
      if (existing.child && existing.child.exitCode === null) {
        throw new Error('النسخة تعمل بالفعل');
      }
      this.processes.delete(spec.instanceId);
    }

    fs.mkdirSync(spec.cwd, { recursive: true });
    const { cmd, args } = this.buildCommand(spec);
    const child = spawn(cmd, args, {
      cwd: spec.cwd,
      env: spec.env,
      detached: true, // مجموعة عمليات مستقلة حتى يمكن قتل الشجرة كاملة
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const record = { child, startedAt: Date.now(), stopping: false };
    this.processes.set(spec.instanceId, record);

    const attach = (stream, name) => {
      let buffer = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) spec.onLine(name, line);
          index = buffer.indexOf('\n');
        }
        if (buffer.length > 8000) {
          spec.onLine(name, buffer.slice(0, 8000));
          buffer = '';
        }
      });
      stream.on('end', () => {
        if (buffer.trim()) spec.onLine(name, buffer.trim());
      });
    };
    attach(child.stdout, 'stdout');
    attach(child.stderr, 'stderr');

    child.on('error', (err) => {
      spec.onLine('stderr', `فشل تشغيل العملية: ${err.message}`);
      if (spec.onExit) spec.onExit({ code: null, signal: null, error: err });
    });

    child.on('exit', (code, signal) => {
      this.processes.delete(spec.instanceId);
      if (spec.onExit) spec.onExit({ code, signal });
    });

    return { pid: child.pid, containerId: null };
  }

  async stop(instanceId) {
    const record = this.processes.get(instanceId);
    if (!record || !record.child) return false;
    record.stopping = true;
    const { child } = record;
    const pid = child.pid;
    try {
      process.kill(-pid, 'SIGTERM'); // قتل مجموعة العمليات كاملة
    } catch (_) {
      try { child.kill('SIGTERM'); } catch (_) { /* تجاهل */ }
    }
    const deadline = Date.now() + (this.config.stopGraceMs || 6000);
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch (_) {
      try { child.kill('SIGKILL'); } catch (_) { /* تجاهل */ }
    }
    this.processes.delete(instanceId);
    return true;
  }

  isAlive(instanceId) {
    const record = this.processes.get(instanceId);
    return Boolean(record && record.child && record.child.exitCode === null && record.child.signalCode === null);
  }

  pidOf(instanceId) {
    const record = this.processes.get(instanceId);
    return record && record.child ? record.child.pid : null;
  }

  /**
   * مجموع ذاكرة العملية وكل أبنائها (شجرة العمليات) بالميجابايت.
   * ضروري لأن بوت الاستضافة يشغّل مشاريع المستخدمين كأبناء، وحد الذاكرة يجب أن يغطيهم.
   * يعمل على Linux عبر /proc؛ يعيد null على الأنظمة الأخرى.
   */
  treeRssMb(pid) {
    if (!pid) return 0;
    const readPid = (p) => {
      try {
        const status = fs.readFileSync(`/proc/${p}/status`, 'utf8');
        const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
        return match ? Number(match[1]) / 1024 : 0;
      } catch (_) {
        return 0;
      }
    };
    const childrenOf = (p) => {
      try {
        const raw = fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim();
        return raw ? raw.split(/\s+/).map(Number).filter(Boolean) : [];
      } catch (_) {
        return [];
      }
    };
    let total = 0;
    const queue = [Number(pid)];
    const seen = new Set();
    while (queue.length && seen.size < 64) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      total += readPid(current);
      for (const child of childrenOf(current)) queue.push(child);
    }
    return Math.round(total * 10) / 10;
  }

  /** عدد العمليات في شجرة العملية (لمنع تفريخ عمليات لا نهائي) */
  treePids(pid) {
    if (!pid) return 0;
    const childrenOf = (p) => {
      try {
        const raw = fs.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim();
        return raw ? raw.split(/\s+/).map(Number).filter(Boolean) : [];
      } catch (_) {
        return [];
      }
    };
    const seen = new Set();
    const queue = [Number(pid)];
    while (queue.length && seen.size < 1024) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      for (const child of childrenOf(current)) queue.push(child);
    }
    return seen.size;
  }

  /** حجم مجلد بيانات النسخة بالميجابايت (لتطبيق حد التخزين) */
  dirSizeMb(dir) {
    let total = 0;
    const walk = (current, depth) => {
      if (depth > 6) return;
      let entries;
      try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch (_) { return; }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        try {
          if (entry.isDirectory()) walk(full, depth + 1);
          else if (entry.isFile()) total += fs.statSync(full).size;
        } catch (_) { /* تجاهل */ }
      }
    };
    walk(dir, 0);
    return Math.round((total / 1024 / 1024) * 10) / 10;
  }

  async stopAll() {
    for (const instanceId of Array.from(this.processes.keys())) {
      try { await this.stop(instanceId); } catch (_) { /* تجاهل */ }
    }
  }
}

module.exports = { ProcessDriver };
