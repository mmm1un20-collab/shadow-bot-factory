'use strict';
/**
 * core/drivers/dockerDriver.js - تشغيل النسخة داخل حاوية Docker معزولة.
 * يتطلب Docker على الخادم. يُستخدم تلقائياً إذا كان HOSTING_MODE=auto/docker وDocker متاح.
 * ملاحظة: في بيئات لا يوجد بها Docker يعمل المشغّل processDriver بدلاً منه.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

function runDocker(args, { timeout = 30000 } = {}) {
  return new Promise((resolve) => {
    execFile('docker', args, { timeout }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim(), error });
    });
  });
}

class DockerDriver {
  constructor({ config, logger, projectRoot, run = null }) {
    this.name = 'docker';
    this.config = config;
    this.logger = logger;
    this.projectRoot = projectRoot;
    // قابل للاستبدال في الاختبارات (لا حاجة لـ Docker حقيقي)
    this.run = typeof run === 'function' ? run : runDocker;
    this.buildContextDir = config.dockerBuildContextDir || path.join(require('os').tmpdir(), 'shadow-runtime-context');
    this.started = new Map(); // instanceId -> { containerId, name, startedAt }
    // صورة التشغيل: تحتوي كود التشغيل فقط، ولا تحتوي .env ولا أسرار ولا بيانات
    this.runtimeImage = config.dockerImageRuntime || 'shadow-bot-factory-runtime:latest';
    this.imageNode = config.dockerImageNode || 'node:22-alpine';
    this.imagePython = config.dockerImagePython || 'python:3.12-alpine';
  }

  containerName(instanceId) {
    return `shadow-instance-${instanceId}`;
  }

  /**
   * يبني سياق بناء معزولاً: نسخ ملفات التشغيل فقط إلى مجلد مؤقت.
   * لا يُستخدم جذر المشروع كسياق، فلا يمكن للبناء أن يلتقط .env أو data أو tests.
   */
  prepareBuildContext() {
    const staging = this.buildContextDir;
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });

    const files = ['package.json', 'package-lock.json', 'config.js', 'index.js'];
    const dirs = ['core', 'utils', 'database', 'services', 'templates'];
    for (const file of files) {
      const source = path.join(this.projectRoot, file);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(staging, file));
    }
    for (const dir of dirs) {
      const source = path.join(this.projectRoot, dir);
      if (fs.existsSync(source)) fs.cpSync(source, path.join(staging, dir), { recursive: true });
    }
    // ملف البناء يُوضع باسم Dockerfile داخل السياق نفسه
    const dockerfile = path.join(this.projectRoot, 'docker', 'Dockerfile.runtime');
    if (!fs.existsSync(dockerfile)) {
      throw new Error('ملف docker/Dockerfile.runtime غير موجود.');
    }
    fs.copyFileSync(dockerfile, path.join(staging, 'Dockerfile'));
    // حماية إضافية: لا توجد أي ملفات أسرار في سياق البناء
    for (const forbidden of ['.env', '.env.local', 'data', 'tests', 'node_modules']) {
      const target = path.join(staging, forbidden);
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
    }
    return staging;
  }

  /** يتحقق من وجود صورة التشغيل ويبنيها إن لزم (مرة واحدة) */
  async ensureRuntimeImage() {
    const exists = await this.run(['image', 'inspect', this.runtimeImage]);
    if (exists.ok) return true;
    const staging = this.prepareBuildContext();
    this.logger.info('بناء صورة تشغيل البوتات المستضافة', { image: this.runtimeImage, context: staging });
    const build = await this.run(['build', '-f', path.join(staging, 'Dockerfile'), '-t', this.runtimeImage, staging], { timeout: 600000 });
    if (!build.ok) throw new Error(`فشل بناء صورة التشغيل: ${build.stderr || (build.error && build.error.message) || 'خطأ غير معروف'}`);
    return true;
  }

  async start(spec) {
    const name = this.containerName(spec.instanceId);
    await this.run(['rm', '-f', name]);

    const isPython = spec.runtime === 'python';
    let image;
    let command;
    let entry;
    if (isPython) {
      // قوالب Python (إن وُجدت) تحتاج صورة Python؛ تُركّب النسخة مجلد بياناتها فقط
      image = this.imagePython;
      command = 'python3';
      entry = '/data/entry.py';
      const target = path.join(spec.cwd, 'entry.py');
      fs.copyFileSync(spec.entryPath, target);
    } else {
      await this.ensureRuntimeImage();
      image = this.runtimeImage;
      command = 'node';
      entry = '/app/core/instanceRunner.js';
    }

    // ملف المتغيرات خارج المجلد المركّب (لا أسرار داخل مجلد النسخة) وبصلاحيات 0600
    const envDir = path.join(require('os').tmpdir(), 'shadow-env');
    fs.mkdirSync(envDir, { recursive: true, mode: 0o700 });
    const envFile = path.join(envDir, `instance-${spec.instanceId}.env`);
    const allowed = Object.keys(spec.env).filter((key) => key.startsWith('SHADOW_') || ['PATH', 'NODE_ENV', 'LANG', 'TZ'].includes(key));
    const envLines = allowed.map((key) => `${key}=${String(spec.env[key]).replace(/\n/g, ' ')}`);
    fs.writeFileSync(envFile, envLines.join('\n') + '\n', { mode: 0o600 });

    const args = [
      'run', '-d',
      '--name', name,
      '--memory', `${spec.memoryLimitMb}m`,
      '--memory-swap', `${spec.memoryLimitMb}m`,
      '--cpus', String(spec.cpuLimit),
      '--pids-limit', '128',
      '--network', spec.networkAllowed ? 'bridge' : 'none',
      // تقييدات صلاحيات: لا قدرات إضافية، لا تصعيد صلاحيات، جذر للقراءة فقط + /tmp مؤقت
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges:true',
      '--read-only',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--env-file', envFile,
      // مجلد بيانات النسخة فقط — لا مجلد المشروع، ولا .env، ولا قاعدة المنصة
      '-v', `${spec.cwd}:/data`,
      '-w', '/data',
      '--label', `shadow.instance=${spec.instanceId}`,
      image,
      command, entry,
    ];

    let result;
    try {
      result = await this.run(args);
    } finally {
      try { fs.unlinkSync(envFile); } catch (_) { /* تجاهل */ }
    }
    if (!result.ok) throw new Error(`فشل تشغيل الحاوية: ${result.stderr || (result.error && result.error.message) || 'خطأ غير معروف'}`);

    const containerId = result.stdout;
    this.started.set(spec.instanceId, { containerId, name, startedAt: Date.now() });
    return { pid: null, containerId };
  }

  async stop(instanceId) {
    const record = this.started.get(instanceId);
    const name = (record && record.name) || this.containerName(instanceId);
    await this.run(['stop', '--time', '8', name]);
    await this.run(['rm', '-f', name]);
    this.started.delete(instanceId);
    return true;
  }

  async isAlive(instanceId) {
    const name = this.containerName(instanceId);
    const result = await this.run(['inspect', '-f', '{{.State.Running}}', name]);
    return result.ok && result.stdout === 'true';
  }

  async logs(instanceId, lines = 50) {
    const name = this.containerName(instanceId);
    const result = await this.run(['logs', '--tail', String(lines), name]);
    return `${result.stdout}\n${result.stderr}`.trim();
  }

  async stopAll() {
    for (const instanceId of Array.from(this.started.keys())) {
      try { await this.stop(instanceId); } catch (_) { /* تجاهل */ }
    }
  }
}

module.exports = { DockerDriver, runDocker };
