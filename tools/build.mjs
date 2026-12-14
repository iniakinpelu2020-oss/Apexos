#!/usr/bin/env node
/* Build dist/ for Tauri (Windows .exe), Capacitor (Android .apk) and any static
 * host. No dependencies: the product is already plain HTML, CSS and JS.
 *
 *   node tools/build.mjs
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

const FILES = [
  'index.html',
  'app.js',
  'registry.js',
  'styles.css',
  'sw.js',
  'manifest.json',
  'apex-login.js',
  '404.html',
  '_headers',
  '_redirects',
  'icon-192.png',
  'icon-512.png'
];

const DIRS = ['shared', 'apps'];

function copy(name) {
  const from = join(root, name);
  if (!existsSync(from)) {
    console.warn(`skip (missing): ${name}`);
    return;
  }
  mkdirSync(dirname(join(dist, name)), { recursive: true });
  cpSync(from, join(dist, name), { recursive: true });
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

[...FILES, ...DIRS].forEach(copy);

/* The setup guide is linked from the Server settings app. */
if (existsSync(join(root, 'pocketbase', 'README.md'))) {
  mkdirSync(join(dist, 'pocketbase'), { recursive: true });
  cpSync(join(root, 'pocketbase', 'README.md'), join(dist, 'pocketbase', 'README.md'));
}

/* Service worker version follows the build, so a new build is picked up. */
if (existsSync(join(dist, 'sw.js'))) {
  const stamp = Date.now().toString(36);
  const source = readFileSync(join(dist, 'sw.js'), 'utf8').replace(/__BUILD__/g, stamp);
  writeFileSync(join(dist, 'sw.js'), source);
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const apps = existsSync(join(dist, 'apps'))
  ? readdirSync(join(dist, 'apps'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  : [];

writeFileSync(join(dist, 'build-info.json'), JSON.stringify({
  name: pkg.name,
  version: pkg.version,
  built: new Date().toISOString(),
  shell: statSync(join(dist, 'index.html')).size,
  apps
}, null, 2) + '\n');

console.log(`dist/ ready: ${FILES.length + DIRS.length} entries, ${apps.length} apps`);
console.log(`apps: ${apps.join(', ') || 'none'}`);
