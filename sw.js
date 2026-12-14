/* ApexOS shell service worker.
 *
 * One worker for the whole origin. It precaches the shell and the first-party
 * suite (chat, feed, wallet, files, server settings), then aims for
 * network-first so a new build shows up as soon as the server answers.
 *
 * A missing file must never come back as the desktop: navigation under
 * /apps/<slug>/ falls back only to that app's own cached page, and a file with
 * an extension falls back to the network error. That keeps a broken link
 * visible instead of nesting ApexOS inside ApexOS.
 */
const VERSION = 'apex-shell-v6-__BUILD__';

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './registry.js',
  './manifest.json',
  './404.html',
  './icon-192.png',
  './icon-512.png',
  './shared/apex-core.js',
  './shared/apex-net.js',
  './shared/apex-local.js',
  './shared/apex-ui.css',
  './apps/chat/',
  './apps/chat/index.html',
  './apps/chat/app.js',
  './apps/chat/manifest.json',
  './apps/feed/',
  './apps/feed/index.html',
  './apps/feed/app.js',
  './apps/feed/manifest.json',
  './apps/wallet/',
  './apps/wallet/index.html',
  './apps/wallet/app.js',
  './apps/wallet/manifest.json',
  './apps/files/',
  './apps/files/index.html',
  './apps/files/app.js',
  './apps/files/manifest.json',
  './apps/server/',
  './apps/server/index.html',
  './apps/server/app.js',
  './apps/server/manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.all(
        SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => null))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('apex-shell-') && key !== VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

function offlineText(message) {
  return new Response(message, {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

async function handleShell(request, url) {
  const cache = await caches.open(VERSION);
  const cached = await cache.match(request, { ignoreSearch: true });

  const network = fetch(request).then((response) => {
    if (response && response.ok && response.type === 'basic') {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  }).catch(() => null);

  if (request.mode === 'navigate') {
    const fresh = await network;
    if (fresh) return fresh;
    return cached || (await cache.match('./index.html')) || offlineText('ApexOS is offline and this page is not cached.');
  }

  return cached || (await network) || offlineText('Offline');
}

async function handleApp(request, url, slug) {
  const name = 'apex-app-' + slug;
  const own = (await caches.has(name)) ? await caches.open(name) : null;

  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      const target = own || (await caches.open(name));
      target.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (err) {
    const shell = await caches.open(VERSION);

    if (own) {
      const hit = await own.match(request, { ignoreSearch: true });
      if (hit) return hit;
    }

    const shellHit = await shell.match(request, { ignoreSearch: true });
    if (shellHit) return shellHit;

    if (request.mode === 'navigate') {
      const dir = '/apps/' + slug + '/';
      const index = (own && (await own.match(dir, { ignoreSearch: true }))) ||
        (await shell.match(dir, { ignoreSearch: true })) ||
        (await shell.match(dir + 'index.html', { ignoreSearch: true }));
      if (index) return index;
      return offlineText('This Apex app is not cached yet. Open it once while the server is online.');
    }

    return offlineText('Offline');
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  /* Never step in front of the API. A PocketBase server is mounted at some
     base path and its realtime endpoint is an endless event stream: caching
     that would wedge the worker and delay every live update. */
  if (url.pathname.indexOf('/api/') !== -1 || url.pathname.indexOf('/_/') !== -1) return;
  if (String(request.headers.get('accept') || '').indexOf('text/event-stream') !== -1) return;

  if (url.pathname.startsWith('/apps/')) {
    const match = url.pathname.match(/^\/apps\/([^/]+)/);
    event.respondWith(handleApp(request, url, match ? match[1] : 'unknown'));
    return;
  }

  event.respondWith(handleShell(request, url));
});
