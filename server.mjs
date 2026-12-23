// server.mjs — static file server + hardened chess.com public-API proxy.
//
// The proxy is what keeps games visible when chess.com starts rate-limiting or
// Cloudflare-challenging browser requests: it sends a proper User-Agent,
// serializes + spaces out upstream calls, retries 429/403/5xx with backoff,
// deduplicates concurrent requests and caches responses.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(__dirname, 'public');
const PORT = 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

const UA = 'chess-review-static-site/1.0 (contact: local game-review tool)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- upstream queue / cache / retry ---------------- */

const cache = new Map();      // key -> { status, ct, buf, t }
const inflight = new Map();   // key -> Promise
const BASE_TTL = 15 * 60 * 1000;

// serialize upstream calls with a small gap so we never burst
let chain = Promise.resolve();
function queued(fn) {
  const p = chain.then(() => sleep(110)).then(fn);
  chain = p.catch(() => {});
  return p;
}

function ttlFor(path) {
  const now = new Date();
  const m = path.match(/\/games\/(\d{4})\/(\d{2})(?:\?|$)/);
  if (m && +m[1] === now.getUTCFullYear() && +m[2] === now.getUTCMonth() + 1) {
    return 45 * 1000; // current month changes as games are played
  }
  return BASE_TTL;
}

async function upstream(pathAndQuery) {
  const timeoutMs = pathAndQuery.includes('/games/') ? 45000 : 20000; // month archives can be big
  return queued(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), timeoutMs);
        const r = await fetch('https://api.chess.com' + pathAndQuery, {
          signal: ctrl.signal,
          headers: { Accept: 'application/json', 'User-Agent': UA },
        });
        clearTimeout(to);
        if ((r.status === 429 || r.status === 403 || r.status >= 500) && attempt < 2) {
          const retryAfter = +(r.headers.get('retry-after') || 0);
          await sleep(Math.max(900, retryAfter * 1000, 900 * (attempt + 1)));
          continue;
        }
        const buf = Buffer.from(await r.arrayBuffer());
        return { status: r.status, ct: r.headers.get('content-type') || 'application/json', buf };
      } catch {
        if (attempt < 2) { await sleep(700 * (attempt + 1)); continue; }
        return { status: 502, ct: 'application/json', buf: Buffer.from('{"error":"upstream_unreachable"}') };
      }
    }
    return { status: 502, ct: 'application/json', buf: Buffer.from('{"error":"upstream_unreachable"}') };
  });
}

function serveJson(res, out) {
  res.writeHead(out.status, {
    'Content-Type': out.ct || 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(out.buf);
}

async function proxyPub(res, pathname, search) {
  const key = pathname + (search || '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlFor(key) && hit.status === 200) {
    serveJson(res, hit);
    return;
  }
  let p = inflight.get(key);
  if (!p) { p = upstream(key); inflight.set(key, p); }
  let out;
  try { out = await p; }
  catch { out = { status: 502, ct: 'application/json', buf: Buffer.from('{"error":"upstream_unreachable"}') }; }
  finally { inflight.delete(key); }
  if (out.status === 200) {
    cache.set(key, { ...out, t: Date.now() });
    if (cache.size > 400) cache.clear(); // crude memory bound
  }
  serveJson(res, out);
}

/* ---------------- static files ---------------- */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,OPTIONS',
        'Access-Control-Allow-Headers': 'Accept',
      });
      res.end();
      return;
    }

    if (pathname.startsWith('/pub/')) {
      await proxyPub(res, pathname, url.search);
      return;
    }

    let p = pathname;
    if (p === '/' || p.endsWith('/')) p += 'index.html';
    const filePath = normalize(join(ROOT, p));
    if (!filePath.startsWith(normalize(ROOT))) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    let data;
    try {
      data = await readFile(filePath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch (e) {
    res.writeHead(500).end('Server error');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`chess review site listening on http://0.0.0.0:${PORT}`);
});
