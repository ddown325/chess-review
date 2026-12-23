// api.js — chess.com public API wrapper, tuned for speed.
//
// Fetch strategy: the same-origin /pub proxy AND a direct api.chess.com call
// race at the same instant — first valid response wins. On static hosting
// where both lose, public CORS relays are raced as the fallback lane, and the
// multi-game PGN endpoint is the last resort for month archives.
//
// Freshness: cached months paint instantly (stale entries allowed) while the
// newest months are always re-fetched live — games finished minutes ago show
// up with zero cache-wait.

const DIRECT = 'https://api.chess.com/pub';
// relative on purpose: works on a plain static host (GitHub Pages) and behind
// the local dev proxy; a 404 here simply loses the race and falls through
const PROXY = 'pub';

const monthCache = new Map();
const monthInflight = new Map();

class ApiError extends Error {
  constructor(msg, kind) { super(msg); this.kind = kind; }
}

const safeUrl = (u) => { try { return new URL(u); } catch { return null; } };

/** Accepts bare array [...] or {"games":[...]} — chess.com has served both. */
const shapeGames = (d) => Array.isArray(d) ? d : (d && Array.isArray(d.games) ? d.games : null);

function fetchWithTimeout(url, opts = {}, ms = 9000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal })
    .finally(() => clearTimeout(t));
}

/* ---------------- persistent cache (Cache API) ---------------- */

// Successful lookups are cached locally so repeat visits work even when live
// chess.com calls are rate-limited or blocked.
const CACHE_NAME = 'chessreview-v2';
const TTL = { player: 6 * 3600e3, archives: 6 * 3600e3, month: 7 * 86400e3, monthNow: 10 * 60e3 };

function cacheKey(kind, id) { return 'https://chessreview.local/' + kind + '/' + id; }

async function cacheGet(key, opts = {}) {
  try {
    if (!('caches' in window)) return null;
    const c = await caches.open(CACHE_NAME);
    const r = await c.match(key);
    if (!r) return null;
    const j = await r.json();
    if (!j || !j.t) return null;
    // stale reads are allowed for the instant first paint — a fresh copy is
    // already on its way in the background
    if (!opts.allowStale && Date.now() - j.t > (j.ttl || TTL.month)) return null;
    return j.data;
  } catch { return null; }
}

async function cachePut(key, data, ttl) {
  try {
    if (!('caches' in window) || !data) return;
    const c = await caches.open(CACHE_NAME);
    await c.put(key, new Response(JSON.stringify({ t: Date.now(), ttl, data }), { headers: { 'Content-Type': 'application/json' } }));
  } catch {}
}

function monthTTL(archiveUrl) {
  const m = (archiveUrl || '').match(/\/(\d{4})\/(\d{2})(?:\?|$)/);
  if (m) {
    const now = new Date();
    if (+m[1] === now.getUTCFullYear() && +m[2] === now.getUTCMonth() + 1) return TTL.monthNow;
  }
  return TTL.month;
}

/* ---------------- public CORS relays ---------------- */

// On static hosting (GitHub Pages) there is no same-origin proxy, and chess.com's
// Cloudflare may reject direct browser calls. Last resort: public CORS relays,
// raced against each other so the fastest one wins.
const RELAY = [
  { wrap: (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u), text: false, headers: null },
  // jina changes its response shape to a wrapper object when asked for JSON —
  // ask for text/plain so it returns the raw body inside its text preamble
  { wrap: (u) => 'https://r.jina.ai/' + u, text: true, headers: { Accept: 'text/plain' } },
];
const relayCands = (url) => RELAY.map((f) => ({ url: f.wrap(url), text: f.text, headers: f.headers }));

/** jina returns reader preamble + raw JSON body — find the JSON within the text. */
function extractJson(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') continue;
    try { return JSON.parse(text.slice(i)); } catch {}
  }
  return null;
}

/** identity of one game, shared between the JSON and PGN forms of a month */
const gameStamp = (g) => (g.end_time || 0) + '|' + ((g.white && g.white.username) || '?') + '|' + ((g.black && g.black.username) || '?');

/** union of the JSON and PGN views of a month — JSON entries win (uuid,
 *  accuracy, rated flags), PGN-only entries (usually the newest games) join
 *  the end. Returns whichever list is usable, or null if neither is. */
function mergeMonthViews(jsonGames, pgnGames) {
  if (!jsonGames || !jsonGames.length) return (pgnGames && pgnGames.length) ? pgnGames : null;
  if (!pgnGames || !pgnGames.length) return jsonGames;
  const seen = new Set(jsonGames.map(gameStamp));
  const extra = pgnGames.filter((g) => !seen.has(gameStamp(g)));
  return extra.length ? jsonGames.concat(extra) : jsonGames;
}

/* ---------------- race helpers ---------------- */

/**
 * Fire every candidate at once; the first response that parses and passes
 * `valid` wins and aborts the others. Never throws — resolves
 * { ok, data, results } where results is the per-candidate outcome
 * (url + HTTP status; status 0 = network/CORS failure).
 */
function raceJSON(candidates, timeoutMs = 9000, valid = () => true) {
  return new Promise((resolve) => {
    const results = new Array(candidates.length).fill(null);
    let pending = candidates.length;
    let done = false;
    if (!pending) { resolve({ ok: false, results }); return; }
    const ctrl = new AbortController();
    const finish = (out) => {
      if (done) return;
      done = true;
      resolve(out);
      try { ctrl.abort(); } catch {}   // kill the losing downloads mid-flight
    };
    candidates.forEach((c, i) => {
      (async () => {
        try {
          const res = await fetchWithTimeout(c.url, { headers: c.headers || { Accept: 'application/json' }, signal: ctrl.signal }, timeoutMs);
          if (res.ok) {
            let j = null;
            try { j = c.text ? extractJson(await res.text()) : await res.json(); } catch { j = null; }
            if (j && !j.error && valid(j)) {
              results[i] = { url: c.url, status: res.status, data: j };
              finish({ ok: true, data: j, results });
              return;
            }
            results[i] = { url: c.url, status: res.status || 200, ct: res.headers.get('content-type') || '' };
          } else {
            results[i] = { url: c.url, status: res.status, ct: res.headers.get('content-type') || '' };
          }
        } catch { results[i] = { url: c.url, status: 0 }; }
        pending--;
        if (pending === 0) finish({ ok: false, results });
      })();
    });
  });
}

/** Same race, but for raw PGN text responses. Resolves { ok, text, results }. */
function raceText(candidates, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const results = new Array(candidates.length).fill(null);
    let pending = candidates.length;
    let done = false;
    if (!pending) { resolve({ ok: false, results }); return; }
    const ctrl = new AbortController();
    const finish = (out) => {
      if (done) return;
      done = true;
      resolve(out);
      try { ctrl.abort(); } catch {}
    };
    candidates.forEach((c, i) => {
      (async () => {
        try {
          const res = await fetchWithTimeout(c.url, { headers: c.headers || { Accept: 'application/x-chess-pgn, text/plain, */*' }, signal: ctrl.signal }, timeoutMs);
          if (res.ok) {
            const t = await res.text();
            if (t && t.includes('[Event')) {
              results[i] = { url: c.url, status: res.status };
              finish({ ok: true, text: t, results });
              return;
            }
            results[i] = { url: c.url, status: res.status || 200 };
          } else {
            results[i] = { url: c.url, status: res.status };
          }
        } catch { results[i] = { url: c.url, status: 0 }; }
        pending--;
        if (pending === 0) finish({ ok: false, results });
      })();
    });
  });
}

/* ---------------- multi-game PGN fallback parsing ---------------- */

function deriveTimeClass(tc) {
  if (!tc) return null;
  if (tc.includes('/')) return 'daily'; // 1/259200 style: N moves per period
  const parts = tc.split('+').map(Number);
  if (parts.some(p => Number.isNaN(p))) return null;
  const t = parts[0] + (parts[1] || 0) * 40;
  if (t < 180) return 'bullet';
  if (t < 480) return 'blitz';
  if (t < 1500) return 'rapid';
  return 'daily';
}

function gameFromHeaders(h, pgn) {
  const event = h.Event || '';
  const em = event.match(/\b(bullet|blitz|rapid|daily)\b/i);
  const vm = event.match(/\b(chess960|kingofthehill|three-check|crazyhouse|bughouse|racing-kings)\b/i);
  let rules = 'chess';
  if (vm) rules = { 'chess960': 'chess960', 'kingofthehill': 'kingofthehill', 'three-check': '3check', 'crazyhouse': 'crazyhouse', 'bughouse': 'bughouse', 'racing-kings': 'racingkings' }[vm[1].toLowerCase()];
  else if (h.Variant && h.Variant !== 'Standard') rules = h.Variant.toLowerCase();

  let end_time = null;
  try {
    // EndDate/EndTime is when the game ended — matches the JSON archive's
    // end_time, so the same game fingerprints the same in both views
    const dt = (h.EndDate || h.UTCDate), tm = (h.EndTime || h.UTCTime);
    if (dt && tm && /^\d{4}\.\d{2}\.\d{2}/.test(dt)) {
      const [y, mo, d] = dt.split('.').map(Number);
      const [hh, mm, ss] = tm.split(':').map(Number);
      end_time = Date.UTC(y, mo - 1, d, hh || 0, mm || 0, ss || 0) / 1000;
    } else if (h.UTCDate && h.UTCTime) {
      const [y, mo, d] = h.UTCDate.split('.').map(Number);
      const [hh, mm, ss] = h.UTCTime.split(':').map(Number);
      end_time = Date.UTC(y, mo - 1, d, hh || 0, mm || 0, ss || 0) / 1000;
    } else if (h.Date && /^\d{4}\.\d{2}\.\d{2}/.test(h.Date)) {
      const [y, mo, d] = h.Date.split('.').map(Number);
      end_time = Date.UTC(y, mo - 1, d) / 1000;
    }
  } catch {}

  const result = h.Result || '*';
  const winSide = result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;

  return {
    pgn,
    white: { username: h.White || '?', rating: h.WhiteElo ? +h.WhiteElo : null, result: winSide === 'w' ? 'win' : (winSide ? 'lose' : 'draw') },
    black: { username: h.Black || '?', rating: h.BlackElo ? +h.BlackElo : null, result: winSide === 'b' ? 'win' : (winSide ? 'lose' : 'draw') },
    time_class: em ? em[1].toLowerCase() : deriveTimeClass(h.TimeControl),
    time_control: h.TimeControl || null,
    rated: !/unrated|casual/i.test(event),
    rules,
    end_time,
    accuracies: null,
    source: 'chess.com',
  };
}

/** Split a chess.com multi-game PGN file into game objects. */
export function parseMultiPGN(text) {
  const games = [];
  const norm = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const chunks = norm.split(/\n\s*\n(?=\[Event)/g);
  for (let chunk of chunks) {
    chunk = chunk.trim();
    if (!chunk.startsWith('[Event')) continue;
    const movetext = chunk.replace(/\[[^\]]*\]/g, '').trim();
    if (!movetext) continue; // header-only chunk
    const h = {};
    const re = /\[(\w+)\s+"([^"]*)"\]/g;
    let m;
    while ((m = re.exec(chunk))) h[m[1]] = m[2];
    if (!h.White || !h.Black) continue;
    games.push(gameFromHeaders(h, chunk));
  }
  return games;
}

/* ---------------- core calls ---------------- */

/** Player/stats/archives: cache → raced lanes. `opts.fresh` skips the cache
 *  read and goes straight to the network (the fresh copy is re-cached). */
async function pub(path, opts = {}) {
  const kind = path.endsWith('/games/archives') ? 'archives'
    : /\/stats$/.test(path) ? 'stats'
    : /^\/player\/[^/]+$/.test(path) ? 'player' : null;
  if (kind && !opts.fresh) {
    const hit = await cacheGet(cacheKey(kind, path));
    if (hit) return hit;
  }
  const data = await pubLive(path, !!opts.fresh);
  if (kind && data) await cachePut(cacheKey(kind, path), data, kind === 'stats' ? 3600e3 : TTL[kind]);
  return data;
}

/** Live: fast lane (proxy + direct raced), then relay lane (relays raced).
 *  `bust` appends a one-off query param so no CDN or proxy along the way can
 *  serve a cached copy — used whenever freshness matters more than load. */
async function pubLive(path, bust = false) {
  const isPlayer = /^\/player\/[^/]+$/.test(path);
  const valid = isPlayer ? (d) => typeof d.username === 'string' : () => true;
  const P = path + (bust ? '?t=' + Date.now() : '');

  const fast = await raceJSON([{ url: PROXY + P }, { url: DIRECT + P }], 9000, valid);
  if (fast.ok) return fast.data;
  const fastR = fast.results.filter(Boolean);

  // a genuine chess.com 404 (came back through the direct call) is final
  if (fastR.some(r => r.url === DIRECT + P && r.status === 404)) {
    throw new ApiError('Not found (404).', 'notfound');
  }

  const relay = await raceJSON(relayCands(DIRECT + P), 9000, valid);
  if (relay.ok) return relay.data;

  const all = fastR.concat(relay.results.filter(Boolean));
  const any429 = all.some(r => r.status === 429);
  if (any429) throw new ApiError('chess.com rate limit hit, try again in a few seconds.', 'ratelimit');
  // the dev proxy passes chess.com's HTTP status through — trust its 404. A
  // static host (GitHub Pages) also 404s the /pub path, but as an HTML error
  // page for everything — that must NOT read as "player not found".
  if (fastR.some(r => r.url === PROXY + P && r.status === 404 && !(r.ct || '').includes('text/html'))) {
    throw new ApiError('Not found (404).', 'notfound');
  }
  throw new ApiError('Network error. Could not reach chess.com.', 'network');
}

export async function fetchPlayer(username) {
  const u = encodeURIComponent(username.trim());
  let data;
  try {
    data = await pub(`/player/${u}`);
  } catch (e) {
    if (e.kind === 'notfound' && u !== u.toLowerCase()) {
      // chess.com usernames are case-insensitive; retry lowercase before giving up
      try { data = await pub(`/player/${u.toLowerCase()}`); }
      catch { throw new ApiError(`Player "${username}" not found on chess.com.`, 'notfound'); }
    } else if (e.kind === 'notfound') {
      throw new ApiError(`Player "${username}" not found on chess.com.`, 'notfound');
    } else throw e;
  }
  return data;
}

export async function fetchStats(username) {
  try { return await pub(`/player/${encodeURIComponent(username)}/stats`); }
  catch { return null; } // stats are optional decoration
}

export async function fetchArchives(username, opts) {
  const data = await pub(`/player/${encodeURIComponent(username)}/games/archives`, opts || {});
  const list = Array.isArray(data) ? data : (data && Array.isArray(data.archives) ? data.archives : []);
  return list;
}

/* top players across every leaderboard — the name pool for live search */
let leadersCache = null;
export async function fetchLeaderboards() {
  if (leadersCache) return leadersCache;
  const key = cacheKey('leaderboards', 'global');
  try {
    const hit = await cacheGet(key);
    if (hit && hit.players) { leadersCache = hit; return hit; }
  } catch {}
  try {
    const data = await pubLive('/leaderboards');
    if (data && typeof data === 'object') {
      const players = new Map();
      for (const listName of Object.keys(data)) {
        for (const p of data[listName] || []) {
          if (!p || !p.username) continue;
          const prev = players.get(p.username.toLowerCase());
          if (!prev || (p.score || 0) > (prev.score || 0)) {
            players.set(p.username.toLowerCase(), {
              u: p.username, av: p.avatar || '', title: p.title || '',
              score: p.score || 0,
            });
          }
        }
      }
      const out = { players: [...players.values()] };
      cachePut(key, out, 24 * 3600e3);
      leadersCache = out;
      return out;
    }
  } catch {}
  return null;
}

/**
 * Fetch one monthly archive through the full raced cascade.
 * `opts.fresh` bypasses every cache and goes straight to the network — used
 * for the newest months so games played minutes ago show up right away.
 * Returns an array of games (possibly from the PGN endpoint) or throws.
 */
export async function fetchMonth(archiveUrl, opts = {}) {
  const fresh = !!(opts && opts.fresh);
  if (!fresh && monthCache.has(archiveUrl)) return monthCache.get(archiveUrl);
  const key = fresh ? 'fresh:' + archiveUrl : archiveUrl;
  if (monthInflight.has(key)) return monthInflight.get(key);
  const p = fetchMonthInner(archiveUrl, fresh).finally(() => monthInflight.delete(key));
  monthInflight.set(key, p);
  return p;
}

const settleMonth = (games, archiveUrl) => {
  monthCache.set(archiveUrl, games);
  cachePut(cacheKey('month', archiveUrl), games, monthTTL(archiveUrl));
  return games;
};

async function fetchMonthInner(archiveUrl, fresh) {
  if (!fresh) {
    const hit = await cacheGet(cacheKey('month', archiveUrl));
    if (hit) { monthCache.set(archiveUrl, hit); return hit; }
  }

  const u = safeUrl(archiveUrl);
  const isCC = u && u.origin === 'https://api.chess.com' && u.pathname.startsWith('/pub/');
  const apiPath = isCC ? u.pathname.slice(4) : null; // strip leading '/pub'

  if (apiPath) {
    const validGames = (d) => !!shapeGames(d);
    // fresh fetches carry a one-off query param so no CDN or the dev proxy can
    // answer from a stale copy — a game that just ended must actually come back
    const suffix = fresh ? '?t=' + Date.now() : '';
    const PJ = apiPath + suffix;          // JSON endpoint
    const PP = apiPath + '/pgn' + suffix; // multi-game PGN endpoint

    // fresh check on the CURRENT month: JSON and PGN endpoints race in parallel
    // and the results merge — whichever endpoint publishes a just-finished
    // game first, the user sees it. Relays join both races: on static hosting
    // (GitHub Pages) the fast lanes are dead and jina is the only carrier.
    if (fresh && monthTTL(archiveUrl) === TTL.monthNow) {
      const [jsonGames, pgnGames] = await Promise.all([
        raceJSON([{ url: PROXY + PJ }, { url: DIRECT + PJ }, ...relayCands(DIRECT + PJ)], 9000, validGames)
          .then((r) => (r.ok ? shapeGames(r.data) : null))
          .catch(() => null),
        // short cap: a dead PGN lane (some relays can't serve it) must not
        // hold the fresh fetch hostage — a healthy lane answers in well under 6s
        raceText([{ url: PROXY + PP }, { url: DIRECT + PP }, ...relayCands(DIRECT + PP)], 6000)
          .then((r) => (r.ok ? parseMultiPGN(r.text) : []))
          .catch(() => []),
      ]);
      const merged = mergeMonthViews(jsonGames, pgnGames);
      if (merged) return settleMonth(merged, archiveUrl);
      // both lanes failed — fall through to the full cascade below
    }

    // 1) JSON via raced fast lane (same-origin proxy + direct)
    const fast = await raceJSON([{ url: PROXY + PJ }, { url: DIRECT + PJ }], 9000, validGames);
    if (fast.ok) return settleMonth(shapeGames(fast.data), archiveUrl);

    // 2) public CORS relays, raced (static hosting / blocked direct call)
    const relay = await raceJSON(relayCands(DIRECT + PJ), 12000, validGames);
    if (relay.ok) return settleMonth(shapeGames(relay.data), archiveUrl);

    // 3) multi-game PGN endpoint — much smaller payload, all candidates raced
    const pgn = await raceText([
      { url: PROXY + PP },
      { url: DIRECT + PP },
      ...relayCands(DIRECT + PP),
    ], 12000);
    if (pgn.ok) {
      const fromPgn = parseMultiPGN(pgn.text);
      if (fromPgn.length) return settleMonth(fromPgn, archiveUrl);
    }

    const all = [...fast.results, ...relay.results].filter(Boolean);
    const any429 = all.some(r => r.status === 429);
    throw new ApiError(
      any429
        ? 'chess.com rate limit hit, try again in a few seconds.'
        : "chess.com wouldn't serve this month's games just now, give it a moment and retry.",
      any429 ? 'ratelimit' : 'badjson');
  }

  // non-chess.com URL — try it directly
  const r = await raceJSON([{ url: archiveUrl }], 12000);
  const games = r.ok ? shapeGames(r.data) : null;
  if (games) { monthCache.set(archiveUrl, games); return games; }
  throw new ApiError('Could not load games: bad response.', 'badjson');
}

/**
 * Recent months, newest first — three overlapping stages:
 *   1. INSTANT : every month already in the local cache paints immediately
 *                (stale entries allowed — a fresh copy is seconds away).
 *   2. FRESH   : the newest 2 months are always re-fetched live, in parallel,
 *                so games finished minutes ago appear with zero cache-wait.
 *   3. FILL    : months missing from the cache stream in, in parallel
 *                batches of 4, stopping once there's plenty to browse.
 * `onGames(games, done)` fires after every stage so the UI can re-paint.
 */
export async function fetchRecent(archiveUrls, maxMonths = 12, enough = 25, onGames = null) {
  const urls = archiveUrls.slice(-maxMonths).reverse();
  const monthGames = new Map(); // archive url → latest known games for it
  const paint = (done) => {
    const games = [];
    for (const u of urls) { const g = monthGames.get(u); if (g) games.push(...g); }
    games.sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
    if (onGames) { try { onGames(games, done); } catch {} }
    return games;
  };

  // 1) instant paint from whatever is already on disk — warm visits go from
  //    "submit" to "games on screen" with no network on the critical path
  const had = await Promise.all(urls.map(async (u) => {
    const d = await cacheGet(cacheKey('month', u), { allowStale: true });
    if (d) { monthGames.set(u, d); monthCache.set(u, d); }
    return !!d;
  }));
  paint(false);

  // 2) the newest months are always checked live — this is what makes games
  //    finished minutes ago appear right away instead of after a cache wait
  const FRESH = 2;
  const freshUrls = urls.slice(0, FRESH);
  await Promise.allSettled(freshUrls.map(async (u) => {
    const games = await fetchMonth(u, { fresh: true });
    if (Array.isArray(games)) monthGames.set(u, games);
  }));
  paint(false);

  // 3) fill in months we have nothing for, in parallel batches — skipped
  //    entirely when the cache + fresh pass already gave plenty to browse
  const rest = urls.filter((u, i) => !had[i] && !monthGames.has(u));
  const count = () => { let n = 0; for (const g of monthGames.values()) n += g.length; return n; };
  const BATCH = 4;
  for (let i = 0; i < rest.length; i += BATCH) {
    if (count() >= enough) break;
    const batch = rest.slice(i, i + BATCH);
    const rs = await Promise.allSettled(batch.map((murl) => fetchMonth(murl)));
    for (const [k, r] of rs.entries()) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) monthGames.set(batch[k], r.value);
    }
    paint(false);
  }

  return paint(true);
}

export { ApiError };
