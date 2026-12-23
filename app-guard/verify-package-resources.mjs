// Inspect only explicit build inputs. No Electron startup, profile discovery,
// application imports, config parsing or directory traversal.
import { lstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';

const project = fileURLToPath(new URL('../', import.meta.url));
const allowed = /^(?:passport-tools\.py|[a-z0-9_-]+\.mjs|(?:lockwin|probe)\.ps1|(?:host3|hud)\.html|config\.json|icon\.ico|extension\/(?:manifest\.json|popup\.html|[a-z0-9_-]+\.js)|ui-modules\/[a-z0-9_-]+\.(?:css|m?js|png|webp|jpg|ico))$/i;
const posix = path.posix;

function checkedFile(root, name) {
  let file = root;
  const parts = name.split('/');
  for (const part of parts) {
    file = path.join(file, part);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || (file === path.join(root, name)
      ? !info.isFile() || !info.size || info.nlink > 1 : !info.isDirectory())) {
      throw new Error('Missing, empty or linked package input: ' + name);
    }
  }
  return file;
}

// ESLint is an existing direct dev dependency. Use its parser, not a regex
// over comments, strings or multilingual JS. Inline directives are disabled.
function scanScript(linter, file, src, need) {
  const preload = file === 'theme-preload.js';
  function dependency(node) {
    const value = node?.value;
    if (typeof value !== 'string') throw new Error('Computed module reference in ' + file);
    if (preload) {
      if (value !== 'electron') throw new Error('Unexpected preload dependency: ' + value);
      return;
    }
    if (isBuiltin(value) || (file === 'main.js' && value === 'electron')) return;
    if (file === 'main.js' || !/^(?:\.{1,2}\/|\/assets\/)/.test(value)) {
      throw new Error('Unsupported runtime dependency in ' + file);
    }
    need(value);
  }
  const rule = { create: () => ({
    ImportDeclaration: n => dependency(n.source),
    ExportAllDeclaration: n => dependency(n.source),
    ExportNamedDeclaration(n) { if (n.source) dependency(n.source); },
    ImportExpression: n => dependency(n.source),
    NewExpression(n) {
      if (n.callee.name === 'URL' && n.arguments[1]?.object?.type === 'MetaProperty'
          && n.arguments[1].property?.name === 'url') dependency(n.arguments[0]);
    },
    CallExpression(n) {
      if (n.callee.name === 'require') dependency(n.arguments[0]);
      if (n.callee.object?.name !== 'path' || n.callee.property?.name !== 'join') return;
      const [base, ...tail] = n.arguments;
      if (file === 'main.js' && base?.name === 'base' && tail[0]?.value === 'app-guard') tail.shift();
      else if (file !== 'guard.mjs' || base?.name !== 'DIR') return;
      if (tail.length && tail.every(t => typeof t.value === 'string')) {
        const rel = tail.map(t => t.value).join('/');
        if (rel !== 'extension') need(rel);
      }
    },
  }) };
  const errors = linter.verify(src, [{
    languageOptions: { sourceType: file === 'main.js' || preload ? 'commonjs' : 'module' },
    plugins: { resources: { rules: { scan: rule } } },
    rules: { 'resources/scan': 'error' },
  }], { filename: 'runtime.js', allowInlineConfig: false });
  if (errors.length) throw new Error('Cannot parse ' + file + ' at line ' + errors[0].line);
}

export function verifyPackageResources(root = project) {
  if (!path.isAbsolute(root) || lstatSync(path.resolve(root)).isSymbolicLink()) throw new Error('Unsafe project root');
  const pkg = JSON.parse(readFileSync(checkedFile(root, 'package.json'), 'utf8'));
  const build = pkg.build;
  if (pkg.main !== 'main.js' || !Array.isArray(build?.files) || build.files.length !== 3
    || !['main.js', 'theme-preload.js', 'package.json'].every(f => build.files.includes(f))
    || build.extraFiles || !Array.isArray(build.extraResources) || build.extraResources.length !== 1) {
    throw new Error('Unexpected Electron entry or build layout');
  }
  const group = build.extraResources[0];
  if (group?.from !== 'app-guard' || group.to !== 'app-guard' || !Array.isArray(group.filter)) {
    throw new Error('Expected explicit app-guard resources');
  }
  // Outside app.asar, guard has no node_modules fallback. Only permit the
  // pinned, self-contained model closure, including both upstream licenses.
  let pins = {};
  const digest = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
  if (group.filter.includes('fsrs7-shadow.mjs')) {
    const manifest = readFileSync(checkedFile(root, 'app-guard/fsrs7-vendor-lock.json'), 'utf8');
    if (digest(manifest) !== 'df5f7aacaad9ce3f5eb229f02f87518fda22ef7e3050f98f3dc644b35731792c') {
      throw new Error('Unexpected FSRS vendor manifest');
    }
    pins = JSON.parse(manifest).sha256;
    for (const [file, hash] of Object.entries(pins)) {
      if (!group.filter.includes(file) || digest(readFileSync(checkedFile(root, 'app-guard/' + file), 'utf8')) !== hash) {
        throw new Error('Missing or altered FSRS dependency: ' + file);
      }
    }
  }
  const names = new Set();
  const seen = new Set();
  for (const name of group.filter) {
    if (typeof name !== 'string' || (!allowed.test(name) && !Object.hasOwn(pins, name))
      || /^(?:private|profile|credentials|secrets|tokens?)[._-]/i.test(posix.basename(name)) || /^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(posix.basename(name))
      || seen.has(name.toLowerCase())) throw new Error('Unsafe or duplicate package resource');
    names.add(name);
    seen.add(name.toLowerCase());
  }
  const files = new Map([['main.js', checkedFile(root, 'main.js')]]);
  for (const name of names) files.set(name, checkedFile(root, 'app-guard/' + name));
  let links = 0;
  function need(file, ref) {
    const value = ref.split(/[?#]/, 1)[0];
    const target = value.startsWith('/assets/') ? 'ui-modules/' + value.slice(8)
      : posix.join(posix.dirname(file), value);
    const outsideBrowser = file.startsWith('ui-modules/') && !target.startsWith('ui-modules/');
    if (outsideBrowser || (value.startsWith('/') && !value.startsWith('/assets/')) || !value || /[%\\:]/.test(value) || !names.has(target)) {
      throw new Error('Unpackaged reference in ' + file + ': ' + (allowed.test(target) ? target : '<unsafe>'));
    }
    links++;
  }
  for (const name of ['guard.mjs', 'host3.html', 'hud.html', 'config.json', 'icon.ico', 'extension/manifest.json']) need('main.js', name);
  const linter = new Linter();
  const preload = readFileSync(checkedFile(root, 'theme-preload.js'), 'utf8');
  scanScript(linter, 'theme-preload.js', preload);
  for (const [file, location] of files) {
    if (!/\.(?:m?js|html|css)$/.test(file) && file !== 'extension/manifest.json') continue;
    const src = readFileSync(location, 'utf8');
    const ref = value => need(file, value);
    const asset = value => { if (!/^(?:https?:|data:|#)/i.test(value)) ref(value); };
    if (file === 'extension/manifest.json') {
      const ext = JSON.parse(src);
      ref(ext.background.service_worker);
      ref(ext.action.default_popup);
      for (const script of ext.content_scripts) for (const name of [...script.js, ...(script.css ?? [])]) ref(name);
    } else if (file.endsWith('.html')) {
      for (const m of src.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)\s*=\s*(["'])(.*?)\1/gi)) asset(m[2]);
    } else if (file.endsWith('.css')) {
      for (const m of src.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:url\(\s*|@import\s+)(?:"([^"]+)"|'([^']+)'|([^"')\s]+))/gi)) asset(m[1] ?? m[2] ?? m[3]);
    } else scanScript(linter, file, src, ref);
  }
  return { resources: names.size, links };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { resources, links } = verifyPackageResources();
  console.log('Verified ' + resources + ' explicit resources and ' + links + ' runtime references.');
}
