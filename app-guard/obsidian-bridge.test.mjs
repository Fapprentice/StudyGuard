import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGrowthEngine } from './growth.mjs';
import {
  createObsidianBridge,
  parseMarkdownNote,
  resolveObsidianUri,
} from './obsidian-bridge.mjs';

test('parseMarkdownNote parses plain text notes without frontmatter and frontmatter notes', () => {
  const plain = parseMarkdownNote('一个问题需要从背景、相关方、限制条件去分析。', '问题的分析方式', '问题拆解与认知');
  assert.equal(plain.title, '问题的分析方式');
  assert.match(plain.note, /相关方/);
  assert.ok(plain.tags.includes('问题拆解与认知'));

  const fm = parseMarkdownNote('---\nsg_id: "art_123"\ntitle: "自定义标题"\ntags: [认知, 系统]\n---\n\n正文内容 #深度思考\n', 'x', '');
  assert.equal(fm.sgId, 'art_123');
  assert.equal(fm.title, '自定义标题');
  assert.ok(fm.tags.includes('认知'));
  assert.ok(fm.tags.includes('深度思考'));
});

test('resolveObsidianUri maps subfolder note to parent registered Obsidian vault', () => {
  const uri = resolveObsidianUri(
    'D:\\work_S\\小说\\StudyGuard-CG\\问题拆解与认知\\问题的分析方式.md',
    [{ name: '小说', path: 'D:\\work_S\\小说', open: true }],
  );
  assert.equal(
    uri,
    'obsidian://open?vault=%E5%B0%8F%E8%AF%B4&file=StudyGuard-CG%2F%E9%97%AE%E9%A2%98%E6%8B%86%E8%A7%A3%E4%B8%8E%E8%AE%A4%E7%9F%A5%2F%E9%97%AE%E9%A2%98%E7%9A%84%E5%88%86%E6%9E%90%E6%96%B9%E5%BC%8F.md',
  );
});

test('createObsidianBridge performs lossless bidirectional sync and is idempotent', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'sg-obs-'));
  const dataDir = path.join(tmp, 'data');
  const vaultDir = path.join(tmp, 'vault');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(path.join(vaultDir, '问题拆解与认知'), { recursive: true });

  const userNotePath = path.join(vaultDir, '问题拆解与认知', '问题的分析方式.md');
  const originalText = '一个问题需要从背景、相关方、限制条件去分析。';
  writeFileSync(userNotePath, originalText, 'utf8');

  try {
    const growth = createGrowthEngine({ dataDir });
    // Seed a StudyGuard-native artifact
    const seeded = growth.upsertExternalArtifact({
      source: 'studyguard',
      title: '掌握 FSRS 遗忘曲线',
      note: '通过幂律衰减模型稳定记忆提取率在 80% 以上。',
      attrId: 'cognition',
    });
    assert.equal(seeded.ok, true);

    const bridge = createObsidianBridge({
      dataDir,
      growth,
      defaultVaultPath: vaultDir,
      appDataDir: tmp,
    });

    // 1st bidirectional sync: pulls userNotePath & pushes StudyGuard artifact + Almanac
    const r1 = await bridge.syncNow({ reason: 'test1' });
    assert.equal(r1.ok, true);
    assert.equal(r1.pulled, 1);
    assert.ok(r1.pushed >= 1);

    // Original user file must remain 100% untouched!
    assert.equal(readFileSync(userNotePath, 'utf8'), originalText);

    // Imported note is searchable in StudyGuard artifacts
    const found = growth.searchArtifacts({ query: '相关方' });
    assert.equal(found.total, 1);
    assert.equal(found.items[0].questTitle, '问题的分析方式');
    assert.equal(found.items[0].evidenceType, 'obsidian');

    // StudyGuard artifact was written to StudyGuard成果/
    const exportedArt = growth.searchArtifacts({ query: 'FSRS' }).items[0];
    assert.ok(exportedArt.obsidianRelPath.startsWith('StudyGuard成果/'));
    const exportedAbs = path.join(vaultDir, ...exportedArt.obsidianRelPath.split('/'));
    assert.equal(existsSync(exportedAbs), true);
    assert.match(readFileSync(exportedAbs, 'utf8'), /sg_id:/);

    // 2nd sync with no changes must be 100% idempotent (0 pulled, 0 pushed)
    const r2 = await bridge.syncNow({ reason: 'test2' });
    assert.equal(r2.pulled, 0);
    assert.equal(r2.pushed, 0);

    // Editing user note in Obsidian updates StudyGuard artifact on next sync
    writeFileSync(userNotePath, originalText + '\n新增：还要评估二阶效应。', 'utf8');
    const r3 = await bridge.syncNow({ reason: 'test3' });
    assert.equal(r3.pulled, 1);
    const updated = growth.searchArtifacts({ query: '二阶效应' });
    assert.equal(updated.total, 1);

    // Deleting user note in Obsidian soft-dismisses the zombie artifact cleanly
    rmSync(userNotePath, { force: true });
    const r4 = await bridge.syncNow({ reason: 'test4' });
    assert.equal(r4.ok, true);
    assert.equal(growth.searchArtifacts({ query: '二阶效应' }).total, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
