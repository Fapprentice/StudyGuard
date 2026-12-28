const norm = (s) => String(s || '').toLowerCase().replace(/\.exe$/, '').trim();

export const DEFAULT_STUDY_APPS = new Set([
  'code', 'cursor', 'windsurf', 'zed', 'devenv',
  'idea64', 'pycharm64', 'clion64', 'goland64', 'webstorm64', 'rider64', 'androidstudio', 'studio64',
  'obsidian', 'typora', 'logseq', 'anki', 'zotero', 'onenote', 'xmind', 'notion',
  'sumatrapdf', 'acrobat', 'acrord32', 'foxitpdfreader', 'cajviewer',
  'winword', 'wps', 'powerpnt', 'notepad++',
  'open deeptutor', 'codex', 'claude',
  'nvim', 'neovim', 'jupyter', 'matlab', 'kicad', 'uv4', 'stm32cubeide',
]);

export function evaluateStudyContext({
  rows = [],
  chargeable = [],
  page = null,
  cliFocused = false,
  activeSession = null,
  idle = false,
  hasPhysicalSensor = false,
  physicalPresent = false,
  mobileEntertainSec = 0,
  studyApps = null,
  nowMs = Date.now(),
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError('rows must be an array');
  if (!Array.isArray(chargeable)) throw new TypeError('chargeable must be an array');
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be finite');

  const extraStudyApps = Array.isArray(studyApps)
    ? new Set(studyApps.map(norm).filter(Boolean))
    : null;
  const isStudyApp = (name) => {
    const n = norm(name);
    if (!n) return false;
    return DEFAULT_STUDY_APPS.has(n) || Boolean(extraStudyApps && extraStudyApps.has(n));
  };

  const fgRow = rows.find((r) => r && r.fg) || null;
  const fgChargeable = Boolean(fgRow && chargeable.some((r) => r === fgRow || (r && fgRow.pid != null && r.pid === fgRow.pid)));
  const noChargeable = chargeable.length === 0;

  const sessionRunning = Boolean(
    activeSession
    && typeof activeSession === 'object'
    && activeSession.questId
    && !activeSession.pausedAt
    && !activeSession.decisionTimerOnly
    && Date.parse(activeSession.endAt) > nowMs,
  );
  const onStudyPage = Boolean(fgRow && page?.browser && norm(page.browser) === norm(fgRow.name)
    && page.tier === 'study' && page.fresh && page.visible !== false && !fgChargeable);
  const focusStudy = Boolean(fgRow && ((cliFocused && noChargeable) || (sessionRunning && !fgChargeable)));
  const onStudyApp = Boolean(fgRow && !fgChargeable && isStudyApp(fgRow.name));
  const physicalDeskStudy = Boolean(
    hasPhysicalSensor
    && physicalPresent === true
    && noChargeable
    && (Number(mobileEntertainSec) || 0) === 0
    && (onStudyPage || focusStudy || onStudyApp || sessionRunning),
  );

  const locked = ['lockapp', 'logonui'].includes(norm(fgRow?.name));
  const learning = !locked && (((onStudyPage || focusStudy || onStudyApp) && !idle) || physicalDeskStudy);
  const pageActive = Boolean(
    (page && page.fresh && page.visible !== false)
    || focusStudy
    || onStudyApp
    || physicalDeskStudy,
  );
  const source = onStudyPage
    ? 'study_page'
    : (focusStudy ? 'focus_session' : (onStudyApp ? 'study_app' : (physicalDeskStudy ? 'physical_desk' : 'none')));

  return {
    onStudyPage,
    focusStudy,
    onStudyApp,
    sessionRunning,
    physicalDeskStudy,
    learning,
    pageActive,
    source,
    fgApp: fgRow ? norm(fgRow.name) : '',
  };
}

// ---------- 额度分类 ----------

// 返回 null 表示「放行」，返回字符串表示「计入额度」及原因
export function classify(proc, { protectNames, allowNames, allowPaths, autoSystem, winDir, systemNames }) {
  const name = norm(proc.name);
  const p = String(proc.path || '').toLowerCase();

  if (protectNames.has(name)) return null;
  if (allowNames.has(name)) return null;
  if (p && allowPaths.some((w) => p.startsWith(w))) return null;

  if (autoSystem) {
    if (p && p.startsWith(winDir)) return null;
    if (systemNames.has(name)) return null;
  }

  return p || name || '未知进程';
}

// ---------- 按应用归组（界面用，底层仍按 PID 执行） ----------

// Windows 商店应用的路径里带版本号和发布者哈希，必须截到包名，否则升级后会被当成两个应用
function uwpPackage(p) {
  const i = p.indexOf('\\windowsapps\\');
  if (i < 0) return null;
  const rest = p.slice(i + '\\windowsapps\\'.length);
  const first = rest.split('\\')[0] || '';
  return first
    .replace(/_+[a-z0-9]{13}$/i, '')
    .replace(/_\d+(\.\d+)*_[a-z0-9]+$/i, '')
    .replace(/_\d+(\.\d+)*$/, '');
}

// 应用的安装根目录：把 bin\cef\xxx 这类子目录收回上一级，
// 这样 steam.exe 和 steamwebhelper.exe 会归到同一个「Steam」
const ROOT_MARKS = ['\\program files (x86)\\', '\\program files\\', '\\local\\programs\\', '\\appdata\\roaming\\'];
function appRoot(dir) {
  const d = String(dir || '').toLowerCase();
  for (const m of ROOT_MARKS) {
    const i = d.indexOf(m);
    if (i < 0) continue;
    const rest = d.slice(i + m.length);
    const first = rest.split('\\')[0];
    if (first) return d.slice(0, i + m.length) + first;
  }
  return d;
}

function appKeyOf(proc, winDir) {
  const p = String(proc.path || '').toLowerCase();
  const n = norm(proc.name);
  if (!p) return 'n:' + n;
  // 系统目录里的程序按进程名分组，否则会把 system32 下互不相关的程序合成一个
  if (p.startsWith(winDir)) return 'n:' + n;
  const pkg = uwpPackage(p);
  if (pkg) return 'u:' + pkg;
  return 'd:' + appRoot(p.replace(/\\[^\\]+$/, ''));
}

// 产品名清理：去掉商标符号和 "Client WebHelper" 这类后缀
function cleanProd(s) {
  let v = String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, ' ').trim();
  if (!v) return '';
  if (/windows.*operating system/i.test(v)) return '';
  if (/^(microsoft|system|unknown)$/i.test(v)) return '';
  v = v.replace(/\s*(client\s*)?(web\s*)?helper$/i, '')
       .replace(/\s*(renderer|crashpad|updater|service)s?$/i, '')
       .trim();
  return v;
}

function pretty(s) {
  return String(s || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function labelOf(proc, key) {
  const prod = cleanProd(proc.prod);
  if (prod) return prod;

  if (key.startsWith('d:')) {
    const seg = key.slice(2).split('\\').filter(Boolean).pop() || '';
    if (seg) return pretty(seg);
  }
  return pretty(String(proc.name || key));
}

// 把一次采样的行聚成应用组
export function groupApps(rows, winDir) {
  const map = new Map();
  for (const r of rows) {
    const key = appKeyOf(r, winDir);
    if (!map.has(key)) {
      map.set(key, {
        key,
        label: labelOf(r, key),
        procs: [],
        counting: false,
        why: '',
        hasPath: !!r.path,
      });
    }
    const g = map.get(key);
    g.procs.push({ pid: r.pid, name: r.name, path: r.path || '', prod: r.prod || '' });
    if (r.counting) {
      g.counting = true;
      if (!g.why) g.why = r.why;
    }
    if (r.path) g.hasPath = true;
  }
  return [...map.values()].sort((a, b) => {
    if (a.counting !== b.counting) return a.counting ? -1 : 1;
    return a.label.localeCompare(b.label, 'zh');
  });
}
