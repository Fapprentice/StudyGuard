// StudyGuard 3.0 ↔ Obsidian 原生双向知识库桥接（零外部依赖）
// - 自动发现本机 Obsidian 仓库（%APPDATA%/obsidian/obsidian.json）
// - 双向同步：
//   1) Obsidian → StudyGuard：递归扫描绑定目录下的 .md 笔记（兼容无 Frontmatter 纯文本），
//      非侵入式吸收进 StudyGuard 成果知识库，自动参与 FSRS-4.5 遗忘复习、知识星图与跨域顿悟；
//      在 Obsidian 里修改笔记后自动增量同步回 StudyGuard，绝不破坏用户原始排版。
//   2) StudyGuard → Obsidian：把 StudyGuard 产出的知识卡写入「StudyGuard成果/」独立 .md 文件
//      （含 YAML Frontmatter 与 [[概念双链]]），并同步每日「成长年鉴/」Markdown 年鉴。
// - 支持 Windows 原生 fs.watch 实时监听（防抖 + 哈希幂等，零死循环）与 obsidian://open 一键直达。

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { extractConcepts } from './growth-science.mjs';

const IGNORE_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules']);

function sha256(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 24);
}

function normRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function isPathInsideVault(vaultPath, candidate) {
  const root = path.resolve(String(vaultPath || ''));
  const target = path.resolve(String(candidate || ''));
  if (!root) return false;
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sanitizeFileName(name, fallback = '未命名成果') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  if (!cleaned || /^\.+$/.test(cleaned)) return fallback;
  return cleaned;
}

function atomicWrite(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, filePath);
}

export function discoverObsidianVaults(appDataDir = process.env.APPDATA || '') {
  if (!appDataDir) return [];
  const cfgPath = path.join(appDataDir, 'obsidian', 'obsidian.json');
  if (!existsSync(cfgPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(cfgPath, 'utf8'));
    const vaults = raw && raw.vaults && typeof raw.vaults === 'object' ? raw.vaults : {};
    return Object.entries(vaults)
      .map(([id, v]) => {
        const vp = String((v && v.path) || '').trim();
        if (!vp) return null;
        return {
          id,
          name: path.basename(vp),
          path: vp,
          open: !!(v && v.open),
          ts: Number((v && v.ts) || 0),
        };
      })
      .filter(Boolean)
      .sort((a, b) => (b.open ? 1 : 0) - (a.open ? 1 : 0) || b.ts - a.ts);
  } catch {
    return [];
  }
}

export function resolveObsidianUri(absFilePath, discoveredVaults = []) {
  const target = path.resolve(String(absFilePath || ''));
  const targetLower = target.toLowerCase();
  let best = null;
  for (const v of discoveredVaults || []) {
    if (!v || !v.path) continue;
    const vp = path.resolve(v.path);
    const vpLower = vp.toLowerCase();
    if (targetLower === vpLower || targetLower.startsWith(vpLower + path.sep.toLowerCase())) {
      if (!best || vp.length > best.root.length) {
        best = { name: v.name || path.basename(vp), root: vp };
      }
    }
  }
  if (best) {
    const rel = normRel(path.relative(best.root, target));
    return `obsidian://open?vault=${encodeURIComponent(best.name)}&file=${encodeURIComponent(rel)}`;
  }
  return `obsidian://open?path=${encodeURIComponent(target)}`;
}

export function parseMarkdownNote(rawText, filenameNoExt = '', folderTag = '') {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const meta = {};
  let body = text;

  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fmMatch) {
    body = text.slice(fmMatch[0].length);
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      const k = m[1].trim();
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      } else if (v.startsWith('[') && v.endsWith(']')) {
        v = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      }
      meta[k] = v;
    }
  }

  let title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : '';
  const h1Match = body.match(/^\s*#\s+(.+?)\s*$/m);
  if (!title && h1Match) {
    title = h1Match[1].trim();
  }
  if (!title) {
    title = String(filenameNoExt || 'Obsidian 笔记').trim();
  }

  // 提取正文中干净的笔记内容（去掉一级标题与自动生成的双链尾注）
  let cleanBody = body
    .replace(/^\s*#\s+.+?\r?\n+/, '')
    .replace(/\r?\n##\s+关联概念[\s\S]*$/m, '')
    .trim();

  const tagSet = new Set();
  if (Array.isArray(meta.tags)) meta.tags.forEach((t) => tagSet.add(String(t).trim()));
  else if (typeof meta.tags === 'string' && meta.tags.trim()) tagSet.add(meta.tags.trim());
  if (folderTag) tagSet.add(folderTag);
  const inlineTags = cleanBody.match(/#([\u4e00-\u9fa5A-Za-z0-9_/-]{1,24})/g) || [];
  for (const t of inlineTags) tagSet.add(t.slice(1));

  return {
    sgId: typeof meta.sg_id === 'string' ? meta.sg_id.trim() : '',
    skill: typeof meta.skill === 'string' ? meta.skill.trim() : (folderTag || ''),
    title,
    note: cleanBody.slice(0, 2000),
    tags: [...tagSet].filter(Boolean).slice(0, 12),
  };
}

export function renderArtifactMarkdown(artifact, { attrName = '', concepts = [] } = {}) {
  const title = String(artifact.questTitle || '未命名成果').trim();
  const note = String(artifact.note || '').trim();
  const created = String(artifact.ts || new Date().toISOString());
  const tags = ['StudyGuard', ...(attrName ? [attrName] : []), ...(Array.isArray(artifact.tags) ? artifact.tags : [])]
    .map((t) => String(t).replace(/[,\[\]]/g, '').trim())
    .filter(Boolean);
  const uniqTags = [...new Set(tags)];
  const links = (concepts && concepts.length ? concepts : extractConcepts(`${title} ${note}`).slice(0, 6))
    .map((c) => `[[${c}]]`);

  const lines = [
    '---',
    `sg_id: "${String(artifact.id || '').replace(/"/g, '')}"`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `skill: "${String(attrName || artifact.attrId || '').replace(/"/g, '')}"`,
    `trust: "${String(artifact.trustLabel || artifact.evidenceType || 'verified').replace(/"/g, '')}"`,
    `created: "${created}"`,
    `tags: [${uniqTags.join(', ')}]`,
    '---',
    '',
    `# ${title}`,
    '',
    note || '（暂无补充笔记）',
    '',
  ];
  if (links.length) {
    lines.push('## 关联概念', '', links.join(' · '), '');
  }
  return lines.join('\n');
}

function walkMarkdownFiles(rootDir, skipSubdirs = new Set()) {
  const out = [];
  if (!rootDir || !existsSync(rootDir)) return out;
  function visit(dir, relPrefix = '') {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        if (!relPrefix && skipSubdirs.has(ent.name)) continue;
        visit(full, rel);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
        out.push({ full, rel: normRel(rel), nameNoExt: ent.name.slice(0, -3), folder: relPrefix });
      }
    }
  }
  visit(rootDir, '');
  return out;
}

export function createObsidianBridge({
  dataDir,
  growth,
  defaultVaultPath = '',
  appDataDir = process.env.APPDATA || '',
  log = () => {},
  onSync = () => {},
} = {}) {
  const statePath = path.join(dataDir, 'obsidian-bridge.json');
  let watcher = null;
  let debounceTimer = null;
  let syncing = false;
  let lastWriteMs = 0;

  function loadState() {
    let raw = null;
    try {
      if (existsSync(statePath)) raw = JSON.parse(readFileSync(statePath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const vaultPath = raw && typeof raw.vaultPath === 'string'
      ? raw.vaultPath
      : String(defaultVaultPath || '').trim();
    return {
      enabled: raw && typeof raw.enabled === 'boolean' ? raw.enabled : !!vaultPath,
      vaultPath,
      direction: raw && ['bidirectional', 'push', 'pull'].includes(raw.direction) ? raw.direction : 'bidirectional',
      exportSubdir: (raw && raw.exportSubdir) || 'StudyGuard成果',
      almanacSubdir: (raw && raw.almanacSubdir) || '成长年鉴',
      lastSyncAt: (raw && raw.lastSyncAt) || '',
      lastError: (raw && raw.lastError) || '',
      stats: (raw && raw.stats) || { pulled: 0, pushed: 0, totalLinked: 0 },
      records: (raw && raw.records && typeof raw.records === 'object') ? raw.records : {},
    };
  }

  function saveState(st) {
    atomicWrite(statePath, JSON.stringify(st, null, 2));
  }

  function stopWatcher() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
    if (watcher) {
      watcher.close();
      watcher = null;
    }
  }

  function startWatcher() {
    stopWatcher();
    const st = loadState();
    if (!st.enabled || !st.vaultPath || !existsSync(st.vaultPath)) return;
    try {
      watcher = watch(st.vaultPath, { recursive: true }, (_ev, filename) => {
        if (!filename) return;
        const lower = String(filename).toLowerCase();
        if (!lower.endsWith('.md')) return;
        if (lower.includes('.obsidian') || lower.includes('.trash')) return;
        if (Date.now() - lastWriteMs < 1500) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          syncNow({ reason: 'watch' }).catch(() => {});
        }, 1600);
        if (debounceTimer.unref) debounceTimer.unref();
      });
      watcher.on('error', () => {});
    } catch (e) {
      log('OBSIDIAN-WATCH-ERR', '', e.message || String(e));
    }
  }

  async function syncNow({ reason = 'manual' } = {}) {
    if (syncing) return { ok: true, skipped: true };
    const st = loadState();
    if (!st.enabled || !st.vaultPath) {
      return { ok: false, error: '尚未绑定 Obsidian 仓库路径' };
    }
    syncing = true;
    try {
      mkdirSync(st.vaultPath, { recursive: true });
      const skipOnPull = new Set([st.almanacSubdir]);
      const allowPull = st.direction === 'bidirectional' || st.direction === 'pull';
      const allowPush = st.direction === 'bidirectional' || st.direction === 'push';
      let pulled = 0;
      let pushed = 0;

      // 1) Obsidian → StudyGuard（先吸收用户在 Obsidian 中新增或修改的笔记，并清理已删除/重命名的残留记录）
      if (allowPull && growth && typeof growth.upsertExternalArtifact === 'function') {
        const files = walkMarkdownFiles(st.vaultPath, skipOnPull);
        const presentRels = new Set(files.map((f) => f.rel));
        // 检测在 Obsidian 中被删除或重命名的旧笔记，自动清理僵尸卡片
        for (const [oldRel, rec] of Object.entries({ ...st.records })) {
          if (!rec || rec.origin !== 'obsidian') continue;
          if (!presentRels.has(oldRel)) {
            if (rec.artifactId && typeof growth.dismissExternalArtifact === 'function') {
              growth.dismissExternalArtifact(rec.artifactId);
            }
            delete st.records[oldRel];
          }
        }
        const profile = typeof growth.getProfile === 'function' ? growth.getProfile() : null;
        const attrs = (profile && Array.isArray(profile.attributes)) ? profile.attributes : [];

        for (const f of files) {
          let raw = '';
          let mtimeMs = 0;
          try {
            raw = readFileSync(f.full, 'utf8');
            mtimeMs = Math.round(statSync(f.full).mtimeMs);
          } catch { continue; }
          const hash = sha256(raw);
          const prev = st.records[f.rel];
          if (prev && prev.hash === hash) continue;

          const topFolder = f.folder ? f.folder.split('/')[0] : '';
          const folderTag = topFolder && topFolder !== st.exportSubdir ? topFolder : '';
          const parsed = parseMarkdownNote(raw, f.nameNoExt, folderTag);
          if (!parsed.title && !parsed.note) continue;

          // 按文件夹/技能名尝试匹配已有属性
          let matchedAttrId = '';
          if (parsed.skill) {
            const hit = attrs.find((a) => a && (a.id === parsed.skill || a.name === parsed.skill || parsed.skill.includes(a.name)));
            if (hit) matchedAttrId = hit.id;
          }
          if (!matchedAttrId && typeof growth.inferBestAttribute === 'function') {
            matchedAttrId = growth.inferBestAttribute(`${parsed.title} ${parsed.note} ${parsed.tags.join(' ')}`);
          }

          const up = growth.upsertExternalArtifact({
            id: parsed.sgId || (prev && prev.artifactId) || '',
            obsidianRelPath: f.rel,
            title: parsed.title,
            note: parsed.note,
            attrId: matchedAttrId,
            tags: parsed.tags,
            mtimeMs,
            source: f.rel.startsWith(`${st.exportSubdir}/`) ? 'studyguard' : 'obsidian',
          });
          if (up && up.ok && up.artifact) {
            st.records[f.rel] = {
              artifactId: up.artifact.id,
              hash,
              mtimeMs,
              origin: f.rel.startsWith(`${st.exportSubdir}/`) ? 'studyguard' : 'obsidian',
            };
            pulled += 1;
          }
        }
      }

      // 2) StudyGuard → Obsidian（将 StudyGuard 产出的知识卡写入 Obsidian + 更新每日年鉴）
      if (allowPush && growth && typeof growth.loadQuests === 'function') {
        const quests = growth.loadQuests();
        const profile = typeof growth.getProfile === 'function' ? growth.getProfile() : null;
        const attrMap = new Map(((profile && profile.attributes) || []).map((a) => [a.id, a.name]));
        const artifacts = (quests && Array.isArray(quests.artifacts)) ? quests.artifacts : [];

        for (const a of artifacts) {
          if (!a || a.status === 'revoked' || a.status === 'dismissed') continue;
          // 来自用户自己在 Obsidian 写的原始笔记，不反向覆盖其原始排版
          if (a.evidenceType === 'obsidian') continue;

          const shortId = String(a.id || '').slice(-6) || sha256(a.questTitle || '').slice(0, 6);
          const rel = a.obsidianRelPath
            ? normRel(a.obsidianRelPath)
            : normRel(`${st.exportSubdir}/${sanitizeFileName(a.questTitle)}__${shortId}.md`);
          const full = path.join(st.vaultPath, ...rel.split('/'));
          const md = renderArtifactMarkdown(a, {
            attrName: attrMap.get(a.attrId) || '',
          });
          const hash = sha256(md);
          const prev = st.records[rel];
          if (prev && prev.hash === hash && existsSync(full)) continue;

          lastWriteMs = Date.now();
          atomicWrite(full, md);
          const mtimeMs = Math.round(statSync(full).mtimeMs);
          st.records[rel] = {
            artifactId: a.id,
            hash,
            mtimeMs,
            origin: 'studyguard',
          };
          if (typeof growth.setArtifactObsidianLink === 'function') {
            growth.setArtifactObsidianLink(a.id, { obsidianRelPath: rel, obsidianMtimeMs: mtimeMs });
          }
          pushed += 1;
        }

        // 同步最新每日成长年鉴到「成长年鉴/」
        if (typeof growth.exportMarkdownAlmanac === 'function') {
          const alm = growth.exportMarkdownAlmanac();
          if (alm && alm.filename && alm.markdown) {
            const almRel = normRel(`${st.almanacSubdir}/${alm.filename}`);
            const almFull = path.join(st.vaultPath, ...almRel.split('/'));
            const almHash = sha256(alm.markdown);
            const prevAlm = st.records[almRel];
            if (!prevAlm || prevAlm.hash !== almHash || !existsSync(almFull)) {
              lastWriteMs = Date.now();
              atomicWrite(almFull, alm.markdown);
              st.records[almRel] = { artifactId: '__almanac__', hash: almHash, mtimeMs: Date.now(), origin: 'almanac' };
            }
          }
        }
      }

      st.lastSyncAt = new Date().toISOString();
      st.lastError = '';
      const totalLinked = Object.values(st.records).filter((r) => r && r.artifactId && r.artifactId !== '__almanac__').length;
      st.stats = { pulled, pushed, totalLinked };
      saveState(st);

      if (pulled > 0 || pushed > 0) {
        log('OBSIDIAN-SYNC', reason, `同步完成：拉取 ${pulled} 篇 / 推送 ${pushed} 篇（共 ${totalLinked} 篇关联）`);
        onSync({ reason, pulled, pushed, totalLinked });
      }
      return { ok: true, pulled, pushed, totalLinked, status: status() };
    } catch (e) {
      st.lastError = e.message || String(e);
      try { saveState(st); } catch (saveError) {
        log('OBSIDIAN-STATE-WRITE', reason, saveError.message || String(saveError));
      }
      log('OBSIDIAN-ERR', reason, st.lastError);
      return { ok: false, error: st.lastError };
    } finally {
      syncing = false;
    }
  }

  function updateConfig({ vaultPath, enabled, direction } = {}) {
    const st = loadState();
    if (typeof vaultPath === 'string') {
      const nextPath = vaultPath.trim();
      if (nextPath !== st.vaultPath) {
        st.records = {};
      }
      st.vaultPath = nextPath;
    }
    if (typeof enabled === 'boolean') st.enabled = enabled;
    if (direction && ['bidirectional', 'push', 'pull'].includes(direction)) st.direction = direction;
    saveState(st);
    startWatcher();
    return status();
  }

  function writeVaultNote({ folder = '视觉摘录', title = '视觉知识摘录', markdown = '', tags = [] } = {}) {
    const st = loadState();
    if (!st.vaultPath) return { ok: false, error: '尚未绑定 Obsidian 仓库路径' };
    const safeFolder = sanitizeFileName(folder, '视觉摘录');
    const safeTitle = sanitizeFileName(title, '视觉知识摘录');
    const rel = normRel(`${safeFolder}/${safeTitle}.md`);
    const full = path.join(st.vaultPath, ...rel.split('/'));
    if (!isPathInsideVault(st.vaultPath, full)) {
      return { ok: false, error: '目标路径超出 Obsidian 仓库范围' };
    }
    const uniqTags = [...new Set(['StudyGuard', '视觉摘录', ...(Array.isArray(tags) ? tags : [])].map((t) => String(t).replace(/[,\[\]#]/g, '').trim()).filter(Boolean))];
    const content = [
      '---',
      `title: "${String(title || safeTitle).replace(/"/g, '\\"')}"`,
      `created: "${new Date().toISOString()}"`,
      `tags: [${uniqTags.join(', ')}]`,
      '---',
      '',
      `# ${String(title || safeTitle).trim()}`,
      '',
      String(markdown || '').trim(),
      '',
    ].join('\n');
    lastWriteMs = Date.now();
    atomicWrite(full, content);
    return {
      ok: true,
      relPath: rel,
      absPath: full,
      obsidianUri: getOpenUri(rel),
    };
  }

  function getOpenUri(relPath = '') {
    const st = loadState();
    if (!st.vaultPath) return '';
    const vaults = discoverObsidianVaults(appDataDir);
    const full = relPath ? path.join(st.vaultPath, ...normRel(relPath).split('/')) : st.vaultPath;
    if (!isPathInsideVault(st.vaultPath, full)) return '';
    return resolveObsidianUri(full, vaults);
  }

  function status() {
    const st = loadState();
    const discoveredVaults = discoverObsidianVaults(appDataDir);
    return {
      enabled: st.enabled,
      vaultPath: st.vaultPath,
      vaultName: st.vaultPath ? path.basename(st.vaultPath) : '',
      direction: st.direction,
      exportSubdir: st.exportSubdir,
      almanacSubdir: st.almanacSubdir,
      lastSyncAt: st.lastSyncAt,
      lastError: st.lastError,
      stats: st.stats,
      discoveredVaults,
      watching: !!watcher,
      openFolderUri: st.vaultPath ? resolveObsidianUri(st.vaultPath, discoveredVaults) : '',
    };
  }

  // 若配置了默认仓库且首次尚未初始化，立即持久化并启动监听
  const initSt = loadState();
  if (initSt.enabled && initSt.vaultPath) {
    saveState(initSt);
  }

  return {
    status,
    updateConfig,
    syncNow,
    startWatcher,
    stopWatcher,
    writeVaultNote,
    getOpenUri,
  };
}
