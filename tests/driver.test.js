'use strict';
/**
 * اختبار مشغّل العمليات الحقيقي: تشغيل عملية فرعية، جمع مخرجاتها، وإيقافها.
 * (يستخدم Node الموجود فعلاً على الجهاز — لا شبكة ولا توكن.)
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProcessDriver } = require('../core/drivers/processDriver');

const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, child() { return silentLogger; } };

function makeDriver() {
  return new ProcessDriver({
    config: { nodeBinary: process.execPath, pythonBinary: 'python3', stopGraceMs: 3000 },
    logger: silentLogger,
  });
}

test('يشغّل عملية فرعية ويجمع مخرجاتها', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'run.js');
  fs.writeFileSync(script, 'console.log("سطر أول"); console.error("تحذير"); setTimeout(() => process.exit(0), 100);');

  const lines = [];
  let exitCode = null;
  const driver = makeDriver();
  const done = new Promise((resolve) => {
    driver.start({
      instanceId: 1,
      runtime: 'node',
      entryPath: script,
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir },
      onLine: (stream, line) => lines.push({ stream, line }),
      onExit: (info) => { exitCode = info.code; resolve(); },
    });
  });
  await done;
  assert.ok(lines.some((l) => l.line.includes('سطر أول')));
  assert.ok(lines.some((l) => l.stream === 'stderr' && l.line.includes('تحذير')));
  assert.equal(exitCode, 0);
});

test('الإيقاف يقتل عملية طويلة', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'sleep.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');

  const driver = makeDriver();
  const { pid } = driver.start({
    instanceId: 2,
    runtime: 'node',
    entryPath: script,
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir },
    onLine: () => {},
    onExit: () => {},
  });
  assert.ok(pid > 0);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(driver.isAlive(2), true);
  await driver.stop(2);
  assert.equal(driver.isAlive(2), false);
});

test('يقيس حجم مجلد النسخة', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drv-'));
  fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(1024 * 200));
  const driver = makeDriver();
  const size = driver.dirSizeMb(dir);
  assert.ok(size >= 0.19 && size <= 0.21, `الحجم المقاس: ${size}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('يشغّل عملية Python إذا كان python3 متاحاً', async (t) => {
  const { commandExists } = require('../services/hostingService');
  if (!commandExists('python3', ['--version'])) {
    t.skip('python3 غير متاح على هذا الجهاز');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, 'run.py');
  fs.writeFileSync(script, 'print("مرحبا من بايثون", flush=True)\n');

  const lines = [];
  const driver = makeDriver();
  await new Promise((resolve) => {
    driver.start({
      instanceId: 3,
      runtime: 'python',
      entryPath: script,
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, PYTHONUNBUFFERED: '1' },
      onLine: (stream, line) => lines.push(line),
      onExit: () => resolve(),
    });
  });
  assert.ok(lines.some((l) => l.includes('مرحبا من بايثون')));
});
