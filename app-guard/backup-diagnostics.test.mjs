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

    // 正确口令恢复，且 config.json 中的密钥被脱敏
    const ok = restoreBackupArchive({ dataDir: dir, archive: exp.archive, passphrase: 'my-strong-passphrase' });
    assert.equal(ok.ok, true);
    assert.ok(ok.restored.includes('profile.json'));
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'profile.json'), 'utf8')).hostName, '测试宿主');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')).apiKey, '<REDACTED>');
    assert.equal(existsSync(path.join(ok.preRestoreDir, 'snapshot.json')), true);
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
