'use strict';
/**
 * core/processManager.js - مدير عمليات البوتات المستضافة.
 * مسؤول عن: تجهيز مجلد النسخة، تشغيلها، إيقافها، إعادة تشغيلها،
 * جمع السجلات، مراقبة الحالة والذاكرة والتخزين، ومنع تشغيل نسختين لنفس البوت.
 */
const fs = require('fs');
const path = require('path');
const { createDriver } = require('./drivers');
const { createSecretBox } = require('../utils/crypto');
const { appError, AppError } = require('../utils/errors');
const logService = require('../services/logService');
const hostingService = require('../services/hostingService');
const settingsService = require('../services/settingsService');
const crypto = require('crypto');

const RESERVED_ENV = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ']);

/** تثبيت اعتماديات قالب Python داخل مجلد النسخة (بدون صلاحيات نظام) */
function defaultPythonInstall({ reqFile, depsDir, dataDir, pythonBinary, pipPath = '' }) {
  const { execFile } = require('child_process');
  return new Promise((resolve) => {
    execFile(
      pythonBinary,
      ['-m', 'pip', 'install', '-r', reqFile, '--target', depsDir, '--no-input', '--disable-pip-version-check'],
      {
        timeout: 300000,
        maxBuffer: 2 * 1024 * 1024,
        env: { PATH: process.env.PATH || '', HOME: dataDir, PYTHONPATH: [depsDir, pipPath].filter(Boolean).join(path.delimiter), PYTHONUNBUFFERED: '1' },
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, message: String(stderr || error.message).slice(-500) });
          return;
        }
        resolve({ ok: true, output: String(stdout).slice(-500) });
      }
    );
  });
}

class ProcessManager {
  constructor({ db, config, logger, pythonInstaller = null }) {
    this.db = db;
    this.config = config;
    this.logger = logger.child('process-manager');
    this.box = createSecretBox(config.encryptionKey);
    this.locks = new Map();
    this.driver = null;
    this.hosting = null;
    this.monitorTimer = null;
    this.stopping = new Set();
    this.logBuffers = new Map();
    this.flushTimer = null;
    this.restartHistory = new Map();
    // قابل للاستبدال في الاختبارات: تثبيت اعتماديات قوالب Python
    this.pythonInstaller = pythonInstaller;
  }

  /**
   * يثبّت اعتماديات قالب Python مرة واحدة داخل مجلد بيانات النسخة (.deps).
   * لا يُثبَّت شيء داخل مجلد المشروع، ولا تُكتب أي حزمة في نظام المنصة.
   */
  async ensurePythonDeps(template, dataDir, explicitReqFile = null) {
    const templateDir = path.join(this.config.root, 'templates', template.id);
    const reqFile = explicitReqFile || path.join(templateDir, 'requirements.txt');
    const depsDir = path.join(dataDir, '.deps');
    const marker = path.join(depsDir, '.installed');
    if (!fs.existsSync(reqFile)) return { ok: true, skipped: true };
    if (fs.existsSync(marker)) return { ok: true, cached: true };

    fs.mkdirSync(depsDir, { recursive: true });
    const installer = this.pythonInstaller || defaultPythonInstall;
    const result = await installer({
      reqFile,
      depsDir,
      dataDir,
      pipPath: this.config.pythonPipPath || '',
      pythonBinary: this.config.pythonBinary || 'python3',
    });
    if (result && result.ok) {
      try { fs.writeFileSync(marker, new Date().toISOString()); } catch (_) { /* تجاهل */ }
    }
    return result || { ok: false, message: 'فشل غير معروف في التثبيت' };
  }

  /** تهيئة: كشف بنية الاستضافة وإنشاء المشغّل وسجل الخادم */
  init() {
    this.hosting = hostingService.detectHosting(this.config);
    if (!this.hosting.available) {
      this.logger.warn('الاستضافة غير متاحة', { reason: this.hosting.reason });
      this.driver = null;
      return this.hosting;
    }
    this.driver = createDriver(this.hosting.driver, {
      config: this.config,
      logger: this.logger,
      projectRoot: this.config.root,
    });
    this.server = hostingService.ensureDefaultServer(this.db, this.config, this.hosting.driver);
    this.logger.info('تم تفعيل محرك الاستضافة', { driver: this.hosting.driver, server: this.server.name });
    return this.hosting;
  }

  isAvailable() {
    return Boolean(this.hosting && this.hosting.available && this.driver);
  }

  instanceDir(botId) {
    const dir = path.join(this.config.instanceDir, String(botId));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  loadInstance(instanceId) {
    const instance = this.db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(Number(instanceId));
    if (!instance) throw appError('NOT_FOUND', 'نسخة البوت غير موجودة.');
    const bot = this.db.prepare('SELECT * FROM bots WHERE id = ?').get(instance.bot_id);
    if (!bot || bot.status === 'deleted') throw appError('NOT_FOUND', 'البوت غير موجود.');
    const template = this.db.prepare('SELECT * FROM bot_templates WHERE id = ?').get(bot.template_id);
    if (!template) throw appError('NOT_FOUND', 'قالب البوت غير موجود.');
    return { instance, bot, template };
  }

  /**
   * يشتق مفتاحاً خاصاً بالنسخة من مفتاح المنصة.
   * النسخة لا تحصل على مفتاح المنصة، فلا يمكنها فك أسرار المنصة أو توكنات بوتات أخرى.
   */
  deriveInstanceKey(instanceId, botId) {
    return crypto
      .createHmac('sha256', this.config.encryptionKey)
      .update(`shadow-instance:${instanceId}:${botId}`)
      .digest('hex');
  }

  /** هل يُسمح بتشغيل كود مرفوع من المستخدمين؟ (إعداد المنصة) */
  uploadedCodeEnabled() {
    try {
      return settingsService.getBool(this.db, 'uploaded_code_enabled');
    } catch (_) {
      return true;
    }
  }

  /**
   * يبني بيئة نظيفة للعملية الفرعية.
   * لا ترث أي سر من المنصة: لا BOT_TOKEN الرئيسي، ولا ENCRYPTION_KEY، ولا مسار قاعدة المنصة.
   */
  buildEnv({ instance, bot, template, token, dataDir, runtime = null }) {
    const owner = this.db.prepare('SELECT telegram_id, username, first_name FROM users WHERE id = ?').get(bot.user_id) || {};
    const env = {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      HOME: dataDir,
      LANG: process.env.LANG || 'en_US.UTF-8',
      NODE_ENV: 'production',
      TMPDIR: dataDir,
      TZ: this.config.timezone,
      SHADOW_INSTANCE_ID: String(instance.id),
      SHADOW_BOT_ID: String(bot.id),
      SHADOW_USER_ID: String(bot.user_id),
      SHADOW_TEMPLATE_ID: template.id,
      SHADOW_DATA_DIR: dataDir,
      // مفتاح مشتق خاص بالنسخة (ليس مفتاح المنصة)
      SHADOW_INSTANCE_KEY: this.deriveInstanceKey(instance.id, bot.id),
      SHADOW_BOT_TOKEN: token,
      SHADOW_OWNER_TELEGRAM_ID: String(owner.telegram_id || ''),
      SHADOW_OWNER_USERNAME: String(owner.username || ''),
      SHADOW_OWNER_FIRST_NAME: String(owner.first_name || ''),
      SHADOW_BOT_NAME: String(bot.name || ''),
      SHADOW_BOT_USERNAME: String(bot.username || ''),
      SHADOW_MEMORY_LIMIT_MB: String(instance.memory_limit_mb),
      SHADOW_CPU_LIMIT: String(instance.cpu_limit),
      SHADOW_DISK_LIMIT_MB: String(instance.disk_limit_mb),
      SHADOW_UPLOADED_CODE_ENABLED: this.uploadedCodeEnabled() ? '1' : '0',
      SHADOW_PUBLIC_BASE_URL: this.config.publicBaseUrl || '',
      SHADOW_MAX_UPLOAD_MB: String(this.config.maxUploadMb || 20),
      SHADOW_RATE_PER_MINUTE: String(this.config.rateLimitPerMinute || 30),
      SHADOW_LOG_LEVEL: this.config.logLevel,
    };

    // php قد يأتي من صورة الاستضافة أو من نسخة ثابتة جهّزتها المنصة
    if (this.config.phpBinary) env.PHP_BINARY = this.config.phpBinary;

    const effectiveRuntime = runtime || template.runtime;
    if (effectiveRuntime === 'python') {
      env.PYTHONPATH = [
        path.join(dataDir, '.deps'),
        path.join(this.config.root, 'templates', template.id),
        this.config.pythonPipPath || null,
      ].filter(Boolean).join(path.delimiter);
      env.PYTHONUNBUFFERED = '1';
    }

    // أسرار هذا البوت فقط، بعد فكّها في المحرك
    const secrets = this.db.prepare('SELECT name, value_encrypted FROM bot_secrets WHERE bot_id = ?').all(bot.id);
    for (const secret of secrets) {
      try {
        const value = this.box.decrypt(secret.value_encrypted);
        const key = `SHADOW_SECRET_${String(secret.name).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
        // لا نسمح لسر بأن يستبدل متغيراً أساسياً موجوداً في البيئة
        if (!Object.prototype.hasOwnProperty.call(env, key) && !RESERVED_ENV.has(key.replace(/^SHADOW_SECRET_/, ''))) {
          env[key] = value;
        }
      } catch (err) {
        this.logger.warn('تعذر فك تشفير سر للبوت', { botId: bot.id, name: secret.name });
      }
    }
    return env;
  }

  withLock(instanceId, fn) {
    const key = String(instanceId);
    const previous = this.locks.get(key) || Promise.resolve();
    const next = previous.then(fn, fn);
    this.locks.set(key, next.catch(() => {}));
    return next;
  }

  queueLog(instanceId, level, line) {
    const key = String(instanceId);
    if (!this.logBuffers.has(key)) this.logBuffers.set(key, []);
    const buffer = this.logBuffers.get(key);
    if (buffer.length < 200) buffer.push({ level, line });
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flushLogs(), 500);
      if (this.flushTimer.unref) this.flushTimer.unref();
    }
  }

  flushLogs() {
    this.flushTimer = null;
    for (const [instanceId, buffer] of this.logBuffers.entries()) {
      if (!buffer.length) continue;
      try {
        this.db.transaction(() => {
          for (const item of buffer) logService.append(this.db, instanceId, item.level, item.line);
        });
      } catch (err) {
        this.logger.warn('فشل كتابة سجلات النسخة', { error: err.message });
      }
      this.logBuffers.set(instanceId, []);
    }
  }

  classifyLine(stream, line) {
    if (/^\s*\{.*"level"\s*:/.test(line)) {
      try {
        const parsed = JSON.parse(line);
        const level = ['error', 'warn', 'info', 'system'].includes(parsed.level) ? parsed.level : 'info';
        return { level, text: parsed.msg || line };
      } catch (_) { /* ليس JSON */ }
    }
    if (stream === 'stderr' || /\b(error|exception|traceback|fatal)\b/i.test(line)) return { level: 'error', text: line };
    if (/\b(warn|warning)\b/i.test(line)) return { level: 'warn', text: line };
    return { level: 'info', text: line };
  }

  handleLine(instanceId, stream, line) {
    const { level, text } = this.classifyLine(stream, line);
    this.queueLog(instanceId, level, text);
  }

  /** تشغيل نسخة */
  async start(instanceId, { actor = 'system' } = {}) {
    return this.withLock(instanceId, async () => {
      if (!this.isAvailable()) {
        const reason = this.hosting && this.hosting.reason ? this.hosting.reason : 'لا يوجد مشغّل متاح.';
        throw new AppError('HOSTING_UNAVAILABLE', `خدمة الاستضافة غير متاحة حالياً: ${reason}`);
      }
      const { instance, bot, template } = this.loadInstance(instanceId);

      // ملاحظة: isAlive في مشغّل Docker غير متزامن، و Promise دائماً truthy —
      // لذلك يجب await وإلا يُرفض التشغيل قبل تشغيل الحاوية أصلاً.
      const alreadyAlive = this.driver.isAlive ? await this.driver.isAlive(instance.id) : false;
      if (alreadyAlive) {
        throw appError('ALREADY_RUNNING', 'البوت يعمل بالفعل.');
      }
      const runningElsewhere = this.db.prepare(
        "SELECT id FROM bot_instances WHERE bot_id = ? AND status IN ('running', 'starting') AND id != ?"
      ).get(bot.id, instance.id);
      if (runningElsewhere) throw appError('ALREADY_RUNNING', 'هناك نسخة أخرى من نفس البوت قيد التشغيل.');

      const lockFile = path.join(this.instanceDir(bot.id), '.running.lock');
      if (fs.existsSync(lockFile)) {
        const pid = Number(fs.readFileSync(lockFile, 'utf8').trim());
        if (pid && hostingService.isProcessAlive(pid)) {
          throw appError('ALREADY_RUNNING', 'البوت يعمل بالفعل (عملية سابقة).');
        }
        fs.unlinkSync(lockFile);
      }

      let token;
      try {
        token = this.box.decrypt(bot.token_encrypted);
      } catch (err) {
        throw new AppError('INTERNAL', 'تعذر فك تشفير توكن البوت. تحقق من ENCRYPTION_KEY.');
      }

      const dataDir = this.instanceDir(bot.id);
      // زر جاهز: الملف الذي رفعه الأدمن هو البوت، وبيئته من نوع الملف نفسه
      let runtime = template.runtime;
      let entryPath;
      let depsReqFile = null;
      if (template.id === 'factory-button') {
        const settings = (() => { try { return JSON.parse(bot.settings || '{}'); } catch (_) { return {}; } })();
        const button = this.db.prepare('SELECT * FROM factory_buttons WHERE id = ?').get(Number(settings.buttonId));
        if (!button || !button.enabled) throw new AppError('NOT_FOUND', 'هذا الزر غير متاح حالياً.');
        runtime = button.runtime;
        entryPath = path.join(button.dir, button.entry_file);
        if (runtime === 'python') depsReqFile = path.join(button.dir, 'requirements.txt');
      } else {
        entryPath = runtime === 'node'
          ? path.join(this.config.root, 'core', 'instanceRunner.js')
          : path.join(this.config.root, 'templates', template.id, template.entry);
      }

      if (!fs.existsSync(entryPath)) {
        throw new AppError('INTERNAL', `ملف تشغيل القالب غير موجود: ${template.entry}`);
      }

      if (runtime === 'python') {
        const deps = await this.ensurePythonDeps(template, dataDir, depsReqFile);
        if (!deps.ok) {
          const reason = `تعذر تثبيت مكتبات القالب: ${String(deps.message || '').slice(0, 200)}`;
          this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
            .run(reason.slice(0, 500), new Date().toISOString(), instance.id);
          logService.append(this.db, instance.id, 'error', reason);
          throw new AppError('INTERNAL', reason);
        }
        if (!deps.skipped && !deps.cached) {
          logService.append(this.db, instance.id, 'system', 'تم تثبيت مكتبات قالب Python داخل مجلد النسخة');
        }
      }

      this.db.prepare("UPDATE bot_instances SET status = 'starting', last_error = NULL, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), instance.id);
      logService.append(this.db, instance.id, 'system', `بدأ التشغيل بواسطة ${actor} (${template.id})`);

      const env = this.buildEnv({ instance, bot, template, token, dataDir, runtime });
      const spec = {
        instanceId: instance.id,
        botId: bot.id,
        runtime,
        entryPath,
        cwd: dataDir,
        env,
        memoryLimitMb: instance.memory_limit_mb,
        cpuLimit: instance.cpu_limit,
        diskLimitMb: instance.disk_limit_mb,
        networkAllowed: Boolean(instance.network_allowed),
        nodeBinary: this.config.nodeBinary,
        pythonBinary: this.config.pythonBinary,
        phpBinary: this.config.phpBinary,
        onLine: (stream, line) => this.handleLine(instance.id, stream, line),
        onExit: (info) => this.handleExit(instance.id, info),
      };

      let result;
      try {
        result = await this.driver.start(spec);
      } catch (err) {
        this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
          .run(String(err.message).slice(0, 500), new Date().toISOString(), instance.id);
        logService.append(this.db, instance.id, 'error', `فشل التشغيل: ${err.message}`);
        throw new AppError('INTERNAL', `تعذر تشغيل البوت: ${String(err.message).slice(0, 120)}`);
      }

      if (result.pid) {
        try { fs.writeFileSync(lockFile, String(result.pid)); } catch (_) { /* تجاهل */ }
      }

      this.db.prepare(
        "UPDATE bot_instances SET status = 'running', pid = ?, container_id = ?, started_at = ?, stopped_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?"
      ).run(result.pid || null, result.containerId || null, new Date().toISOString(), new Date().toISOString(), instance.id);
      this.db.prepare("UPDATE bots SET status = 'running', updated_at = ? WHERE id = ?").run(new Date().toISOString(), bot.id);

      // نتحقق بعد لحظات أن العملية لم تنتهِ فوراً (توكن خاطئ مثلاً)
      await new Promise((resolve) => setTimeout(resolve, 1800));
      const alive = this.driver.isAlive ? await this.driver.isAlive(instance.id) : true;
      if (!alive) {
        this.flushLogs();
        const recent = logService.list(this.db, instance.id, { limit: 3 })
          .map((row) => String(row.message).slice(0, 120))
          .reverse()
          .join(' | ');
        const reason = recent ? `توقفت العملية فور التشغيل: ${recent}` : 'توقفت العملية فور التشغيل. راجع سجلات الأخطاء.';
        this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
          .run(reason.slice(0, 500), new Date().toISOString(), instance.id);
        this.db.prepare("UPDATE bots SET status = 'error', updated_at = ? WHERE id = ?").run(new Date().toISOString(), bot.id);
        return { ok: false, status: 'error', message: reason, instanceId: instance.id };
      }
      return { ok: true, status: 'running', message: 'تم تشغيل البوت بنجاح.', instanceId: instance.id };
    });
  }

  /** إيقاف نسخة */
  async stop(instanceId, { actor = 'system', silent = false } = {}) {
    return this.withLock(instanceId, async () => {
      const { instance, bot } = this.loadInstance(instanceId);
      this.stopping.add(String(instance.id));
      try {
        if (this.driver && this.driver.stop) await this.driver.stop(instance.id);
      } catch (err) {
        this.logger.warn('خطأ أثناء الإيقاف', { error: err.message });
      } finally {
        this.stopping.delete(String(instance.id));
      }
      const lockFile = path.join(this.instanceDir(bot.id), '.running.lock');
      try { if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile); } catch (_) { /* تجاهل */ }
      this.db.prepare(
        "UPDATE bot_instances SET status = 'stopped', pid = NULL, stopped_at = ?, updated_at = ? WHERE id = ?"
      ).run(new Date().toISOString(), new Date().toISOString(), instance.id);
      this.db.prepare("UPDATE bots SET status = 'stopped', updated_at = ? WHERE id = ?").run(new Date().toISOString(), bot.id);
      if (!silent) logService.append(this.db, instance.id, 'system', `تم الإيقاف بواسطة ${actor}`);
      return { ok: true, status: 'stopped', message: 'تم إيقاف البوت.' };
    });
  }

  async restart(instanceId, { actor = 'system' } = {}) {
    await this.stop(instanceId, { actor, silent: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    const result = await this.start(instanceId, { actor });
    logService.append(this.db, instanceId, 'system', `إعادة تشغيل بواسطة ${actor}`);
    return result;
  }

  handleExit(instanceId, { code, signal, error }) {
    const instance = this.db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(Number(instanceId));
    if (!instance) return;
    const wasStopping = this.stopping.has(String(instanceId));
    const ts = new Date().toISOString();
    this.db.prepare('UPDATE bot_instances SET last_exit_code = ?, pid = NULL, updated_at = ? WHERE id = ?')
      .run(code === null || code === undefined ? null : Number(code), ts, instanceId);

    if (wasStopping) {
      logService.append(this.db, instanceId, 'system', 'توقفت العملية بناءً على طلب الإيقاف');
      return;
    }

    const reason = error ? error.message : `انتهت العملية بالرمز ${code}${signal ? ` (${signal})` : ''}`;
    this.db.prepare("UPDATE bot_instances SET status = 'crashed', last_error = ?, updated_at = ? WHERE id = ?")
      .run(String(reason).slice(0, 500), ts, instanceId);
    this.db.prepare("UPDATE bots SET status = 'error', updated_at = ? WHERE id = ?").run(ts, instance.bot_id);
    logService.append(this.db, instanceId, 'error', `توقف غير متوقع: ${reason}`);

    const history = (this.restartHistory.get(String(instanceId)) || []).filter((t) => Date.now() - t < this.config.restartWindowMs);
    if (history.length >= this.config.maxRestarts) {
      this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ? WHERE id = ?")
        .run('توقف متكرر: تم إيقاف إعادة التشغيل التلقائي. راجع سجلات الأخطاء.', instanceId);
      logService.append(this.db, instanceId, 'error', 'توقف متكرر: تم إيقاف إعادة التشغيل التلقائي');
      return;
    }
    history.push(Date.now());
    this.restartHistory.set(String(instanceId), history);
    this.db.prepare('UPDATE bot_instances SET restart_count = restart_count + 1 WHERE id = ?').run(instanceId);
    setTimeout(() => {
      this.start(instanceId, { actor: 'إعادة تشغيل تلقائية' }).catch((err) => {
        this.logger.warn('فشل إعادة التشغيل التلقائية', { instanceId, error: err.message });
      });
    }, 3000);
  }

  /** فحص واحد لكل النسخ (يُستدعى دورياً) */
  async monitorOnce() {
    if (!this.isAvailable()) return { checked: 0 };
    const rows = this.db.prepare("SELECT * FROM bot_instances WHERE status IN ('running', 'starting', 'crashed')").all();
    let checked = 0;
    for (const instance of rows) {
      checked += 1;
      try {
        const alive = this.driver.isAlive ? await this.driver.isAlive(instance.id) : true;
        if (!alive && instance.status === 'running') {
          // العملية ماتت بدون حدث exit (مثلاً بعد إعادة تشغيل المنصة)
          this.handleExit(instance.id, { code: null, signal: null });
          continue;
        }
        if (!alive) continue;
        const rss = this.driver.treeRssMb
          ? this.driver.treeRssMb(instance.pid)
          : hostingService.readRssMb(instance.pid);
        const dir = path.join(this.config.instanceDir, String(instance.bot_id));
        const sizeMb = this.driver.dirSizeMb ? this.driver.dirSizeMb(dir) : 0;

        // حد عدد العمليات: يمنع تفريخ عمليات لا نهائي في مشغّل العمليات
        const pids = this.driver.treePids ? this.driver.treePids(instance.pid) : 0;
        if (pids > (this.config.maxProcessesPerInstance || 64)) {
          logService.append(this.db, instance.id, 'error', `تجاوز حد عدد العمليات (${pids}) - تم إيقاف النسخة`);
          await this.stop(instance.id, { actor: 'مراقبة الموارد', silent: true });
          this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ? WHERE id = ?")
            .run(`تجاوز حد عدد العمليات: ${pids}`, instance.id);
          continue;
        }

        if (rss > instance.memory_limit_mb * 1.2) {
          logService.append(this.db, instance.id, 'error', `تجاوز حد الذاكرة (${rss}MB > ${instance.memory_limit_mb}MB) - تم إيقاف النسخة`);
          await this.stop(instance.id, { actor: 'مراقبة الموارد', silent: true });
          this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ? WHERE id = ?")
            .run(`تجاوز حد الذاكرة: ${rss}MB`, instance.id);
          continue;
        }
        if (instance.disk_limit_mb && sizeMb > instance.disk_limit_mb) {
          logService.append(this.db, instance.id, 'error', `تجاوز حد التخزين (${sizeMb}MB > ${instance.disk_limit_mb}MB) - تم إيقاف النسخة`);
          await this.stop(instance.id, { actor: 'مراقبة الموارد', silent: true });
          this.db.prepare("UPDATE bot_instances SET status = 'error', last_error = ? WHERE id = ?")
            .run(`تجاوز حد التخزين: ${sizeMb}MB`, instance.id);
          continue;
        }

        this.db.prepare('UPDATE bot_instances SET memory_rss_mb = ?, last_health_check = ? WHERE id = ?')
          .run(rss, new Date().toISOString(), instance.id);
      } catch (err) {
        this.logger.warn('خطأ في فحص نسخة', { instanceId: instance.id, error: err.message });
      }
    }
    try { logService.pruneAll(this.db, this.config.maxLogLinesPerInstance); } catch (_) { /* تجاهل */ }
    return { checked };
  }

  startMonitor() {
    if (this.monitorTimer) return;
    this.monitorTimer = setInterval(() => {
      this.monitorOnce().catch((err) => this.logger.error('فشل فحص المراقبة', { error: err.message }));
    }, this.config.monitorIntervalMs);
    if (this.monitorTimer.unref) this.monitorTimer.unref();
  }

  stopMonitor() {
    if (this.monitorTimer) clearInterval(this.monitorTimer);
    this.monitorTimer = null;
  }

  /** مطابقة الحالة عند إقلاع المنصة */
  async reconcile() {
    const rows = this.db.prepare("SELECT * FROM bot_instances WHERE status IN ('running', 'starting')").all();
    const resumed = [];
    for (const instance of rows) {
      const alive = instance.pid ? hostingService.isProcessAlive(instance.pid) : false;
      if (!alive) {
        this.db.prepare("UPDATE bot_instances SET status = 'stopped', pid = NULL, stopped_at = ?, updated_at = ? WHERE id = ?")
          .run(new Date().toISOString(), new Date().toISOString(), instance.id);
        this.db.prepare("UPDATE bots SET status = 'stopped', updated_at = ? WHERE id = ?").run(new Date().toISOString(), instance.bot_id);
        resumed.push({ instanceId: instance.id, action: 'marked_stopped' });
      }
    }
    return resumed;
  }

  /** تشغيل كل النسخ التي كانت تعمل قبل إعادة تشغيل المنصة */
  async autostart() {
    if (!this.config.autoStartOnBoot) return [];
    const rows = this.db.prepare(
      "SELECT i.* FROM bot_instances i JOIN bots b ON b.id = i.bot_id WHERE i.status IN ('stopped', 'crashed') AND b.status != 'deleted'"
    ).all();
    const results = [];
    for (const instance of rows) {
      try {
        const result = await this.start(instance.id, { actor: 'بدء تلقائي' });
        results.push({ instanceId: instance.id, ...result });
      } catch (err) {
        results.push({ instanceId: instance.id, ok: false, message: err.message });
      }
    }
    return results;
  }

  async status(instanceId) {
    const instance = this.db.prepare('SELECT * FROM bot_instances WHERE id = ?').get(Number(instanceId));
    if (!instance) return null;
    const alive = this.driver && this.driver.isAlive ? await this.driver.isAlive(instance.id) : false;
    return {
      id: instance.id,
      status: instance.status,
      alive,
      pid: instance.pid,
      rssMb: hostingService.readRssMb(instance.pid),
      startedAt: instance.started_at,
      uptimeMs: instance.started_at ? Date.now() - new Date(instance.started_at).getTime() : 0,
      restartCount: instance.restart_count,
      lastError: instance.last_error,
      memoryLimitMb: instance.memory_limit_mb,
      cpuLimit: instance.cpu_limit,
      diskLimitMb: instance.disk_limit_mb,
    };
  }

  async shutdown() {
    this.stopMonitor();
    this.flushLogs();
    if (this.driver && this.driver.stopAll) await this.driver.stopAll();
  }
}

module.exports = { ProcessManager };
