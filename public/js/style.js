// style.js — the player's own style, learned from their game history.
//
// Two things come out of here:
//   book    — after this exact move sequence, which moves did the player
//             actually pick, and how often (opening + early middlegame)
//   profile — favourite openings, castling habit, first-move habit, results
//
// The idea: during a review the engine says what's BEST, this says what's
// THEIRS. When the two agree you get "that's so you", when they differ the
// coach can point out the detour.

const CACHE = new Map(); // key -> style object

const seqKey = (arr) => arr.join(' ');

export function buildStyle(games, username) {
  if (!username) return null;
  const me = String(username).toLowerCase();
  const usable = (games || []).filter((g) => g && g.pgn && g.pgn.includes('[White'));
  if (!usable.length) return null;
  const key = me + '|' + usable.length + '|' + (usable[0].end_time || 0);
  if (CACHE.has(key)) return CACHE.get(key);

  const book = new Map(); // key -> Map(san -> count)
  const profile = {
    games: 0, wins: 0, draws: 0, losses: 0,
    openings: new Map(), // "Sicilian Defense" -> {n, w}
    castle: { k: 0, q: 0, none: 0 },
    firstMoves: new Map(),
    totalPlies: 0,
  };

  const ChessC = (typeof window !== 'undefined' && window.Chess) ? window.Chess : null;
  if (!ChessC) return null;

  const limit = Math.min(usable.length, 140);
  for (let i = 0; i < limit; i++) {
    const g = usable[i];
    const w = String((g.white && g.white.username) || '').toLowerCase();
    const b = String((g.black && g.black.username) || '').toLowerCase();
    if (w !== me && b !== me) continue;
    const myColor = w === me ? 'w' : 'b';
    const res = g.white && g.white.result;
    profile.games++;

    const head = {};
    const re = /\[(\w+)\s+"([^"]*)"\]/g;
    let m;
    while ((m = re.exec(g.pgn))) head[m[1]] = m[2];
    const opening = head.Opening || head.ECO || '';
    if (opening && opening !== '?') {
      const o = profile.openings.get(opening) || { n: 0, w: 0 };
      o.n++;
      if ((myColor === 'w' && res === 'win') || (myColor === 'b' && g.black && g.black.result === 'win')) o.w++;
      profile.openings.set(opening, o);
    }

    const c = new ChessC();
    try { c.load_pgn(g.pgn, { sloppy: true }); } catch { continue; }
    const hist = c.history({ verbose: true }) || [];

    const myResult = myColor === 'w' ? res : (g.black && g.black.result);
    if (myResult === 'win') profile.wins++;
    else if (myResult === 'draw' || myResult === 'agreed' || myResult === 'repetition' || myResult === 'stalemate' || myResult === 'timeoutvsinsufficient') profile.draws++;
    else profile.losses++;

    let castle = 'none';
    const seq = [];
    const maxPly = 24;
    for (let p = 0; p < hist.length && p < maxPly; p++) {
      const mv = hist[p];
      const san = mv.san || '';
      if (mv.color === myColor) {
        // record what the player chose at this exact position
        const k = seqKey(seq);
        let bySan = book.get(k);
        if (!bySan) { bySan = new Map(); book.set(k, bySan); }
        bySan.set(san, (bySan.get(san) || 0) + 1);
        if (p === 0) profile.firstMoves.set(san, (profile.firstMoves.get(san) || 0) + 1);
      }
      seq.push(san);
      if (san.startsWith('O-O') && mv.color === myColor) {
        castle = san === 'O-O' ? 'k' : 'q';
      }
    }
    profile.castle[castle]++;
    profile.totalPlies += hist.length;
  }

  if (profile.games < 2) { CACHE.set(key, null); return null; }

  const style = {
    username,
    book,
    profile,
    /** most-played own move after this exact sequence */
    lookup(seqArr) {
      const bySan = book.get(seqKey(seqArr || []));
      if (!bySan) return null;
      let best = null;
      for (const [san, count] of bySan) {
        if (!best || count > best.count) best = { san, count };
      }
      if (!best || best.count < 2) return null;
      return { ...best, total: profile.games };
    },
    topOpenings(n = 3) {
      return [...profile.openings.entries()]
        .sort((a, b) => b[1].n - a[1].n)
        .slice(0, n)
        .map(([name, o]) => ({ name, n: o.n, winRate: Math.round(100 * o.w / o.n) }));
    },
  };
  CACHE.set(key, style);
  return style;
}
