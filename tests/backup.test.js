'use strict';
/**
 * اختبارات النسخ الاحتياطي والاستعادة.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../database/driver');
const { applyMigrations } = require('../database/migrations');
const users = require('../services/userService');
const backups = require('../services/backupService');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shadow-backup-'));
  const dbPath = path.join(dir, 'main.db');
  const db = openDatabase(dbPath, 'auto');
  applyMigrations(db);
  return { dir, dbPath, db, backupsDir: path.join(dir, 'backups') };
}

test('إنشاء نسخة احتياطية ثم استعادتها', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  users.ensureUser(env.db, { telegramId: '7001', firstName: 'قبل' });
  const backup = backups.create(env.db, env.backupsDir, env.dbPath);
  assert.ok(fs.existsSync(backup.path));
  assert.ok(backup.sizeBytes > 0);

  users.ensureUser(env.db, { telegramId: '7002', firstName: 'بعد' });
  assert.equal(users.count(env.db), 2);

  const result = backups.restore(env.db, env.backupsDir, backup.name);
  assert.equal(result.restored, true);
  assert.equal(result.violations, 0);
  assert.equal(users.count(env.db), 1);
  assert.ok(users.getByTelegramId(env.db, '7001'));
  assert.equal(users.getByTelegramId(env.db, '7002'), null);
});

test('قائمة النسخ ترتب الأحدث أولاً', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  const first = backups.create(env.db, env.backupsDir, env.dbPath);
  const list = backups.list(env.backupsDir);
  assert.ok(list.length >= 1);
  assert.equal(list[0].name, first.name);
});

test('اسم ملف غير صالح مرفوض (منع الخروج من المسار)', (t) => {
  const env = setup();
  t.after(() => { env.db.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });
  assert.throws(() => backups.resolveBackup(env.backupsDir, '../../etc/passwd'), /غير صالح/);
  assert.throws(() => backups.resolveBackup(env.backupsDir, 'shadow-20260101-000000.db'), /غير موجود/);
});

test('لا نسخة احتياطية لقاعدة في الذاكرة', () => {
  const db = openDatabase(':memory:', 'auto');
  applyMigrations(db);
  assert.throws(() => backups.create(db, '/tmp/x', ':memory:'), /الذاكرة/);
  db.close();
});
