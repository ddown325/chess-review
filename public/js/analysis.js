// analysis.js — game parsing + engine-analysis pipeline + move classification

import { parseFen, winPct, VAL, detectFork, fenTurn } from './util.js';

const ChessC = () => window.Chess;

/** Extract header values from a raw PGN string. */
export function pgnHeaders(pgn) {
  const out = {};
  const re = /\[(\w+)\s+"([^"]*)"\]/g;
  let m;
  while ((m = re.exec(pgn))) out[m[1]] = m[2];
  return out;
}

/** Attach [%clk ...] comments to plies; returns array of seconds|null per ply. */
function extractClocks(pgn, totalPlies) {
  const clocks = new Array(totalPlies).fill(null);
  // strip header lines only (anchored) — comments mid-text contain [ ... ] too
  const movetext = pgn.replace(/^\s*\[[^\]]*\]\s*$/gm, '');
  let ply = 0;
  const tokRe = /\{[^}]*\}|[^\s]+/g;
  let t;
  while ((t = tokRe.exec(movetext))) {
    const tok = t[0];
    if (tok.startsWith('{')) {
      const clk = tok.match(/\[%clk\s+([^\]]+)\]/);
      if (clk && ply > 0 && ply - 1 < totalPlies) {
        clocks[ply - 1] = parseClock(clk[1]);
      }
    } else if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok) || /^(?:\d+\.)+$/.test(tok)) {
      // result or move numbers — no ply
    } else if (/^[NBRQKOa-h][\w\-\+#=!?]*$/.test(tok.replace(/[?!]+$/, ''))) {
      ply++;
    }
  }
  return clocks;
}

function parseClock(s) {
  const m = s.match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
}

/**
 * Build the full game model from a chess.com game JSON (or demo pgn).
 */
export function parseGame({ pgn, white, black, time_class, time_control, rated, rules, end_time, accuracies, source = 'chess.com', userColor = null }) {
  const Chess = ChessC();
  const headers = pgnHeaders(pgn || '');
  const c = new Chess();

  let ok = false;
  try { ok = c.load_pgn(pgn, { sloppy: true }); } catch { ok = false; }
  if (!ok) {
    try { ok = c.load_pgn(pgn); } catch { ok = false; }
  }
  if (!ok) return null;

  const hist = c.history({ verbose: true });
  if (!hist.length) return null;

  // rebuild positions step by step
  const replay = new Chess();
  const positions = [{ fen: replay.fen(), turn: 'w', checkSquare: null, legalCount: replay.moves().length }];
  const moves = [];
  for (const h of hist) {
    positions[positions.length - 1].legalCount = replay.moves().length; // options BEFORE this move
    const mv = replay.move(h.san);
    if (!mv) return null;
    moves.push({
      san: mv.san, from: mv.from, to: mv.to, flags: mv.flags,
      captured: mv.captured || null, promotion: mv.promotion || null,
      color: mv.color, piece: mv.piece, uci: mv.from + mv.to + (mv.promotion || ''),
    });
    let checkSquare = null;
    if (replay.in_check()) {
      const turn = replay.turn();
      const board = replay.board();
      for (let r = 0; r < 8 && !checkSquare; r++)
        for (let f = 0; f < 8; f++)
          if (board[r][f] && board[r][f].type === 'k' && board[r][f].color === turn) {
            checkSquare = 'abcdefgh'[f] + (8 - r); break;
          }
    }
    positions.push({ fen: replay.fen(), turn: replay.turn(), checkSquare, legalCount: null });
  }

  // terminal status of the final position (never engine-analyzed)
  if (positions.length && replay.game_over()) {
    const last = positions[positions.length - 1];
    last.over = replay.in_checkmate() ? 'mate' : 'drawn';
    last.legalCount = 0;
  }

  const clocks = extractClocks(pgn, moves.length);

  const result = headers.Result || '*';
  const nameOf = (side) => (side && side.username) || headers[side === white ? 'White' : 'Black'] || side || '?';

  return {
    source,
    userColor,
    pgn,
    headers,
    white: { name: headers.White || nameOf(white), elo: headers.WhiteElo || (white && white.rating) || null, avatar: (white && white.avatar) || null, result: white && white.result },
    black: { name: headers.Black || nameOf(black), elo: headers.BlackElo || (black && black.rating) || null, avatar: (black && black.avatar) || null, result: black && black.result },
    timeClass: time_class || null,
    timeControl: time_control || headers.TimeControl || null,
    rated: rated !== false,
    rules: rules || 'chess',
    endTime: end_time || null,
    ccAcc: accuracies || null,           // chess.com's own accuracy, when present
    termination: headers.Termination || '',
    result,
    positions,
    moves,
    clocks,
    evals: new Array(positions.length).fill(null),
  };
}

/** Parse a UCI move string into {from, to, promo}. */
export function uciToMove(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promo: uci[4] || null };
}

/** wh% from an eval record (white POV). */
export function evalWh(ev) {
  if (!ev || ev.cpWhite === null || ev.cpWhite === undefined) return null;
  return winPct(ev.cpWhite);
}

/** Is the first pv move a capture or a check? (missed-tactic detector) */
export function pvIsSharp(fen, pv) {
  if (!pv || !pv.length) return false;
  try {
    const c = new (ChessC())();
    c.load(fen);
    const { from, to, promo } = uciToMove(pv[0]);
    const boardMap = parseFen(fen);
    const captures = !!boardMap[to];
    const mv = c.move({ from, to, promotion: promo || 'q' });
    const check = mv && (c.in_check() || c.in_checkmate());
    return captures || check;
  } catch { return false; }
}

/** Was the played move a real sacrifice (opponent's best reply wins material)? */
export function isSacrifice(fenAfter, playedMove, oppBestPv) {
  try {
    if (!oppBestPv || !oppBestPv.length) return false;
    const board = parseFen(fenAfter);
    const { to } = uciToMove(oppBestPv[0]);
    const target = board[to];
    const movedPieceVal = VAL[playedMove.piece];
    const capturedVal = playedMove.captured ? VAL[playedMove.captured] : 0;
    // the opponent's best reply lands on one of OUR pieces — that's the give-away
    if (!target || target.color !== playedMove.color) return false;
    const lost = VAL[target.type] - capturedVal;
    return lost >= 2 && movedPieceVal >= 3;
  } catch { return false; }
}

/* ---------------- classification ---------------- */

const DROP = {
  excellent: 0.5,
  good: 2,
  inaccuracy: 5,
  mistake: 10,
};

/** "Great find": the played move is the engine's top choice AND the second-best
 *  line is clearly worse — i.e. it was the only move that kept the position. */
function isGreatFind(evBefore, mv, sign) {
  if (!evBefore || !Array.isArray(evBefore.lines) || evBefore.lines.length < 2) return false;
  const l0 = evBefore.lines[0];
  const l1 = evBefore.lines[1];
  if (!l0 || !l1 || !l0.uci || l0.uci !== mv.uci) return false;
  if (l0.cpWhite === null || l0.cpWhite === undefined || l1.cpWhite === null || l1.cpWhite === undefined) return false;
  return (sign * l0.cpWhite) - (sign * l1.cpWhite) >= 80;
}

/**
 * Classify a single ply given the eval of the position before (evBefore)
 * and after (evAfter) it. Pure function — used for incremental updates too.
 *
 * Classes (chess.com-style): brilliant / great / best / tricky (post-pass) /
 * excellent / good / forced / inaccuracy / mistake / miss / blunder / mate.
 */
export function classifyPly(game, plyIdx, evBefore, evAfter) {
  const mv = game.moves[plyIdx];
  const mover = mv.color;
  const sign = mover === 'w' ? 1 : -1;
  const before = evalWh(evBefore);
  const after = evalWh(evAfter);
  if (before === null || after === null) return null;

  const moverWhBefore = mover === 'w' ? before : 100 - before;
  const moverWhAfter = mover === 'w' ? after : 100 - after;
  const drop = Math.max(0, moverWhBefore - moverWhAfter);

  const isBest = evBefore && evBefore.best === mv.uci;
  const isMate = mv.san.endsWith('#');
  const legalCount = (game.positions[plyIdx] && game.positions[plyIdx].legalCount) ?? 20;

  let cls = 'none';
  let missKind = null;

  if (isMate) {
    cls = 'mate';
  } else if (legalCount === 1) {
    cls = 'forced';                       // only legal move — nothing to judge
  } else if (isBest) {
    const fenAfter = game.positions[plyIdx + 1].fen;
    if (isSacrifice(fenAfter, mv, evAfter && evAfter.pv) && moverWhAfter >= 45) cls = 'brilliant';
    else if (isGreatFind(evBefore, mv, sign)) cls = 'great';
    else cls = 'best';
  } else {
    // missed mate / missed win first (chess.com-style "Miss")
    const hadMate = evBefore && evBefore.mateWhite != null && sign * evBefore.mateWhite > 0;
    const hasMate = evAfter && evAfter.mateWhite != null && sign * evAfter.mateWhite > 0;
    const bestMover = evBefore && evBefore.cpWhite != null ? sign * evBefore.cpWhite : null;
    const afterMover = evAfter && evAfter.cpWhite != null ? sign * evAfter.cpWhite : null;
    if (hadMate && !hasMate) {
      cls = 'miss'; missKind = 'missed mate';
    } else if (bestMover !== null && afterMover !== null && bestMover >= 250 && afterMover <= 100 && drop >= 5) {
      cls = 'miss'; missKind = 'missed win';
    } else if (drop < DROP.excellent) cls = 'excellent';
    else if (drop < DROP.good) cls = 'good';
    else if (drop < DROP.inaccuracy) cls = 'inaccuracy';
    else if (drop < DROP.mistake) cls = 'mistake';
    else cls = 'blunder';
  }

  // tactic tags
  const tags = [];
  try {
    const boardAfter = parseFen(game.positions[plyIdx + 1].fen);
    if ((cls === 'best' || cls === 'brilliant' || cls === 'great' || cls === 'excellent') && detectFork(boardAfter, mv.to)) tags.push('Fork');
  } catch {}
  if (missKind) tags.push(missKind);
  if (cls === 'blunder' || cls === 'mistake') {
    if (pvIsSharp(game.positions[plyIdx].fen, evBefore && evBefore.pv)) tags.push('missed tactic');
  }

  const cplMover = (cls === 'forced' || cls === 'mate')
    ? 0
    : Math.max(0, (mover === 'w' ? 1 : -1) * (evBefore.cpWhite - evAfter.cpWhite));
  const bestUci = evBefore ? evBefore.best : null;
  let bestSan = null;
  try {
    if (bestUci && bestUci !== mv.uci) {
      const c = new (ChessC())();
      c.load(game.positions[plyIdx].fen);
      const { from, to, promo } = uciToMove(bestUci);
      const r = c.move({ from, to, promotion: promo || 'q' });
      if (r) bestSan = r.san;
    }
  } catch {}

  return { cls, missKind, drop, tags, cplMover, bestUci, bestSan, bestPv: evBefore ? evBefore.pv : null };
}

/* ---------------- tricky-move detection ---------------- */

const TRICKY = {
  SOUND_CP: 60,    // the move itself must not lose more than this vs the position before
  CAP: 120,        // mover must not already be winning by more than this (else it's just conversion)
  FLOOR: -100,     // ...nor hopelessly lost
  TRAP_CP: 120,    // a plausible reply must lose at least this much vs the best defence
};

/**
 * Post-pass: mark "tricky" moves — moves that keep the position sound while
 * creating a trap: among the opponent's plausible (engine-ranked) replies, at
 * least one loses significant material against the only good defence.
 * Also flags "trap sprung" when the opponent's actual reply walked into it.
 * Pure function over the MultiPV lines gathered during analysis.
 */
export function detectTricky(game, classifications) {
  const evalMover = (l, sign) => {
    if (!l) return null;
    if (l.cpWhite !== null && l.cpWhite !== undefined) return sign * l.cpWhite;
    return null;
  };

  for (let j = 0; j < game.moves.length; j++) {
    const c = classifications[j];
    if (!c) continue;
    if (!['best', 'great', 'excellent', 'good'].includes(c.cls)) continue;
    const evAfter = game.evals[j + 1];
    if (!evAfter || !Array.isArray(evAfter.lines) || evAfter.lines.length < 2) continue;

    const mover = game.moves[j].color;
    const sign = mover === 'w' ? 1 : -1;
    const bestAfter = evalMover(evAfter.lines[0], sign);
    if (bestAfter === null) continue;
    if (bestAfter > TRICKY.CAP || bestAfter < TRICKY.FLOOR) continue;   // trivially won / hopeless

    // move soundness vs the position before
    const evBefore = game.evals[j];
    if (evBefore && evBefore.cpWhite != null) {
      const beforeMover = sign * evBefore.cpWhite;
      if (bestAfter < beforeMover - TRICKY.SOUND_CP) continue;
    }

    const traps = [];
    for (let k = 1; k < evAfter.lines.length; k++) {
      const lk = evalMover(evAfter.lines[k], sign);
      if (lk !== null && bestAfter - lk >= TRICKY.TRAP_CP) {
        traps.push({ uci: evAfter.lines[k].uci || null, cp: lk });
      }
    }
    if (!traps.length || !traps.every(t => t.uci)) continue;

    // SAN for each trap reply (for display)
    try {
      const c2 = new (ChessC())();
      c2.load(game.positions[j + 1].fen);
      for (const t of traps) {
        const { from, to, promo } = uciToMove(t.uci);
        const r = c2.move({ from, to, promotion: promo || 'q' });
        t.san = r ? r.san : t.uci;
      }
    } catch {}

    c.cls = 'tricky';
    c.trapLines = traps;
    c.trapGap = Math.max(...traps.map(t => bestAfter - t.cp));
  }

  // cross-reference: did the opponent actually fall into the trap?
  for (let j = 0; j < game.moves.length; j++) {
    const c = classifications[j];
    if (!c || c.cls !== 'tricky' || !c.trapLines) continue;
    const next = classifications[j + 1];
    if (next && ['blunder', 'mistake', 'miss'].includes(next.cls)) {
      const playedUci = game.moves[j + 1].uci;
      if (c.trapLines.some(t => t.uci === playedUci)) {
        c.spring = true;
        if (!next.tags.includes('Fell into trap')) next.tags.push('Fell into trap');
      }
    }
  }
  return classifications;
}

/** Recompute everything (after deepening). */
export function classifyAll(game) {
  const N = game.moves.length;
  const cls = new Array(N).fill(null);
  for (let p = 1; p <= N; p++) {
    const evBefore = game.evals[p - 1];
    const evAfter = game.evals[p];
    if (!evBefore || !evAfter) continue;
    cls[p - 1] = classifyPly(game, p - 1, evBefore, evAfter);
  }
  return cls;
}

export function summarize(game, classifications) {
  const acc = { w: [], b: [] };
  const counts = { w: {}, b: {} };
  const CPL = { w: [], b: [] };
  let biggestSwing = null;
  let sprung = 0;
  for (let i = 0; i < classifications.length; i++) {
    const c = classifications[i];
    if (!c) continue;
    const color = game.moves[i].color;
    counts[color][c.cls] = (counts[color][c.cls] || 0) + 1;
    if (c.cls === 'forced' || c.cls === 'mate') continue; // not judged moves
    acc[color].push(Math.max(0, 100 - c.drop));
    CPL[color].push(c.cplMover);
    if (c.cls === 'blunder' && (!biggestSwing || c.drop > biggestSwing.drop)) {
      biggestSwing = { ply: i, drop: c.drop };
    }
    if (c.spring) sprung++;
  }
  const mean = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  return {
    accuracy: {
      w: mean(acc.w), b: mean(acc.b),
    },
    avgCPL: { w: mean(CPL.w), b: mean(CPL.b) },
    counts,
    biggestSwing,
    sprung,
  };
}
