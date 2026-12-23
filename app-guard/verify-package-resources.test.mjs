import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyPackageResources } from './verify-package-resources.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'sg-static-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  write('main.js', "require('electron'); path.join(base, 'app-guard', 'guard.mjs');");
  const files = {
    'guard.mjs': "import './personal-state.mjs'; path.join(DIR, 'probe.ps1');",
    'personal-state.mjs': "throw Error('must never execute a runtime file');",
    'host3.html': '<script src="/assets/main.mjs"></script><link href="/assets/theme.css">',
    'hud.html': '<!doctype html>', 'config.json': 'not parsed', 'icon.ico': 'icon', 'probe.ps1': '# test',
    'ui-modules/main.mjs': "export { review } from './review.mjs';",
    'ui-modules/review.mjs': 'export const review = 1;',
    'ui-modules/theme.css': 'body{background:url("data:image/svg+xml,url(%23n)")}',
    'extension/manifest.json': JSON.stringify({ background: { service_worker: 'bg.js' },
      action: { default_popup: 'popup.html' }, content_scripts: [{ js: ['cs.js'] }] }),
    'extension/bg.js': '// background', 'extension/cs.js': '// content',
    'extension/popup.html': '<script src="popup.js"></script>', 'extension/popup.js': '// popup',
  };
  for (const [name, text] of Object.entries(files)) write('app-guard/' + name, text);
  const group = { from: 'app-guard', to: 'app-guard', filter: Object.keys(files) };
  write('theme-preload.js', "require('electron');");
  const build = { files: ['main.js', 'theme-preload.js', 'package.json'], extraResources: [group] };
  const check = () => {
    write('package.json', JSON.stringify({ main: 'main.js', build }));
    return verifyPackageResources(root);
  };
  return { root, write, check, group, build };
}

test('theme preload must be packaged and import only electron', t => {
  const { check, write, build } = fixture(t);
  write('theme-preload.js', "require('node:fs');");
  assert.throws(check, /Unexpected preload dependency/);
  build.files.splice(1, 1);
  assert.throws(check, /Electron entry/);
});

test('a file present on disk but missing from packaging fails for each runtime edge', (t) => {
  const { check, group } = fixture(t);
  assert.equal(check().resources, group.filter.length);
  const original = group.filter;
  for (const name of ['personal-state.mjs', 'probe.ps1', 'extension/bg.js', 'extension/cs.js',
    'extension/popup.js', 'ui-modules/review.mjs', 'ui-modules/main.mjs', 'ui-modules/theme.css']) {
    group.filter = original.filter(entry => entry !== name);
    assert.throws(check, error => error.message.includes('Unpackaged reference') && error.message.includes(name));
  }
});

test('reject unlisted literal imports, computed imports and broken local CSS assets', (t) => {
  const { check, write, group } = fixture(t);
  write('app-guard/guard.mjs', "import('./missing.mjs')");
  assert.throws(check, /missing\.mjs/);
  write('app-guard/guard.mjs', 'import(variable)');
  assert.throws(check, /Computed module/);
  write('app-guard/guard.mjs', "import '../outside.mjs'");
  assert.throws(check, /Unpackaged reference/);
  write('app-guard/guard.mjs', '// no imports');
  write('app-guard/ui-modules/theme.css', 'body{background:url(missing.png)}');
  assert.throws(check, /missing\.png/);
  group.filter.push('ui-modules/missing.png');
  assert.throws(check, /Missing, empty or linked/);
});

test('reject private paths, globs, duplicate destinations and non-explicit layouts', (t) => {
  const { check, group, build } = fixture(t);
  for (const bad of ['../escape.mjs', 'C:/profile.json', 'state.sqlite', 'profile.json', 'private.mjs',
    'ui-modules/../../escape.js', 'data/user.json', 'guard.mjs:ADS', 'NUL.mjs', '*.mjs', 'GUARD.mjs']) {
    group.filter.push(bad);
    assert.throws(check, /Unsafe or duplicate/);
    group.filter.pop();
  }
  group.from = '../app-guard';
  assert.throws(check, /explicit app-guard/);
  group.from = 'app-guard';
  build.files.push('**/*');
  assert.throws(check, /Electron entry/);
});

test('package verifier rejects linked resource directories before reading their contents', (t) => {
  const { root, check } = fixture(t);
  const other = mkdtempSync(path.join(root, 'other-'));
  symlinkSync(path.join(root, 'app-guard'), path.join(other, 'app-guard'), 'junction');
  writeFileSync(path.join(other, 'main.js'), '// synthetic');
  writeFileSync(path.join(other, 'theme-preload.js'), "require('electron');");
  check();
  writeFileSync(path.join(other, 'package.json'), JSON.stringify({
    main: 'main.js', build: { files: ['main.js', 'theme-preload.js', 'package.json'], extraResources: [
      { from: 'app-guard', to: 'app-guard', filter: ['guard.mjs'] },
    ] },
  }));
  assert.throws(() => verifyPackageResources(other), /linked package input/);
});
