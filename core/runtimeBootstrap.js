'use strict';
/**
 * core/runtimeBootstrap.js - تجهيز أدوات التشغيل التي لا تأتي مع صورة الاستضافة:
 *  1) PHP: بعض الصور لا تحتوي php. نُنزّل نسخة static مرة واحدة إلى data/runtime/php
 *     ونمرّر مسارها في PHP_BINARY (لوحة استضافة Python تقرأ هذا المتغير).
 *  2) pip: بعض الصور لا تحتوي وحدة pip. نُنزّلها مرة واحدة إلى data/runtime/py
 *     ونضيفها إلى PYTHONPATH حتى تعمل "python3 -m pip" داخل النسخ.
 * كل شيء مخزّن داخل مجلد المنصة (يبقى بعد إعادة التشغيل)، ولا يمنع تشغيل المنصة عند الفشل.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PHP_INDEX = 'https://dl.static-php.dev/static-php-cli/common/';
const GET_PIP = 'https://bootstrap.pypa.io/get-pip.py';

function run(cmd, args, { timeout = 120000, env = process.env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error ? error.code || 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || (error && error.message) || '') });
    });
  });
}

function archName() {
  const arch = process.arch;
  if (arch === 'x64') return 'x86_64';
  if (arch === 'arm64') return 'aarch64';
  return arch;
}

function runtimeDir(config) {
  return path.join(config.root, 'data', 'runtime');
}

async function download(url, dest, logger) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
  return buffer.length;
}

/** هل يوجد php جاهز؟ يعيد مساره أو null */
async function ensurePhp({ config, logger }) {
  const existing = (config.phpBinary || process.env.PHP_BINARY || '').trim();
  if (existing && fs.existsSync(existing)) return existing;
  if (existing && !fs.existsSync(existing)) {
    logger.warn('PHP_BINARY مضبوط لكن الملف غير موجود، سأبحث عن بديل', { path: existing });
  }
  const which = await run('sh', ['-c', 'command -v php || true']);
  const found = which.stdout.trim();
  if (found) {
    logger.info('php موجود على النظام', { path: found });
    return found;
  }

  const dir = path.join(runtimeDir(config), 'php');
  const bin = path.join(dir, 'php');
  if (fs.existsSync(bin)) {
    const check = await run(bin, ['-v']);
    if (check.ok) {
      logger.info('php الثابت جاهز من تشغيل سابق', { path: bin });
      return bin;
    }
  }

  logger.warn('لا يوجد php على هذه الاستضافة، سأُنزّل نسخة ثابتة (مرة واحدة)');
  const arch = archName();
  let listing;
  try {
    const res = await fetch(PHP_INDEX);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    listing = await res.text();
  } catch (err) {
    logger.error('تعذر قراءة قائمة نسخ php الثابتة', { error: String(err.message) });
    return null;
  }
  const names = [...listing.matchAll(new RegExp(`php-(8\\.[0-9]+\\.[0-9]+)-cli-linux-${arch}\\.tar\\.gz`, 'g'))].map((m) => m[0]);
  if (!names.length) {
    logger.error('لم أجد نسخة php مناسبة لهذه المعمارية', { arch });
    return null;
  }
  const pick = names.sort((a, b) => {
    const va = a.match(/php-([\d.]+)-/)[1].split('.').map(Number);
    const vb = b.match(/php-([\d.]+)-/)[1].split('.').map(Number);
    for (let i = 0; i < 3; i += 1) if (va[i] !== vb[i]) return va[i] - vb[i];
    return 0;
  }).pop();

  const archive = path.join(dir, pick);
  try {
    const bytes = await download(`${PHP_INDEX}${pick}`, archive, logger);
    logger.info('تم تنزيل php الثابت', { file: pick, bytes });
    fs.mkdirSync(dir, { recursive: true });
    const untar = await run('tar', ['-xzf', archive, '-C', dir]);
    if (!untar.ok) throw new Error(`tar: ${untar.stderr.slice(0, 200)}`);
    try { fs.chmodSync(bin, 0o755); } catch (_) { /* تجاهل */ }
    const check = await run(bin, ['-v']);
    if (!check.ok) throw new Error(`php لا يعمل: ${check.stderr.slice(0, 200)}`);
    try { fs.unlinkSync(archive); } catch (_) { /* تجاهل */ }
    logger.info('php الثابت جاهز', { path: bin, version: check.stdout.split('\n')[0] });
    return bin;
  } catch (err) {
    logger.error('تعذر تجهيز php على هذه الاستضافة', { error: String(err.message) });
    return null;
  }
}

/** هل pip متاح؟ يعيد مجلد pip الإضافي (أو '' إذا كان النظام يوفّره) أو null عند الفشل */
async function ensurePip({ config, logger }) {
  const direct = await run('python3', ['-m', 'pip', '--version']);
  if (direct.ok) {
    logger.info('pip موجود على النظام', { version: direct.stdout.trim().split('\n')[0] });
    return '';
  }

  const dir = path.join(runtimeDir(config), 'py');
  const checkPath = async () => run('python3', ['-m', 'pip', '--version'], {
    env: { ...process.env, PYTHONPATH: [dir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },
  });
  if (fs.existsSync(dir)) {
    const cached = await checkPath();
    if (cached.ok) {
      logger.info('pip الجانبي جاهز من تشغيل سابق', { path: dir });
      return dir;
    }
  }

  logger.warn('لا يوجد pip على هذه الاستضافة، سأُنزّله مرة واحدة');
  const script = path.join(runtimeDir(config), 'get-pip.py');
  try {
    const bytes = await download(GET_PIP, script, logger);
    logger.info('تم تنزيل get-pip.py', { bytes });
    fs.mkdirSync(dir, { recursive: true });
    const install = await run('python3', [script, '--target', dir, '--no-warn-script-location', '--disable-pip-version-check'], { timeout: 300000 });
    if (!install.ok) throw new Error(String(install.stderr || install.stdout).slice(0, 300));
    const check = await checkPath();
    if (!check.ok) throw new Error(`pip لا يعمل بعد التنزيل: ${check.stderr.slice(0, 200)}`);
    try { fs.unlinkSync(script); } catch (_) { /* تجاهل */ }
    logger.info('pip جاهز', { path: dir, version: check.stdout.trim().split('\n')[0] });
    return dir;
  } catch (err) {
    logger.error('تعذر تجهيز pip على هذه الاستضافة', { error: String(err.message) });
    return null;
  }
}

/**
 * يجهّز ما أمكن ثم يحدّث config بالمسارات الجاهزة.
 * لا يرمي أبداً: أي فشل يُسجّل بالعربية وتكمل المنصة عملها.
 */
async function bootstrapRuntimes({ config, logger }) {
  const out = { php: null, pip: null };
  try {
    out.php = await ensurePhp({ config, logger });
    if (out.php) {
      config.phpBinary = out.php;
      process.env.PHP_BINARY = out.php;
    }
  } catch (err) {
    logger.error('فشل غير متوقع في تجهيز php', { error: String(err.message) });
  }
  try {
    out.pip = await ensurePip({ config, logger });
    if (out.pip !== null) {
      config.pythonPipPath = out.pip;
      if (out.pip) process.env.SHADOW_PIP_PATH = out.pip;
    }
  } catch (err) {
    logger.error('فشل غير متوقع في تجهيز pip', { error: String(err.message) });
  }
  if (!out.php) logger.warn('استضافة PHP لن تعمل على هذه الاستضافة حتى يتوفر php');
  if (out.pip === null) logger.warn('تثبيت مكتبات Python لن يعمل حتى يتوفر pip');
  return out;
}

module.exports = { bootstrapRuntimes, ensurePhp, ensurePip, archName };
