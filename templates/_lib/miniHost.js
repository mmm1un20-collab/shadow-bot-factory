'use strict';
/**
 * templates/_lib/miniHost.js - محرك استضافة مصغّر يعمل داخل بوت مستضاف.
 *
 * يمنح البوت الناتج قدرة استضافة حقيقية:
 *   - استقبال ملف .py/.js أو أرشيف .zip من أي مستخدم
 *   - استخراج آمن في مجلد خاص بكل مستخدم (عزل بين المستخدمين)
 *   - تثبيت الاعتماديات (requirements.txt / package.json) مرة واحدة
 *   - تشغيل المشروع كعملية فرعية منفصلة مع سجلات وحدود
 *   - إيقاف / إعادة تشغيل / حذف مع تحقق ملكية قبل كل عملية
 *
 * كل الحالة في قاعدة بيانات النسخة (ctx.db) وكل الملفات داخل ctx.instance.dataDir.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');
const { extractZip, isZip } = require('./zip');
const { MemorySessions } = require('./session');

const MAX_PROJECTS_PER_USER = 3;
const MAX_PROJECTS_TOTAL = 20;
const MAX_LOGS_PER_PROJECT = 200;
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

const RUNTIME_CONFIG = {
  python: {
    label: 'Python',
    entryCandidates: ['main.py', 'bot.py', 'app.py', 'run.py', 'start.py'],
    extensions: ['.py'],
    installFile: 'requirements.txt',
    binary: 'python3',
  },
  node: {
    label: 'Node.js',
    entryCandidates: ['index.js', 'bot.js', 'main.js', 'app.js', 'server.js'],
    extensions: ['.js', '.cjs', '.mjs'],
    installFile: 'package.json',
    binary: 'node',
  },
  php: {
    label: 'PHP',
    entryCandidates: ['index.php', 'bot.php', 'main.php', 'app.php', 'run.php'],
    extensions: ['.php'],
    installFile: 'composer.json',
    binary: 'php',
  },
};

function nowIso() {
  return new Date().toISOString();
}

function safeSegment(value) {
  return String(value || '')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 40) || 'project';
}

function isAllowedFile(fileName, runtime) {
  const config = RUNTIME_CONFIG[runtime];
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.zip') return true;
  return config.extensions.includes(ext);
}

function detectEntry(dir, runtime, files = null) {
  const config = RUNTIME_CONFIG[runtime];
  const list = files || fs.readdirSync(dir);
  for (const candidate of config.entryCandidates) {
    if (list.includes(candidate)) return candidate;
  }
  const single = list.filter((f) => config.extensions.includes(path.extname(f).toLowerCase()));
  if (single.length === 1) return single[0];
  // مشروع داخل مجلد واحد (شائع في أرشيفات GitHub)
  const dirs = list.filter((f) => {
    try { return fs.statSync(path.join(dir, f)).isDirectory(); } catch (_) { return false; }
  });
  if (dirs.length === 1) {
    const nested = path.join(dir, dirs[0]);
    const nestedEntry = detectEntry(nested, runtime);
    return nestedEntry ? path.join(dirs[0], nestedEntry) : null;
  }
  return null;
}

function downloadHttps(url, maxBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 60000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`فشل التحميل (HTTP ${res.statusCode})`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          reject(new Error('حجم الملف أكبر من الحد المسموح'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: INSTALL_TIMEOUT_MS, maxBuffer: 1024 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error && error.code ? error.code : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), message: error ? error.message : '' });
    });
  });
}

class MiniHost {
  /**
   * @param {object} params
   * @param {object} params.bot كائن Telegraf الخاص بالنسخة (يملك توكن البوت)
   * @param {object} params.ctx واجهة القالب (instance, db, logger, config, crypto, repos)
   * @param {'python'|'node'} params.runtime
   * @param {object} [params.overrides] للاختبار: download, validateToken, spawnProcess, install
   */
  constructor({ bot, ctx, runtime, overrides = {} }) {
    this.bot = bot;
    this.ctx = ctx;
    this.runtime = runtime;
    this.config = RUNTIME_CONFIG[runtime];
    if (!this.config) throw new Error(`بيئة تشغيل غير مدعومة: ${runtime}`);
    this.sessions = new MemorySessions();
    this.processes = new Map(); // projectId -> child
    this.download = overrides.download || downloadHttps;
    this.validateToken = overrides.validateToken || this.defaultValidateToken.bind(this);
    this.spawnProcess = overrides.spawnProcess || spawn;
    this.install = overrides.install || this.defaultInstall.bind(this);
    this.rootDir = path.join(ctx.instance.dataDir, 'projects');
    fs.mkdirSync(this.rootDir, { recursive: true });
    this.initSchema();
    this.reconcile();
  }

  initSchema() {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL,
        dir TEXT NOT NULL,
        entry TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        token_enc TEXT,
        pid INTEGER,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        line TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  /** أي مشروع كان "يعمل" قبل إعادة تشغيل البوت أصبح متوقفاً (عملية الأب انتهت) */
  reconcile() {
    const rows = this.ctx.db.all("SELECT id FROM projects WHERE status = 'running'");
    for (const row of rows) {
      this.ctx.db.run("UPDATE projects SET status = 'stopped', pid = NULL, updated_at = ? WHERE id = ?", nowIso(), row.id);
      this.addLog(row.id, 'تم إيقاف المشروع لأن البوت المستضيف أُعيد تشغيله.');
    }
  }

  // ---------- استعلامات ----------
  getProject(id) {
    return this.ctx.db.get('SELECT * FROM projects WHERE id = ?', Number(id));
  }

  listProjects(ownerId) {
    return this.ctx.db.all('SELECT * FROM projects WHERE owner_id = ? ORDER BY id DESC', String(ownerId));
  }

  countProjects(ownerId) {
    const row = this.ctx.db.get('SELECT COUNT(*) AS c FROM projects WHERE owner_id = ?', String(ownerId));
    return row ? Number(row.c) : 0;
  }

  countAll() {
    const row = this.ctx.db.get('SELECT COUNT(*) AS c FROM projects');
    return row ? Number(row.c) : 0;
  }

  isBotOwner(telegramId) {
    return this.ctx.repos.bots.isOwner(telegramId);
  }

  /** يتحقق أن المستخدم يملك المشروع أو أنه مالك البوت */
  assertAccess(project, telegramId) {
    if (!project) {
      const err = new Error('المشروع غير موجود.');
      err.code = 'NOT_FOUND';
      throw err;
    }
    if (String(project.owner_id) !== String(telegramId) && !this.isBotOwner(telegramId)) {
      const err = new Error('هذا المشروع ليس لك.');
      err.code = 'FORBIDDEN';
      throw err;
    }
    return true;
  }

  addLog(projectId, line) {
    const text = String(line || '').slice(0, 500);
    if (!text.trim()) return;
    this.ctx.db.run('INSERT INTO project_logs (project_id, line, created_at) VALUES (?, ?, ?)', Number(projectId), text, nowIso());
    const row = this.ctx.db.get('SELECT COUNT(*) AS c FROM project_logs WHERE project_id = ?', Number(projectId));
    if (row && Number(row.c) > MAX_LOGS_PER_PROJECT) {
      this.ctx.db.run(
        'DELETE FROM project_logs WHERE project_id = ? AND id NOT IN (SELECT id FROM project_logs WHERE project_id = ? ORDER BY id DESC LIMIT ?)',
        Number(projectId), Number(projectId), MAX_LOGS_PER_PROJECT
      );
    }
  }

  logs(projectId, limit = 20) {
    return this.ctx.db.all('SELECT line FROM project_logs WHERE project_id = ? ORDER BY id DESC LIMIT ?', Number(projectId), Number(limit))
      .map((row) => row.line)
      .reverse();
  }

  // ---------- إنشاء مشروع ----------
  async createProject({ ownerId, name, buffer, fileName }) {
    if (!isAllowedFile(fileName, this.runtime)) {
      const err = new Error(`صيغة الملف غير مدعومة. المسموح: ${this.config.extensions.join(', ')} أو .zip`);
      err.code = 'VALIDATION';
      throw err;
    }
    if (this.countProjects(ownerId) >= MAX_PROJECTS_PER_USER) {
      const err = new Error(`وصلت للحد الأقصى (${MAX_PROJECTS_PER_USER}) من المشاريع. احذف مشروعاً أولاً.`);
      err.code = 'QUOTA';
      throw err;
    }
    if (this.countAll() >= MAX_PROJECTS_TOTAL) {
      const err = new Error('هذا البوت وصل للحد الأقصى من المشاريع. حاول لاحقاً.');
      err.code = 'QUOTA';
      throw err;
    }

    const base = safeSegment(path.basename(String(fileName), path.extname(String(fileName))));
    const dirName = `${base}-${Date.now().toString(36)}`;
    const dir = path.join(this.rootDir, String(ownerId), dirName);
    fs.mkdirSync(dir, { recursive: true });

    if (path.extname(String(fileName)).toLowerCase() === '.zip' || isZip(buffer)) {
      extractZip(buffer, dir, { maxTotalBytes: 50 * 1024 * 1024, maxEntries: 500 });
    } else {
      fs.writeFileSync(path.join(dir, path.basename(String(fileName))), buffer);
    }

    const entry = detectEntry(dir, this.runtime);
    if (!entry) {
      fs.rmSync(dir, { recursive: true, force: true });
      const err = new Error(`لم أجد ملف تشغيل ${this.config.label} داخل المشروع. المطلوب أحد: ${this.config.entryCandidates.join(', ')}`);
      err.code = 'VALIDATION';
      throw err;
    }

    const result = this.ctx.db.run(
      `INSERT INTO projects (owner_id, name, dir, entry, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'awaiting_token', ?, ?)`,
      String(ownerId), safeSegment(name || base), dir, entry, nowIso(), nowIso()
    );
    const projectId = result.lastInsertRowid;
    this.addLog(projectId, `تم استلام المشروع (${this.config.label}) — ملف التشغيل: ${entry}`);
    return this.getProject(projectId);
  }

  async defaultValidateToken(token) {
    const url = `https://api.telegram.org/bot${token}/getMe`;
    return new Promise((resolve) => {
      https.get(url, { timeout: 15000 }, (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (parsed.ok && parsed.result) resolve({ ok: true, username: parsed.result.username || '' });
            else resolve({ ok: false, message: 'توكن غير صالح' });
          } catch (_) {
            resolve({ ok: false, message: 'رد غير مفهوم من Telegram' });
          }
        });
      }).on('error', () => resolve({ ok: false, message: 'تعذر الاتصال بـ Telegram' }));
    });
  }

  // ---------- تثبيت الاعتماديات ----------
  async defaultInstall(dir) {
    const installPath = path.join(dir, this.config.installFile);
    if (!fs.existsSync(installPath)) return { ok: true, skipped: true };

    if (this.runtime === 'php') {
      // composer اختياري: إن وُجد ملف composer.json وcomposer مثبتاً نثبّت الحزم، وإلا نكمل
      const { commandExists } = { commandExists: (bin) => {
        try { require('child_process').execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 5000 }); return true; } catch (_) { return false; }
      } };
      if (!commandExists('composer')) {
        return { ok: true, skipped: true, message: 'composer غير متاح — تم تخطي تثبيت الحزم' };
      }
      return execFileAsync('composer', ['install', '--no-dev', '--no-interaction', '--no-progress'], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir },
      });
    }
    if (this.runtime === 'python') {
      const deps = path.join(dir, '.deps');
      fs.mkdirSync(deps, { recursive: true });
      return execFileAsync('python3', ['-m', 'pip', 'install', '-r', this.config.installFile, '--target', '.deps', '--no-input', '--disable-pip-version-check'], {
        cwd: dir,
        env: { PATH: process.env.PATH, HOME: dir, PYTHONPATH: deps, PYTHONUNBUFFERED: '1' },
      });
    }
    return execFileAsync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, npm_config_cache: path.join(dir, '.npm') },
    });
  }

  async installDependencies(project) {
    this.ctx.db.run("UPDATE projects SET status = 'installing', updated_at = ? WHERE id = ?", nowIso(), project.id);
    this.addLog(project.id, 'جاري تثبيت الاعتماديات...');
    let result;
    try {
      result = await this.install(project.dir);
    } catch (err) {
      result = { ok: false, message: err.message };
    }
    if (!result.ok) {
      const reason = (result.stderr || result.message || 'فشل التثبيت').slice(-400);
      this.ctx.db.run("UPDATE projects SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?", reason, nowIso(), project.id);
      this.addLog(project.id, `فشل تثبيت الاعتماديات: ${reason}`);
      return { ok: false, message: reason };
    }
    this.addLog(project.id, result.skipped ? 'لا توجد اعتماديات مطلوبة.' : 'تم تثبيت الاعتماديات بنجاح.');
    return { ok: true };
  }

  // ---------- تشغيل ----------
  /**
   * بيئة المشروع المرفوع: نظيفة تماماً.
   * لا أسرار منصة، لا مفتاح تشفير، لا أسرار قوالب — فقط توكن المشروع ومساره.
   */
  buildEnv(project, token) {
    const base = {
      PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
      HOME: project.dir,
      LANG: 'en_US.UTF-8',
      BOT_TOKEN: token,
      TELEGRAM_BOT_TOKEN: token,
    };
    if (this.runtime === 'python') {
      base.PYTHONPATH = path.join(project.dir, '.deps');
      base.PYTHONUNBUFFERED = '1';
    } else if (this.runtime === 'php') {
      base.PHP_CLI_SERVER_WORKERS = '1';
    } else {
      base.NODE_ENV = 'production';
    }
    return base;
  }

  async startProject(project, token) {
    if (this.processes.has(project.id) && this.processes.get(project.id).exitCode === null) {
      const err = new Error('المشروع يعمل بالفعل.');
      err.code = 'ALREADY_RUNNING';
      throw err;
    }
    const entryPath = path.join(project.dir, project.entry);
    if (!fs.existsSync(entryPath)) {
      const err = new Error(`ملف التشغيل غير موجود: ${project.entry}`);
      err.code = 'VALIDATION';
      throw err;
    }

    const child = this.spawnProcess(this.config.binary, [entryPath], {
      cwd: project.dir,
      env: this.buildEnv(project, token),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.processes.set(project.id, child);
    this.startWatchdog(project, child);

    const capture = (stream) => {
      let buffer = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line) this.addLog(project.id, line);
          index = buffer.indexOf('\n');
        }
      });
    };
    if (child.stdout) capture(child.stdout);
    if (child.stderr) capture(child.stderr);

    child.on('exit', (code, signal) => {
      this.processes.delete(project.id);
      const status = code === 0 ? 'stopped' : 'error';
      const message = code === 0 ? 'انتهى المشروع بنجاح' : `توقف المشروع بالرمز ${code}${signal ? ` (${signal})` : ''}`;
      this.ctx.db.run('UPDATE projects SET status = ?, pid = NULL, last_error = ?, updated_at = ? WHERE id = ?',
        status, code === 0 ? null : message, nowIso(), project.id);
      this.addLog(project.id, message);
    });

    this.ctx.db.run("UPDATE projects SET status = 'running', pid = ?, last_error = NULL, updated_at = ? WHERE id = ?",
      child.pid || null, nowIso(), project.id);

    await new Promise((resolve) => setTimeout(resolve, 1200));
    const fresh = this.getProject(project.id);
    if (fresh && fresh.status === 'error') {
      return { ok: false, message: fresh.last_error || 'توقف المشروع فور التشغيل.' };
    }
    return { ok: true };
  }

  /** حارس ذاكرة لكل مشروع: يوقف المشروع إن تجاوز الحد (شجرة العمليات كاملة) */
  startWatchdog(project, child) {
    const limitMb = Number((this.ctx.config && this.ctx.config.limits && this.ctx.config.limits.maxProjectMemoryMb) || 256);
    const timer = setInterval(() => {
      if (!child || child.exitCode !== null) {
        clearInterval(timer);
        return;
      }
      const rss = MiniHost.treeRssMb(child.pid);
      if (rss > limitMb) {
        this.addLog(project.id, `تجاوز حد الذاكرة (${rss}MB > ${limitMb}MB) - تم إيقاف المشروع`);
        this.ctx.db.run("UPDATE projects SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?",
          `تجاوز حد الذاكرة: ${rss}MB`, nowIso(), project.id);
        try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (_) { /* تجاهل */ } }
        clearInterval(timer);
      }
    }, 10000);
    if (timer.unref) timer.unref();
    this.watchdogs = this.watchdogs || new Map();
    this.watchdogs.set(project.id, timer);
  }

  /** مجموع ذاكرة عملية وأبنائها (Linux) */
  static treeRssMb(pid) {
    if (!pid) return 0;
    const fsMod = require('fs');
    const read = (p) => {
      try {
        const status = fsMod.readFileSync(`/proc/${p}/status`, 'utf8');
        const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
        return match ? Number(match[1]) / 1024 : 0;
      } catch (_) { return 0; }
    };
    const childrenOf = (p) => {
      try {
        const raw = fsMod.readFileSync(`/proc/${p}/task/${p}/children`, 'utf8').trim();
        return raw ? raw.split(/\s+/).map(Number).filter(Boolean) : [];
      } catch (_) { return []; }
    };
    let total = 0;
    const queue = [Number(pid)];
    const seen = new Set();
    while (queue.length && seen.size < 64) {
      const current = queue.shift();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      total += read(current);
      for (const c of childrenOf(current)) queue.push(c);
    }
    return Math.round(total * 10) / 10;
  }

  async stopProject(project) {
    const child = this.processes.get(project.id);
    if (child) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch (_) { try { child.kill('SIGTERM'); } catch (_) { /* تجاهل */ } }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && child.exitCode === null) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      if (child.exitCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (_) { /* تجاهل */ } }
      }
      this.processes.delete(project.id);
    } else if (project.pid) {
      try { process.kill(Number(project.pid), 'SIGTERM'); } catch (_) { /* تجاهل */ }
    }
    if (this.watchdogs && this.watchdogs.has(project.id)) {
      clearInterval(this.watchdogs.get(project.id));
      this.watchdogs.delete(project.id);
    }
    this.ctx.db.run("UPDATE projects SET status = 'stopped', pid = NULL, updated_at = ? WHERE id = ?", nowIso(), project.id);
    this.addLog(project.id, 'تم إيقاف المشروع.');
    return { ok: true };
  }

  async restartProject(project, token) {
    await this.stopProject(project);
    return this.startProject(this.getProject(project.id), token);
  }

  deleteProject(project) {
    if (this.processes.has(project.id)) {
      const child = this.processes.get(project.id);
      try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (_) { /* تجاهل */ } }
      this.processes.delete(project.id);
    }
    try { fs.rmSync(project.dir, { recursive: true, force: true }); } catch (_) { /* تجاهل */ }
    this.ctx.db.run('DELETE FROM project_logs WHERE project_id = ?', project.id);
    this.ctx.db.run('DELETE FROM projects WHERE id = ?', project.id);
  }

  // ---------- واجهة البوت ----------
  statusLabel(status) {
    return {
      running: '🟢 يعمل',
      stopped: '⚪️ متوقف',
      error: '🔴 خطأ',
      installing: '🟡 يثبّت الاعتماديات',
      awaiting_token: '🟡 ينتظر التوكن',
      new: '⚪️ جديد',
    }[status] || status;
  }

  async sendPanel(tgCtx) {
    const owner = String(tgCtx.from.id);
    const projects = this.listProjects(owner);
    const isOwner = this.isBotOwner(owner);
    const lines = [
      `🤖 <b>بوت استضافة ${this.config.label}</b>`,
      '',
      'أرسل لي ملف بوت (' + this.config.extensions.join(' / ') + ') أو أرشيف .zip',
      'وسأثبّت اعتمادياته وأشغّله لك 24/7 في مجلد خاص بك.',
      '',
      `📦 مشاريعك: ${projects.length} من ${MAX_PROJECTS_PER_USER}`,
      isOwner ? '🛡 أنت مالك البوت وترى كل المشاريع.' : '',
      '',
      'الأوامر: /projects /help /cancel',
    ].filter(Boolean);
    await tgCtx.reply(lines.join('\n'), {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: '📦 مشاريعي', callback_data: 'mh:list' }], [{ text: '❓ مساعدة', callback_data: 'mh:help' }]],
      },
    });
  }

  async sendProjectList(tgCtx) {
    const owner = String(tgCtx.from.id);
    const projects = this.isBotOwner(owner)
      ? this.ctx.db.all('SELECT * FROM projects ORDER BY id DESC LIMIT 20')
      : this.listProjects(owner);
    if (!projects.length) {
      await tgCtx.reply('لا توجد مشاريع بعد. أرسل ملف بوت أو أرشيف .zip لبدء أول مشروع.', { parse_mode: 'HTML' });
      return;
    }
    const lines = ['📦 <b>مشاريعي</b>', ''];
    const rows = [];
    for (const project of projects) {
      lines.push(`#${project.id} — ${project.name} — ${this.statusLabel(project.status)}`);
      const controls = [];
      if (project.status === 'running') controls.push({ text: `⏹ إيقاف #${project.id}`, callback_data: `mh:stop:${project.id}` });
      else if (project.token_enc) controls.push({ text: `▶️ تشغيل #${project.id}`, callback_data: `mh:start:${project.id}` });
      controls.push({ text: `🪵 سجلات #${project.id}`, callback_data: `mh:logs:${project.id}` });
      rows.push(controls);
      rows.push([{ text: `🗑 حذف #${project.id}`, callback_data: `mh:del:${project.id}` }]);
    }
    await tgCtx.reply(lines.join('\n'), { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } });
  }

  async handleDocument(tgCtx) {
    const doc = tgCtx.message && tgCtx.message.document;
    if (!doc) return;
    if (this.ctx.config && this.ctx.config.uploadedCodeEnabled === false) {
      await tgCtx.reply('⛔️ تشغيل الكود المرفوع متوقف حالياً من إدارة المنصة. تواصل مع الأدمن.');
      return;
    }
    const fileName = doc.file_name || 'project.zip';
    const maxBytes = Number(this.ctx.config.limits.maxUploadMb || 20) * 1024 * 1024;
    if (doc.file_size && doc.file_size > maxBytes) {
      await tgCtx.reply(`⚠️ حجم الملف كبير. الحد الأقصى ${this.ctx.config.limits.maxUploadMb} ميجابايت.`);
      return;
    }
    if (!isAllowedFile(fileName, this.runtime)) {
      await tgCtx.reply(`⚠️ الصيغة غير مدعومة. المسموح: ${this.config.extensions.join(', ')} أو .zip`);
      return;
    }

    await tgCtx.reply('⏳ جاري استلام الملف وفحصه...');
    let buffer;
    try {
      const link = await this.bot.telegram.getFileLink(doc.file_id);
      const url = typeof link === 'string' ? link : link.href;
      buffer = await this.download(url, maxBytes);
    } catch (err) {
      await tgCtx.reply(`⚠️ تعذر تحميل الملف: ${String(err.message).slice(0, 120)}`);
      return;
    }

    let project;
    try {
      project = await this.createProject({ ownerId: tgCtx.from.id, name: path.basename(fileName, path.extname(fileName)), buffer, fileName });
    } catch (err) {
      await tgCtx.reply(`⚠️ ${err.message}`);
      return;
    }

    this.sessions.set(tgCtx.from.id, { step: 'awaiting_token', data: { projectId: project.id } });
    await tgCtx.reply(
      [
        `✅ تم استلام المشروع #${project.id} (${project.name})`,
        `📄 ملف التشغيل: ${project.entry}`,
        '',
        '🔑 أرسل توكن بوت هذا المشروع من @BotFather.',
        'سيُشفَّر ولا يظهر في أي سجل. أرسل /cancel للإلغاء.',
      ].join('\n')
    );
  }

  async handleTokenText(tgCtx, text) {
    const session = this.sessions.get(tgCtx.from.id);
    if (session.step !== 'awaiting_token') return false;
    const project = this.getProject(session.data.projectId);
    if (!project) {
      this.sessions.clear(tgCtx.from.id);
      await tgCtx.reply('المشروع لم يعد موجوداً.');
      return true;
    }
    try { await tgCtx.deleteMessage(); } catch (_) { /* تجاهل */ }

    const token = String(text).trim();
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) {
      await tgCtx.reply('⚠️ صيغة التوكن غير صحيحة. انسخه كاملاً من @BotFather.');
      return true;
    }
    const check = await this.validateToken(token);
    if (!check.ok) {
      await tgCtx.reply(`⚠️ التوكن غير صالح: ${check.message || ''}`);
      return true;
    }

    this.ctx.db.run("UPDATE projects SET token_enc = ?, updated_at = ? WHERE id = ?", this.ctx.crypto.encrypt(token), nowIso(), project.id);
    this.sessions.clear(tgCtx.from.id);
    await tgCtx.reply(`✅ التوكن صحيح (@${check.username || '?'}). جاري تثبيت الاعتماديات وتشغيل المشروع...`);

    const installed = await this.installDependencies(this.getProject(project.id));
    if (!installed.ok) {
      await tgCtx.reply(`⚠️ فشل تثبيت الاعتماديات:\n<code>${String(installed.message).slice(0, 300)}</code>\n\nراجع /projects ثم السجلات.`, { parse_mode: 'HTML' });
      return true;
    }

    const started = await this.startProject(this.getProject(project.id), token);
    if (!started.ok) {
      const logs = this.logs(project.id, 5).join('\n').slice(0, 500);
      await tgCtx.reply(`⚠️ لم يبدأ المشروع:\n<code>${logs || started.message}</code>`, { parse_mode: 'HTML' });
      return true;
    }
    await tgCtx.reply(`🚀 المشروع #${project.id} يعمل الآن. استخدم /projects للإدارة.`);
    return true;
  }

  async handleCallback(tgCtx, data) {
    const [, action, arg] = String(data).split(':');
    const project = arg ? this.getProject(arg) : null;
    if (action === 'list') { await this.sendProjectList(tgCtx); return true; }
    if (action === 'help') { await this.sendHelp(tgCtx); return true; }
    if (!project) { await tgCtx.answerCbQuery('المشروع غير موجود', { showAlert: true }).catch(() => {}); return true; }
    try {
      this.assertAccess(project, tgCtx.from.id);
    } catch (err) {
      await tgCtx.answerCbQuery(err.message, { showAlert: true }).catch(() => {});
      return true;
    }

    if (action === 'stop') {
      await tgCtx.answerCbQuery('جاري الإيقاف...').catch(() => {});
      await this.stopProject(project);
      await tgCtx.reply(`⏹ تم إيقاف المشروع #${project.id}.`);
      return true;
    }
    if (action === 'start') {
      if (!project.token_enc) { await tgCtx.answerCbQuery('أرسل التوكن أولاً', { showAlert: true }).catch(() => {}); return true; }
      await tgCtx.answerCbQuery('جاري التشغيل...').catch(() => {});
      const token = this.ctx.crypto.decrypt(project.token_enc);
      const result = await this.startProject(project, token);
      await tgCtx.reply(result.ok ? `🚀 المشروع #${project.id} يعمل الآن.` : `⚠️ ${result.message}`);
      return true;
    }
    if (action === 'logs') {
      const logs = this.logs(project.id, 20);
      await tgCtx.reply(`🪵 <b>سجلات #${project.id}</b>\n<code>${(logs.join('\n') || 'لا توجد سجلات').slice(0, 3500)}</code>`, { parse_mode: 'HTML' });
      return true;
    }
    if (action === 'del') {
      this.deleteProject(project);
      await tgCtx.reply(`🗑 تم حذف المشروع #${project.id} وملفاته.`);
      return true;
    }
    return false;
  }

  async sendHelp(tgCtx) {
    await tgCtx.reply(
      [
        '❓ <b>كيف يعمل هذا البوت؟</b>',
        '',
        `1) أرسل ملف ${this.config.label} (.py/.js) أو أرشيف .zip يحتوي مشروعك.`,
        '2) أرسل توكن البوت الخاص بمشروعك.',
        '3) يثبّت البوت الاعتماديات (requirements.txt أو package.json) ويشغّل المشروع.',
        '',
        'الأوامر:',
        '/projects — مشاريعي وإدارتها',
        '/help — هذه الرسالة',
        '/cancel — إلغاء العملية الحالية',
        '',
        '🔒 كل مشروع في مجلد منفصل، ولا يمكن لأحد إدارة مشروع غيره.',
        `📦 الحد الأقصى ${MAX_PROJECTS_PER_USER} مشاريع لكل مستخدم.`,
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
  }

  register() {
    const bot = this.bot;

    bot.start(async (tgCtx) => this.sendPanel(tgCtx));
    bot.command('panel', async (tgCtx) => this.sendPanel(tgCtx));
    bot.command('projects', async (tgCtx) => this.sendProjectList(tgCtx));
    bot.command('help', async (tgCtx) => this.sendHelp(tgCtx));
    bot.command('cancel', async (tgCtx) => {
      this.sessions.clear(tgCtx.from.id);
      await tgCtx.reply('تم الإلغاء.');
    });

    bot.on('document', async (tgCtx) => {
      try {
        await this.handleDocument(tgCtx);
      } catch (err) {
        this.ctx.logger.error('فشل استلام ملف', { error: err.message });
        await tgCtx.reply(`⚠️ ${String(err.message).slice(0, 150)}`);
      }
    });

    bot.on('text', async (tgCtx) => {
      const text = (tgCtx.message && tgCtx.message.text) || '';
      if (text.startsWith('/')) return;
      const handled = await this.handleTokenText(tgCtx, text);
      if (!handled) await tgCtx.reply('أرسل ملف مشروعك أو استخدم /projects.');
    });

    bot.on('callback_query', async (tgCtx) => {
      const data = tgCtx.callbackQuery && tgCtx.callbackQuery.data;
      if (!data || !String(data).startsWith('mh:')) return;
      try {
        await this.handleCallback(tgCtx, data);
      } catch (err) {
        this.ctx.logger.error('فشل إجراء على مشروع', { error: err.message });
        await tgCtx.answerCbQuery('حدث خطأ', { showAlert: true }).catch(() => {});
      }
    });
  }
}

module.exports = {
  MiniHost,
  RUNTIME_CONFIG,
  MAX_PROJECTS_PER_USER,
  isAllowedFile,
  detectEntry,
  safeSegment,
};
