import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildDiagnosticBundle,
  exportBackupArchive,
  restoreBackupArchive,
  sanitizeValue,
} from './backup-diagnostics.mjs';
import { SYSTEM_TEMPLATES } from './growth.mjs';

test('SYSTEM_TEMPLATES includes 5 rich persona/contract presets', () => {
  const ids = Object.keys(SYSTEM_TEMPLATES);
  assert.ok(ids.includes('general'));
  assert.ok(ids.includes('exam'));
  assert.ok(ids.includes('builder'));
  assert.ok(ids.includes('language'));
  assert.ok(ids.includes('reset'));
  for (const tpl of Object.values(SYSTEM_TEMPLATES)) {
    assert.ok(tpl.recommendedConstraint);
    assert.ok(Array.isArray(tpl.defaultContracts) && tpl.defaultContracts.length >= 1);
  }
});

test('backup-diagnostics: encrypted export & restore round-trip and wrong passphrase rejection', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sg-backup-'));
  try {
    writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ hostName: '测试宿主', onboarded: true }), 'utf8');
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ apiKey: 'sk-super-secret-1234567890', port: 39100 }), 'utf8');
    const v4Files = {
      'evolution-state.json': JSON.stringify({ version: 4, selected: 'focus' }),
      'evolution-log.jsonl': '{"at":"2026-12-06T10:00:00Z","action":"focus"}\n',
      'learning-path.json': JSON.stringify({ direction: { id: 'direction-1' }, tasks: [{ id: 'task-1' }] }),
      'ai-autopilot.json': JSON.stringify({ lastRunAt: '2026-12-06T10:00:00Z', enabled: true }),
    };
    for (const [name, content] of Object.entries(v4Files)) writeFileSync(path.join(dir, name), content, 'utf8');

    const plainExport = exportBackupArchive({ dataDir: dir });
    assert.equal(plainExport.archive.appVersion, '4.0.0');
    for (const [name, content] of Object.entries(v4Files)) assert.equal(plainExport.archive.files[name], content);

    const exp = exportBackupArchive({ dataDir: dir, passphrase: 'my-strong-passphrase' });
    assert.equal(exp.ok, true);
    assert.equal(exp.encrypted, true);
    assert.equal(exp.archive.encrypted, true);
    assert.ok(exp.archive.ciphertext);

    // 破坏当前文件
    writeFileSync(path.join(dir, 'profile.json'), JSON.stringify({ hostName: '已损坏' }), 'utf8');

    // 错误口令拒绝
    const bad = restoreBackupArchive({ dataDir: dir, archive: exp.archive, passphrase: 'wrong-pass' });
    assert.equal(bad.ok, false);

    // 正确口令恢复，且脱敏备份恢复时保留本机 config.json 中的原有密钥（不覆写为 <REDACTED>）
    const ok = restoreBackupArchive({ dataDir: dir, archive: exp.archive, passphrase: 'my-strong-passphrase' });
    assert.equal(ok.ok, true);
    assert.equal(ok.secretsPreserved, true);
    assert.ok(ok.restored.includes('profile.json'));
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'profile.json'), 'utf8')).hostName, '测试宿主');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).apiKey, 'sk-super-secret-1234567890');
    for (const [name, content] of Object.entries(v4Files)) {
      assert.equal(readFileSync(path.join(dir, name), 'utf8'), content);
    }
    const snapPath = path.join(ok.preRestoreDir, 'snapshot.json');
    assert.equal(existsSync(snapPath), true);
    // pre-restore 本地快照保留本机凭据，确保回滚不丢失密钥
    const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
    assert.equal(JSON.parse(snap.files['config.json']).apiKey, 'sk-super-secret-1234567890');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backup-diagnostics: sanitizeValue & buildDiagnosticBundle redact secrets and user paths', () => {
  const cleaned = sanitizeValue({
    token: 'abc-123',
    path: 'C:\\Users\\lianyue\\AppData\\Roaming\\study-guard',
    header: 'Bearer my-secret-token-xyz',
    nested: { apiKey: 'sk-abcdefghijklmno' },
  });
  assert.equal(cleaned.token, '<REDACTED>');
  assert.equal(cleaned.path, 'C:\\Users\\<USER>\\AppData\\Roaming\\study-guard');
  assert.equal(cleaned.header, 'Bearer <REDACTED>');
  assert.equal(cleaned.nested.apiKey, '<REDACTED>');

  const diag = buildDiagnosticBundle({
    secretStoreMode: 'dpapi',
    mobileStatus: { token: 'secret-mobile-token', lastSyncAt: '2026-12-05T10:00:00Z' },
    obsidianStatus: { vaultPath: 'C:\\Users\\lianyue\\Vault' },
  });
  assert.equal(diag.schema, 'studyguard-diagnostics-v1');
  assert.equal(diag.mobile.token, '<REDACTED>');
  assert.equal(diag.obsidian.vaultPath, 'C:\\Users\\<USER>\\Vault');
});
