#!/usr/bin/env node
/* Local static server for ApexOS.
 *
 *   node tools/serve.mjs [port] [--pb http://127.0.0.1:8090]
 *
 * Serves dist/ when it exists, otherwise the repo root. An unknown path gets
 * 404.html with status 404, like Cloudflare Pages does when 404.html is at the
 * root of the build. Answering every path with the shell hides typos and missing
 * apps.
 *
 * --pb mounts a PocketBase server under /pb. This is dev tooling: it lets a
 * single origin (and a preview URL) talk to a server on another port without
 * mixed-content trouble. Production points the app at the real server address
 * in Server settings.
 */
import { createServer, request as httpRequest } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = existsSync(join(here, 'dist')) ? join(here, 'dist') : here;
const args = process.argv.slice(2);
const pbIndex = args.indexOf('--pb');
const pbTarget = pbIndex !== -1 ? new URL(args[pbIndex + 1] || 'http://127.0.0.1:8090') : null;
const port = Number(args[0] || process.env.PORT || 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2'
};

function safePath(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const full = join(root, clean);
  return full.startsWith(root + sep) || full === root ? full : null;
}

async function send(res, file, status) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  const body = await readFile(file);
  res.writeHead(status || 200, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'Service-Worker-Allowed': '/'
  });
  res.end(body);
}

function proxyPb(req, res) {
  const target = new URL(req.url.replace(/^\/pb/, '') || '/', pbTarget);
  const forwarded = httpRequest({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    path: target.pathname + target.search,
    method: req.method,
    headers: Object.assign({}, req.headers, { host: target.host })
  }, (upstream) => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  forwarded.on('error', () => {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('PocketBase is not reachable at ' + pbTarget.origin);
  });
  req.pipe(forwarded);
}

createServer(async (req, res) => {
  if (pbTarget && (req.url || '').startsWith('/pb/')) {
    proxyPb(req, res);
    return;
  }

  const urlPath = (req.url || '/').split('?')[0];
  let target = safePath(urlPath);
  if (!target) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  try {
    const info = await stat(target);
    if (info.isDirectory()) target = join(target, 'index.html');
    await send(res, target);
    return;
  } catch (err) {
    /* fall through */
  }

  const hasExtension = extname(urlPath) !== '';

  /* A directory URL without a slash, e.g. /apps/chat -> /apps/chat/ */
  if (!hasExtension && !urlPath.endsWith('/')) {
    const withSlash = safePath(urlPath + '/');
    if (withSlash && existsSync(join(withSlash, 'index.html'))) {
      res.writeHead(302, { Location: urlPath + '/' }).end();
      return;
    }
  }

  /* Cloudflare Pages answers an unknown path with 404.html and status 404 once
     that file exists at the root, so local runs must do the same. */
  const notFound = join(root, '404.html');
  if (existsSync(notFound)) {
    const body = await readFile(notFound);
    res.writeHead(404, { 'Content-Type': TYPES['.html'] });
    res.end(body);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 ' + urlPath);
}).listen(port, '0.0.0.0', () => {
  console.log(`ApexOS on http://127.0.0.1:${port} (root: ${root})`);
});
