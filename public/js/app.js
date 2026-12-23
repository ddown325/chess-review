// app.js — application shell: landing, game picker, review orchestration

import { Chess } from '../lib/chess.min.js';
window.Chess = Chess; // other modules read it lazily at runtime

import { fetchPlayer, fetchStats, fetchArchives, fetchMonth, fetchRecent, fetchLeaderboards, ApiError } from './api.js';
import { parseGame, pgnHeaders } from './analysis.js';
import { ReviewController } from './review.js';
import { buildStyle } from './style.js';
import { engine } from './engine.js';
import { $sel, el, debounce, fmtDate, fmtTime, fmtTimeControl, timeClassLabel } from './util.js';

const state = {
  screen: 'landing',
  username: null,
  profile: null,
  archives: [],
  games: [],
  filtered: [],
  shown: 0,
  mode: 'recent',
  res: 'all',
  tc: 'all',
  sort: 'date',
  review: null,
  reviewFrom: 'games',
  currentReviewGame: null,
};

const CHUNK = 60;

/* ================= screen routing ================= */

function show(screen) {
  state.screen = screen;
  document.body.dataset.screen = screen;
  for (const s of ['landing', 'games', 'review']) {
    $sel('screen-' + s).hidden = (s !== screen);
  }
  window.scrollTo(0, 0);
}

/* ================= landing ================= */

/** Accept a bare username, @handle, or a pasted chess.com profile/game URL. */
function extractUsername(raw) {
  let s = (raw || '').trim();
  if (!s) return '';
  const urlM = s.match(/chess\.com\/(?:member|players|game\/(?:live\/)?[\w-]+)?\/?([A-Za-z0-9_-]{3,})/i);
  if (urlM && !/^game$/i.test(urlM[1])) return urlM[1];
  const atM = s.match(/^@([A-Za-z0-9_-]+)$/);
  if (atM) return atM[1];
  return s.replace(/\s+/g, '');
}

const MAX_RECENT = 6;

function loadRecent() {
  try { return JSON.parse(localStorage.getItem('cr-recent') || '[]'); } catch { return []; }
}

function pushRecent(profile) {
  if (!profile || !profile.username) return;
  const list = loadRecent().filter(p => p.u.toLowerCase() !== profile.username.toLowerCase());
  list.unshift({ u: profile.username, av: profile.avatar || '' });
  localStorage.setItem('cr-recent', JSON.stringify(list.slice(0, MAX_RECENT)));
}

function renderRecent() {
  const box = $sel('recentPlayers');
  if (!box) return;
  const list = loadRecent();
  box.innerHTML = '';
  if (!list.length) { box.hidden = true; return; }
  for (const p of list) {
    const chip = el('button', 'recent-chip');
    if (p.av) {
      const img = el('img');
      img.src = p.av;
      img.alt = '';
      chip.appendChild(img);
    } else {
      const dot = el('span', 'recent-dot');
      dot.textContent = '♞';
      chip.appendChild(dot);
    }
    chip.appendChild(document.createTextNode(p.u));
    chip.addEventListener('click', () => {
      $sel('usernameInput').value = p.u;
      $sel('usernameForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    box.appendChild(chip);
  }
  box.hidden = false;
}

function initLanding() {
  const saved = localStorage.getItem('cr-username');
  if (saved) $sel('usernameInput').value = saved;
  renderRecent();
  initSuggest();

  $sel('usernameForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = extractUsername($sel('usernameInput').value);
    const errBox = $sel('landingError');
    errBox.hidden = true;
    if (!name) {
      errBox.textContent = 'Enter a chess.com username first.';
      errBox.hidden = false;
      return;
    }
    if (name !== $sel('usernameInput').value.trim()) $sel('usernameInput').value = name;
    const btn = $sel('btnLoad');
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      await loadPlayer(name);
    } catch (e2) {
      errBox.textContent = e2.message || 'Could not load that player.';
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Find games';
    }
  });

  $sel('demoLink').addEventListener('click', (e) => {
    e.preventDefault();
    openReview(DEMO_GAME, 'landing');
  });

  $sel('tryPlayers').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-u]');
    if (!a) return;
    e.preventDefault();
    $sel('usernameInput').value = a.dataset.u;
    $sel('usernameForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

/* ================= live name suggestions ================= */

const POPULAR = [
  { u: 'hikaru', title: 'GM' }, { u: 'magnuscarlsen', title: 'GM' },
  { u: 'gothamchess', title: 'IM' }, { u: 'danielnaroditsky', title: 'GM' },
  { u: 'annacramling', title: 'IM' }, { u: 'botezlive', title: '' },
  { u: 'anishgiri', title: 'GM' }, { u: 'fabianocaruana', title: 'GM' },
  { u: 'ericrosen', title: 'NM' }, { u: 'penguingm1', title: 'GM' },
];

let suggest = {
  rows: [],
  active: -1,
  loadedLeaders: false,
};

async function primeSuggestPool() {
  if (suggest.loadedLeaders) return;
  suggest.loadedLeaders = true;
  const lb = await fetchLeaderboards();
  if (lb && Array.isArray(lb.players)) {
    suggest.leaders = lb.players;
    // the names just landed — repaint the box if it's open
    const input = $sel('usernameInput');
    if (input && document.activeElement === input) {
      suggest.rows = computeSuggest(input.value);
      suggest.active = suggest.rows.length ? 0 : -1;
      renderSuggest();
    }
  }
}

function suggestPool() {
  const recents = loadRecent().map((p) => ({ u: p.u, av: p.av || '', title: '', src: 'recent' }));
  const leaders = suggest.leaders || [];
  return recents.concat(leaders.map((p) => ({ ...p, src: 'top' })));
}

function computeSuggest(term) {
  const q = (term || '').trim().toLowerCase();
  const pool = [];
  const seen = new Set();
  for (const p of suggestPool()) {
    const k = p.u.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    pool.push(p);
  }
  if (!q) {
    // fresh box: recents first, then a few names people actually search for
    return pool.filter((p) => p.src === 'recent')
      .concat(POPULAR.map((p) => ({ ...p, src: 'popular' })))
      .slice(0, 8);
  }
  const starts = pool.filter((p) => p.u.toLowerCase().startsWith(q));
  const contains = pool.filter((p) => !p.u.toLowerCase().startsWith(q) && p.u.toLowerCase().includes(q));
  const popularHits = POPULAR.filter((p) => !starts.some((s) => s.u === p.u) && p.u.includes(q))
    .map((p) => ({ ...p, src: 'popular' }));
  return starts.concat(popularHits, contains).slice(0, 8);
}

function renderSuggest() {
  const box = $sel('suggestBox');
  if (!box) return;
  box.innerHTML = '';
  if (!suggest.rows.length) { box.hidden = true; return; }
  for (const [i, p] of suggest.rows.entries()) {
    const row = el('button', 'sg-row' + (i === suggest.active ? ' sg-active' : ''));
    row.type = 'button';
    const av = el('span', 'sg-av');
    if (p.av) {
      const img = el('img');
      img.alt = '';
      img.onerror = () => { img.remove(); av.textContent = (p.u[0] || '?').toUpperCase(); };
      img.src = p.av;
      av.appendChild(img);
    } else {
      av.textContent = (p.u[0] || '?').toUpperCase();
    }
    row.appendChild(av);
    if (p.title) row.appendChild(el('span', 'sg-title', p.title));
    row.appendChild(el('span', 'sg-name', p.u));
    if (p.score) row.appendChild(el('span', 'sg-score', String(p.score)));
    row.appendChild(el('span', 'sg-src', p.src === 'recent' ? 'recent' : p.src === 'top' ? 'leaderboard' : 'popular'));
    row.addEventListener('pointerdown', (e) => e.preventDefault()); // keep input focus
    row.addEventListener('click', () => chooseSuggest(p.u));
    box.appendChild(row);
  }
  box.hidden = false;
}

function chooseSuggest(u) {
  $sel('usernameInput').value = u;
  hideSuggest();
  $sel('usernameForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function hideSuggest() {
  const box = $sel('suggestBox');
  if (box) box.hidden = true;
  suggest.active = -1;
}

function initSuggest() {
  const input = $sel('usernameInput');
  if (!input) return;
  const box = $sel('suggestBox');
  if (!box) return;

  const refresh = () => {
    suggest.rows = computeSuggest(input.value);
    suggest.active = suggest.rows.length ? 0 : -1;
    renderSuggest();
  };

  input.addEventListener('focus', () => { primeSuggestPool(); refresh(); });
  input.addEventListener('input', debounce(() => {
    primeSuggestPool();
    refresh();
  }, 160));
  input.addEventListener('keydown', (e) => {
    if (box.hidden && e.key !== 'ArrowDown' && e.key !== 'Escape') return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      suggest.active = (suggest.active + 1) % Math.max(1, suggest.rows.length);
      renderSuggest();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      suggest.active = (suggest.active <= 0 ? suggest.rows.length - 1 : suggest.active - 1);
      renderSuggest();
    } else if (e.key === 'Enter' && !box.hidden && suggest.active >= 0 && suggest.rows[suggest.active]) {
      e.preventDefault();
      chooseSuggest(suggest.rows[suggest.active].u);
    } else if (e.key === 'Escape') {
      hideSuggest();
    }
  });
  input.addEventListener('blur', () => setTimeout(hideSuggest, 140));
  document.addEventListener('click', (e) => {
    if (!box.hidden && !e.target.closest('.input-wrap')) hideSuggest();
  });
  $sel('usernameForm').addEventListener('submit', () => hideSuggest(), true);
}

async function loadPlayer(name) {
  const profile = await fetchPlayer(name);
  state.username = profile.username;
  state.profile = profile;
  state.stats = null;
  localStorage.setItem('cr-username', profile.username);
  pushRecent(profile);
  renderPlayerCard();

  // stats are decoration — load them in the background and paint when ready
  fetchStats(profile.username)
    .catch(() => null)
    .then((s) => { state.stats = s; renderRatings(); });

  show('games');
  setGamesState('loading');
  try {
    state.archives = await fetchArchives(profile.username);
  } catch { state.archives = []; }
  renderMonthOptions();

  // the month list itself can go stale the moment a new month starts —
  // re-check it live in the background; if it grew, reload the list
  fetchArchives(profile.username, { fresh: true })
    .then((list) => {
      if (Array.isArray(list) && list.length > state.archives.length) {
        state.archives = list;
        renderMonthOptions();
        if (state.mode === 'recent') switchMonth('recent');
      }
    })
    .catch(() => {});

  await switchMonth('recent');
}

/* ================= player side ================= */

function renderPlayerCard() {
  const p = state.profile;
  const av = $sel('playerAvatar');
  if (p.avatar) {
    // chess.com occasionally blocks hotlinked avatars — fall back to an image relay
    av.onerror = () => {
      av.onerror = null;
      av.src = 'https://images.weserv.nl/?url=' + encodeURIComponent(p.avatar.replace(/^https?:\/\//, ''));
    };
    av.src = p.avatar;
  } else {
    av.removeAttribute('src');
  }
  $sel('playerName').innerHTML = '';
  if (p.title) {
    const t = el('span', 'title-chip', p.title);
    $sel('playerName').appendChild(t);
  }
  $sel('playerName').append(document.createTextNode(p.username));

  const bits = [];
  if (p.country) bits.push(countryLabel(p.country));
  if (p.joined) bits.push('member since ' + new Date(p.joined * 1000).getFullYear());
  if (p.followers !== undefined && p.followers !== null) bits.push(p.followers.toLocaleString() + ' followers');
  if (p.last_online) bits.push('online ' + fmtDate(p.last_online));
  $sel('playerMeta').textContent = bits.join(' · ');
}

/** the API sometimes returns country as a full URL — show just its code */
function countryLabel(c) {
  if (!c) return '';
  if (/^https?:\/\//i.test(c)) return (c.split('/').pop() || '').toUpperCase();
  return c;
}

function renderMonthOptions() {
  const sel = $sel('monthSelect');
  sel.innerHTML = '';
  const recent = el('option', null, 'Recent months');
  recent.value = 'recent';
  sel.appendChild(recent);
  let group = null;
  let curYear = null;
  for (const m of monthList(state.archives)) {
    const yr = Math.floor(m.key / 100);
    const mo = m.key % 100;
    if (yr !== curYear) {
      curYear = yr;
      group = el('optgroup');
      group.label = String(yr);
      sel.appendChild(group);
    }
    const o = el('option', null, new Date(yr, mo - 1).toLocaleDateString(undefined, { month: 'long' }));
    o.value = m.url;
    group.appendChild(o);
  }
}

function monthList(archiveUrls) {
  return archiveUrls
    .map((url) => {
      const m = url.match(/\/(\d{4})\/(\d{2})$/);
      return m ? {
        url,
        label: new Date(+m[1], +m[2] - 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
        key: +m[1] * 100 + +m[2],
      } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.key - a.key);
}

function renderRatings() {
  const row = $sel('ratingsRow');
  row.innerHTML = '';
  const st = state.stats || {};
  const defs = [
    ['chess_bullet', 'Bullet'],
    ['chess_blitz', 'Blitz'],
    ['chess_rapid', 'Rapid'],
    ['chess_daily', 'Daily'],
  ];
  for (const [key, label] of defs) {
    const chip = el('div', 'rating-chip');
    const lab = el('div', 'rc-label', label);
    const val = el('div', 'rc-value', '–');
    const s = st[key];
    if (s && s.last && s.last.rating) val.textContent = s.last.rating;
    chip.append(lab, val);
    row.appendChild(chip);
  }
}

/* ================= games list ================= */

function setGamesState(what) {
  $sel('gamesList').innerHTML = '';
  $sel('gamesMore').hidden = true;
  $sel('gamesSkeleton').hidden = what !== 'loading';
  $sel('gamesError').hidden = what !== 'error';
  $sel('gamesEmpty').hidden = what !== 'empty';
}

let monthRun = 0; // token so an overlapping month load can't stomp a newer one

async function switchMonth(mode) {
  const run = ++monthRun;
  state.mode = mode;
  setGamesState('loading');
  $sel('gamesMeta').textContent = '';
  const live = $sel('gamesLive');
  if (live) live.hidden = true;
  try {
    let games;
    if (mode === 'recent') {
      // cached months paint instantly, the newest ones re-fetched live so
      // games played minutes ago show up without any cache wait
      games = await fetchRecent(state.archives, 12, 25, (partial, done) => {
        if (run !== monthRun) return;
        state.games = partial;
        indexGames();
        applyFilters();
        if (live) live.hidden = done || !partial.length;
      });
      if (run !== monthRun) return;
      if (!games.length && state.archives.length) {
        // recent months empty? fall back to newest month that has games
        games = await fetchMonth(state.archives[state.archives.length - 1]);
        if (run !== monthRun) return;
      }
    } else {
      games = await fetchMonth(mode);
      if (run !== monthRun) return;
    }
    games.sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
    state.games = games;
    indexGames();
    applyFilters();
    renderRatings();
  } catch (e) {
    if (run !== monthRun) return;
    state.games = [];
    state.filtered = [];
    setGamesState('error');
    const msg = e.kind === 'ratelimit' ? e.message : 'Could not load games: ' + (e.message || 'unknown error');
    const box = $sel('gamesError');
    box.textContent = msg;
    const btn = el('button', 'btn btn-ghost', 'Retry');
    btn.style.marginTop = '10px';
    btn.addEventListener('click', () => switchMonth(state.mode));
    box.appendChild(btn);
  } finally {
    if (run === monthRun && live) live.hidden = true;
  }
}

function userSideOf(game) {
  const u = (state.profile && state.profile.username) || '';
  if ((game.white && game.white.username || '').toLowerCase() === u.toLowerCase()) return 'w';
  return 'b';
}

function outcomeOf(game) {
  const side = userSideOf(game) === 'w' ? game.white : game.black;
  const opp = userSideOf(game) === 'w' ? game.black : game.white;
  if (side && side.result === 'win') return 'win';
  if (opp && opp.result === 'win') return 'loss';
  return 'draw';
}

/** Precompute a lightweight per-game index once — filtering & sorting stay instant.
 *  Also folds JSON/PGN twins of the same game into one row (richer copy wins). */
function indexGames() {
  // one game, one row: entries sharing an identity stamp are the same game —
  // keep the richer copy (the JSON view carries uuid/accuracies)
  const seen = new Map();
  for (const g of state.games) {
    const k = gameKey(g);
    const prev = seen.get(k);
    if (!prev || (!prev.uuid && g.uuid)) seen.set(k, g);
  }
  if (seen.size !== state.games.length) state.games = [...seen.values()];

  for (const g of state.games) {
    if (g._ix) continue;
    const side = userSideOf(g);
    const opp = side === 'w' ? g.black : g.white;
    const h = pgnHeaders(g.pgn || '');
    g._ix = {
      side,
      oppName: (opp && opp.username) || '',
      oppLower: ((opp && opp.username) || '').toLowerCase(),
      oppRating: (opp && opp.rating) || 0,
      opening: (h.Opening || '').toLowerCase(),
      openingName: h.Opening || '',
      eco: h.ECO || '',
      moves: moveCountOf(g.pgn),
      end: g.end_time || 0,
    };
  }
}

function applyFilters() {
  const q = $sel('searchInput').value.trim().toLowerCase();
  const res = state.res;
  const tc = state.tc;
  state.filtered = state.games.filter((g) => {
    const ix = g._ix || {};
    if (tc !== 'all' && g.time_class !== tc) return false;
    if (res !== 'all' && outcomeOf(g) !== res) return false;
    if (q && !(ix.oppLower || '').includes(q) && !(ix.opening || '').includes(q)) return false;
    return true;
  });

  // sort (move counts & opponent ratings precomputed in the index)
  const rank = { win: 2, draw: 1, loss: 0 };
  const endOf = (g) => (g._ix ? g._ix.end : g.end_time || 0);
  const eloOf = (g) => (g._ix ? g._ix.oppRating : 0);
  const movesOf = (g) => (g._ix ? g._ix.moves : 0);
  const sorters = {
    date: (a, b) => endOf(b) - endOf(a),
    result: (a, b) => rank[outcomeOf(a)] - rank[outcomeOf(b)] || endOf(b) - endOf(a),
    rating: (a, b) => eloOf(b) - eloOf(a),
    moves: (a, b) => movesOf(b) - movesOf(a),
  };
  state.filtered.sort(sorters[state.sort] || sorters.date);

  state.shown = 0;
  $sel('gamesList').innerHTML = '';
  if (!state.filtered.length) {
    // months may still be streaming in — keep the skeleton instead of "empty"
    const live = $sel('gamesLive');
    const stillLoading = live && !live.hidden;
    setGamesState(stillLoading ? 'loading' : 'empty');
    $sel('gamesMeta').textContent = '';
    renderFilterChips();
    return;
  }
  setGamesState('done');
  renderFilterChips();
  const wins = state.filtered.filter(g => outcomeOf(g) === 'win').length;
  const losses = state.filtered.filter(g => outcomeOf(g) === 'loss').length;
  const draws = state.filtered.length - wins - losses;
  $sel('gamesMeta').textContent = `${state.filtered.length} ${state.filtered.length === 1 ? 'game' : 'games'} · ${wins} W / ${losses} L / ${draws} D`;
  renderMoreRows();
}

/** one-click filter chips (result + time class) with live counts */
function renderFilterChips() {
  const resBox = $sel('resChips');
  const tcBox = $sel('tcChips');
  if (!resBox || !tcBox) return;

  const counts = { win: 0, loss: 0, draw: 0 };
  const tcs = {};
  for (const g of state.games) {
    counts[outcomeOf(g)]++;
    if (g.time_class) tcs[g.time_class] = (tcs[g.time_class] || 0) + 1;
  }

  const mk = (parent, v, label, active) => {
    const b = el('button', 'fchip' + (active ? ' active' : ''));
    b.textContent = label;
    b.dataset.v = v;
    parent.appendChild(b);
  };

  resBox.innerHTML = '';
  mk(resBox, 'all', `All ${state.games.length}`, state.res === 'all');
  mk(resBox, 'win', `Wins ${counts.win}`, state.res === 'win');
  mk(resBox, 'loss', `Losses ${counts.loss}`, state.res === 'loss');
  mk(resBox, 'draw', `Draws ${counts.draw}`, state.res === 'draw');

  tcBox.innerHTML = '';
  mk(tcBox, 'all', 'All types', state.tc === 'all');
  for (const key of ['bullet', 'blitz', 'rapid', 'daily']) {
    if (tcs[key]) mk(tcBox, key, `${timeClassLabel(key)} ${tcs[key]}`, state.tc === key);
  }
}

function renderMoreRows() {
  const list = $sel('gamesList');
  const frag = document.createDocumentFragment();
  const end = Math.min(state.shown + CHUNK, state.filtered.length);
  for (let i = state.shown; i < end; i++) {
    const row = renderGameRow(state.filtered[i], i);
    row.classList.add('row-in');
    row.style.animationDelay = Math.min((i % CHUNK) * 14, 180) + 'ms';
    frag.appendChild(row);
  }
  list.appendChild(frag);
  state.shown = end;
  $sel('gamesMore').hidden = state.shown >= state.filtered.length;
  const btnMore = $sel('btnMoreGames');
  btnMore.textContent = `Show more (${state.filtered.length - state.shown} left)`;
}

const REASONS = {
  checkmated: 'checkmate', resigned: 'resignation', timeout: 'time', abandoned: 'abandonment',
  agree: 'agreement', repetition: 'repetition', stalemate: 'stalemate', insufficient: 'insufficient material',
  '50move': '50-move rule', timevsinsufficient: 'timeout vs insufficient material', '3check': 'three checks',
};

function moveCountOf(pgn) {
  if (!pgn) return 0;
  const movetext = pgn.replace(/\[[^\]]*\]/g, '').replace(/\{[^}]*\}/g, ' ');
  const toks = movetext.split(/\s+/).filter(t => /^[NBRQKOa-h][\w\-=+#]+$/.test(t));
  return toks.length;
}

function renderGameRow(game, idx) {
  const ix = game._ix || {};
  const side = ix.side || userSideOf(game);
  const opp = side === 'w' ? game.black : game.white;
  const oppName = (ix.oppName != null && ix.oppName) ? ix.oppName : ((opp && opp.username) || 'unknown');
  const oppElo = ix.oppRating || (opp && opp.rating);
  const out = outcomeOf(game);
  const openingName = ix.openingName != null ? ix.openingName : (pgnHeaders(game.pgn || '').Opening || '');
  const eco = ix.eco != null ? ix.eco : '';

  const row = el('button', 'game-row ' + out);
  row.setAttribute('role', 'listitem');

  // date
  const dateEl = el('div', 'gr-date');
  dateEl.textContent = fmtDate(game.end_time || 0);
  const timeEl = el('span', 'gr-time');
  timeEl.textContent = game.end_time ? fmtTime(game.end_time) : '';
  dateEl.appendChild(timeEl);
  row.appendChild(dateEl);

  // opponent
  const oppBox = el('div', 'gr-opponent');
  const nameEl = el('div', 'gr-name');
  const dot = el('span', 'color-dot ' + (side === 'w' ? 'w' : 'b'));
  dot.title = 'You played ' + (side === 'w' ? 'White' : 'Black');
  nameEl.appendChild(dot);
  nameEl.append(document.createTextNode(oppName));
  const metaEl = el('div', 'gr-meta');
  const reason = (out !== 'draw' && opp && REASONS[opp.result]) ? ' · ' + REASONS[opp.result] : '';
  const drawReason = out === 'draw' ? ' · ' + (REASONS[game.white.result] || 'draw') : '';
  metaEl.textContent = `${oppElo ? oppElo + ' elo' : ''}${reason}${drawReason}`;
  oppBox.append(nameEl, metaEl);
  row.appendChild(oppBox);

  // result chip
  const chip = el('span', 'result-chip ' + out);
  chip.textContent = out === 'win' ? 'W' : out === 'loss' ? 'L' : 'D';
  chip.title = out === 'win' ? 'You won' : out === 'loss' ? 'You lost' : 'Drawn';
  const chipWrap = el('div');
  chipWrap.appendChild(chip);
  row.appendChild(chipWrap);

  // move count
  const count = el('div', 'gr-count');
  const n = ix.moves != null ? ix.moves : moveCountOf(game.pgn);
  count.innerHTML = `<b>${n}</b> moves`;
  row.appendChild(count);

  // tags
  const tags = el('div', 'gr-tags');
  const tcTag = el('span', 'tag tc');
  tcTag.textContent = game.time_control ? fmtTimeControl(game.time_control) : '';
  if (tcTag.textContent) tags.appendChild(tcTag);
  if (game.rated === false) {
    const ur = el('span', 'tag unrated', 'casual');
    ur.title = 'Unrated game';
    tags.appendChild(ur);
  }
  if (openingName) {
    const o = el('span', 'tag', openingName);
    o.title = openingName + (eco ? ` (${eco})` : '');
    tags.appendChild(o);
  } else if (eco) {
    tags.appendChild(el('span', 'tag', eco));
  }
  row.appendChild(tags);

  // disabled?
  const nMoves = n;
  if (game.rules && game.rules !== 'chess') {
    row.classList.add('disabled');
    row.title = `${game.rules} isn't supported yet, standard chess only.`;
  } else if (!nMoves) {
    row.classList.add('disabled');
    row.title = 'No moves in this game.';
  } else {
    row.addEventListener('click', () => openReview(game, 'games'));
  }
  row.dataset.idx = idx;
  return row;
}

/* ================= new games land by themselves ================= */

/** stable identity for a game — same fingerprint whether it came from the JSON
 *  endpoint (has uuid) or the PGN endpoint (hasn't), so one game can never
 *  appear twice when the two views merge */
function gameKey(g) {
  return (g.end_time || 0) + '|' + ((g.white && g.white.username) || '?') + '/' + ((g.black && g.black.username) || '?');
}

let lastNewGamesCheck = 0;
let checkingNewGames = false;

function showFreshToast(n, canJump) {
  const t = $sel('freshToast');
  if (!t) return;
  t.innerHTML = '';
  t.appendChild(el('span', null, n === 0
    ? 'No new games yet — chess.com takes a few minutes to publish finished ones. Still watching.'
    : n === 1 ? 'A new game just landed' : n + ' new games just landed'));
  if (canJump) {
    const go = el('button', 'toast-go', 'Show me');
    go.addEventListener('click', () => {
      hideFreshToast();
      $sel('monthSelect').value = 'recent';
      switchMonth('recent');
    });
    t.appendChild(go);
  }
  t.classList.add('on');
  clearTimeout(showFreshToast._t);
  showFreshToast._t = setTimeout(hideFreshToast, n ? 6000 : 4500);
}

function hideFreshToast() {
  const t = $sel('freshToast');
  if (t) t.classList.remove('on');
}

/** Pull the newest months live and fold in anything that wasn't there before —
 *  runs on its own every 30 seconds, every time the tab regains focus, and on
 *  the refresh button. A game that just ended shows up without re-searching. */
async function checkForNewGames(manual = false) {
  if (state.screen !== 'games' || !state.profile || document.hidden) return;
  if (!manual && Date.now() - lastNewGamesCheck < 25e3) return;
  if (checkingNewGames) return;
  checkingNewGames = true;
  lastNewGamesCheck = Date.now();
  const btn = $sel('btnRefresh');
  if (btn) btn.classList.add('busy');
  try {
    // month list first — tiny payload, catches a brand-new month too
    let archives = state.archives;
    try {
      const fresh = await fetchArchives(state.profile.username, { fresh: true });
      if (Array.isArray(fresh) && fresh.length !== archives.length) {
        state.archives = fresh;
        renderMonthOptions();
        archives = fresh;
      }
    } catch {}
    if (!archives.length) return;

    // the newest months are where a game minutes ago can be — always live,
    // with both the JSON and the PGN view of the month merged together
    const urls = archives.slice(-2);
    const rs = await Promise.allSettled(urls.map((u) => fetchMonth(u, { fresh: true })));
    const freshGames = [];
    for (const r of rs) if (r.status === 'fulfilled' && Array.isArray(r.value)) freshGames.push(...r.value);
    const have = new Set(state.games.map(gameKey));
    const newOnes = freshGames.filter((g) => !have.has(gameKey(g)));

    if (!newOnes.length) {
      if (manual) showFreshToast(0, false);
      return;
    }

    if (state.mode === 'recent') {
      state.games.push(...newOnes);
      indexGames();
      applyFilters();
      showFreshToast(newOnes.length, false);
    } else if (urls.includes(state.mode)) {
      // viewing one of the months that just changed — swap in the fresh copy
      const k = urls.indexOf(state.mode);
      if (rs[k].status === 'fulfilled') {
        state.games = rs[k].value;
        state.games.sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
        indexGames();
        applyFilters();
      }
      showFreshToast(newOnes.length, false);
    } else {
      // new games, but the list is looking at some other month
      showFreshToast(newOnes.length, true);
    }
  } catch {} finally {
    checkingNewGames = false;
    if (btn) btn.classList.remove('busy');
  }
}

/* ================= review orchestration ================= */

function openReview(game, from) {
  const gameData = parseGame({
    pgn: game.pgn,
    white: game.white,
    black: game.black,
    time_class: game.time_class,
    time_control: game.time_control,
    rated: game.rated,
    rules: game.rules,
    end_time: game.end_time,
    accuracies: game.accuracies,
    source: game.source || 'chess.com',
    userColor: game.userColor !== undefined ? game.userColor : (state.profile ? userSideOf(game) : null),
  });
  if (!gameData) {
    alert("Couldn't read this game's moves (the PGN looks odd).");
    return;
  }
  if (state.review) state.review.destroy();
  state.review = null;
  state.currentReviewGame = gameData;
  state.reviewFrom = from;
  // learn the player's own repertoire from their loaded games — the review
  // leans on it for "your usual move" chips and coach asides
  let style = null;
  try { style = buildStyle(state.games, state.profile ? state.profile.username : null); } catch {}
  // reset controls
  $sel('chkExplore').checked = false;
  $sel('btnAnalyze').textContent = 'Analyze game';
  show('review');
  state.review = new ReviewController(gameData, style);
  state.review.autoStart();
}

function initGamesScreen() {
  $sel('btnChangePlayer').addEventListener('click', () => { renderRecent(); show('landing'); });
  $sel('monthSelect').addEventListener('change', (e) => switchMonth(e.target.value));
  $sel('searchInput').addEventListener('input', debounce(applyFilters, 150));
  $sel('sortSelect').addEventListener('change', (e) => { state.sort = e.target.value; applyFilters(); });
  $sel('resChips').addEventListener('click', (e) => {
    const b = e.target.closest('.fchip');
    if (!b) return;
    state.res = b.dataset.v || 'all';
    applyFilters();
  });
  $sel('tcChips').addEventListener('click', (e) => {
    const b = e.target.closest('.fchip');
    if (!b) return;
    state.tc = b.dataset.v || 'all';
    applyFilters();
  });
  $sel('btnMoreGames').addEventListener('click', renderMoreRows);
  $sel('btnRefresh').addEventListener('click', () => checkForNewGames(true));
  $sel('btnBack').addEventListener('click', () => {
    if (state.review) { state.review.destroy(); state.review = null; }
    show(state.reviewFrom === 'landing' ? 'landing' : 'games');
    if (state.reviewFrom === 'games') switchMonth(state.mode); // refresh state
  });
}

/* ================= demo game — Morphy's Opera Game (1858, public domain) ================= */

const DEMO_GAME = {
  source: 'demo',
  pgn: `[Event "Paris Opera House (demo game)"]
[Site "Paris FRA"]
[Date "1858.11.02"]
[Round "?"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]
[ECO "C41"]
[Opening "Philidor Defense"]
[Termination "Normal"]

1.e4 e5 2.Nf3 d6 3.d4 Bg4 4.dxe5 Bxf3 5.Qxf3 dxe5 6.Bc4 Nf6 7.Qb3 Qe7
8.Nc3 c6 9.Bg5 b5 10.Nxb5 cxb5 11.Bxb5+ Nbd7 12.O-O-O Rd8 13.Rxd7 Rxd7
14.Rd1 Qe6 15.Bxd7+ Nxd7 16.Qb8+ Nxb8 17.Rd8# 1-0`,
  white: { username: 'Paul Morphy', rating: 2630, result: 'win' },
  black: { username: 'Duke Karl / Count Isouard', rating: 2100, result: 'checkmated' },
  time_class: null,
  time_control: null,
  rated: true,
  rules: 'chess',
  end_time: -3502828800, // 1858-11-02
  accuracies: null,
  userColor: 'w',
};

/* ================= landing hero board ================= */

function initHeroBoard() {
  const wrap = document.getElementById('heroBoard');
  if (!wrap) return;
  const c = new Chess();
  try { c.load_pgn(DEMO_GAME.pgn, { sloppy: true }); } catch { return; }
  const board = c.board();
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const sq = document.createElement('div');
      sq.className = 'hsq ' + ((x + y) % 2 === 0 ? 'light' : 'dark');
      const p = board[y][x];
      if (p) {
        const img = document.createElement('img');
        img.src = `pieces/${p.color}${p.type.toUpperCase()}.svg`;
        img.alt = '';
        sq.appendChild(img);
      }
      wrap.appendChild(sq);
    }
  }
}

/* ================= boot ================= */

initLanding();
initGamesScreen();
initHeroBoard();
try { engine.warmup(); } catch {} // start loading the engine immediately
show('landing');

// keep the list honest: new games land on their own while the tab is open
setInterval(() => checkForNewGames(), 30e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForNewGames(); });
