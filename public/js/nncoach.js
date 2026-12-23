// nncoach.js — the reasoning layer behind the coach voice.
//
// A small neural net, built and trained from scratch in the browser (no
// server, no API, no downloads). It learns from THIS game's engine data:
// each analyzed move becomes one training row. Feed it a position's raw
// facts and it scores, in plain terms, what the coach should actually
// care about right now:
//
//   excitement  — how hype-worthy this moment is (0..1)
//   severity    — how bad the mistake was (0..1)
//   blame       — you vs the opponent (0 = all them, 1 = all you)
//   teach       — how much of a teaching moment this is (0..1)
//
// The net is deliberately tiny (768 -> 24 -> 24 -> 4, tanh) so a full
// game review trains it in well under a second, and it keeps learning
// while you step through the moves you care about.

/* ------------------------------------------------------------------ *
 * tiny MLP — forward, backward, all plain JS arrays
 * ------------------------------------------------------------------ */

const TAU = 0.05;          // learning rate
const MOMENTUM = 0.9;
const EPOCHS = 60;

function tanh(x) { return Math.tanh(x); }
function dtanh(y) { return 1 - y * y; }

class Net {
  constructor(sizes) {
    this.sizes = sizes;
    this.w = [];   // w[l][j][i] — weights into layer l+1 unit j from layer l unit i
    this.b = [];
    this.vw = [];  // momentum slots
    this.vb = [];
    for (let l = 0; l < sizes.length - 1; l++) {
      const nIn = sizes[l], nOut = sizes[l + 1];
      const W = [];
      for (let j = 0; j < nOut; j++) {
        const row = new Float32Array(nIn);
        const s = Math.sqrt(2 / nIn);
        for (let i = 0; i < nIn; i++) row[i] = (Math.random() * 2 - 1) * s;
        W.push(row);
      }
      this.w.push(W);
      this.b.push(new Float32Array(nOut));
      this.vw.push(W.map((r) => new Float32Array(r.length)));
      this.vb.push(new Float32Array(nOut));
    }
  }

  forward(x) {
    const acts = [x];
    let cur = x;
    for (let l = 0; l < this.w.length; l++) {
      const out = new Float32Array(this.sizes[l + 1]);
      const W = this.w[l], B = this.b[l];
      for (let j = 0; j < out.length; j++) {
        let s = B[j];
        const row = W[j];
        for (let i = 0; i < row.length; i++) s += row[i] * cur[i];
        out[j] = tanh(s);
      }
      acts.push(out);
      cur = out;
    }
    return acts;
  }

  /** acts: activations from forward(); target: same shape as output */
  backward(acts, target) {
    const L = this.w.length;
    const out = acts[L];
    const delta = new Float32Array(out.length);
    for (let j = 0; j < out.length; j++) {
      // tanh output, plain L2 — stable for this size
      delta[j] = dtanh(out[j]) * (out[j] - target[j]);
    }
    const deltas = new Array(L + 1);
    deltas[L] = delta;
    for (let l = L - 1; l >= 1; l--) {
      const d = new Float32Array(this.sizes[l]);
      const W = this.w[l], dNext = deltas[l + 1];
      for (let i = 0; i < d.length; i++) {
        let s = 0;
        for (let j = 0; j < dNext.length; j++) s += W[j][i] * dNext[j];
        d[i] = dtanh(acts[l][i]) * s;
      }
      deltas[l] = d;
    }
    // momentum SGD
    for (let l = 0; l < L; l++) {
      const W = this.w[l], B = this.b[l];
      const VW = this.vw[l], VB = this.vb[l];
      const dNext = deltas[l + 1];
      const aPrev = acts[l];
      for (let j = 0; j < W.length; j++) {
        const row = W[j], vrow = VW[j];
        const dj = dNext[j];
        for (let i = 0; i < row.length; i++) {
          const g = dj * aPrev[i];
          vrow[i] = MOMENTUM * vrow[i] - TAU * g;
          row[i] += vrow[i];
        }
        VB[j] = MOMENTUM * VB[j] - TAU * dj;
        B[j] += VB[j];
      }
    }
  }

  /** train in place; rows: {x: Float32Array, y: Float32Array} */
  fit(rows, epochs = EPOCHS) {
    if (!rows.length) return;
    for (let e = 0; e < epochs; e++) {
      for (const r of rows) {
        const acts = this.forward(r.x);
        this.backward(acts, r.y);
      }
    }
  }
}

/* ------------------------------------------------------------------ *
 * feature extraction — raw board facts -> input vector
 * ------------------------------------------------------------------ */

// 24 facts the net reads. All normalized to roughly [-1, 1].
const FEATURES = [
  'drop',          //  0 centipawn loss on this move (0..1 scaled)
  'swing',         //  1 |eval swing| as a fraction
  'mateAvail',     //  2 was a forced mate on the board for the mover
  'mateLost',      //  3 a forced mate existed and is now gone
  'materialGiven', //  4 material the mover just gave up (sac)
  'bigPieceAtRisk',//  5 opponent's best reply hits a >=3 piece
  'hanging',       //  6 mover has a hanging >=3 piece after the move
  'fork',          //  7 the move creates a fork
  'check',         //  8 move gives check
  'mateDelivered', //  9 move is mate
  'phase',         // 10 opening .. endgame (-1..1)
  'isUser',        // 11 the reviewed player made this move
  'oppBlundered',  // 12 the OPPONENT's move just before was a mistake
  'oppRating',     // 13 opponent's rating, scaled
  'clockSpent',    // 14 time spent on the move (scaled)
  'timeTrouble',   // 15 mover under 20s after the move
  'blunderStreak', // 16 consecutive bad moves by the mover before this one
  'eval',          // 17 who's winning (-1 opp .. +1 you), mover POV
  'captureValue',  // 18 value captured by this move
  'brilliantZone', // 19 move is the engine's best AND a sac
  'yourBishopPair',// 20 you hold the bishop pair
  'theirThreat',   // 21 engine sees the opponent threatening a big gain next move
  'yourStreak',    // 22 your good-move streak
  'firstBlunder',  // 23 this is the first real mistake of the game
];

const IN = FEATURES.length;
const HID = 24;
const OUT = 4; // excitement severity blame teach

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const n01 = (x) => clamp(x, 0, 1);

function rowFromFacts(f) {
  const x = new Float32Array(IN);
  x[0] = n01(f.drop / 10);
  x[1] = n01(f.swing / 10);
  x[2] = f.mateAvail ? 1 : 0;
  x[3] = f.mateLost ? 1 : 0;
  x[4] = n01(f.materialGiven / 6);
  x[5] = f.bigPieceAtRisk ? 1 : 0;
  x[6] = f.hanging ? 1 : 0;
  x[7] = f.fork ? 1 : 0;
  x[8] = f.check ? 1 : 0;
  x[9] = f.mateDelivered ? 1 : 0;
  x[10] = f.phase || 0;
  x[11] = f.isUser ? 1 : 0;
  x[12] = f.oppBlundered ? 1 : 0;
  x[13] = clamp(((f.oppRating || 1200) - 1200) / 1200, -1, 1);
  x[14] = n01((f.clockSpent || 0) / 60);
  x[15] = f.timeTrouble ? 1 : 0;
  x[16] = n01(f.blunderStreak / 3);
  x[17] = clamp((f.eval || 0) / 800, -1, 1);
  x[18] = n01(f.captureValue / 9);
  x[19] = f.brilliantZone ? 1 : 0;
  x[20] = f.yourBishopPair ? 1 : 0;
  x[21] = f.theirThreat ? 1 : 0;
  x[22] = n01(f.yourStreak / 6);
  x[23] = f.firstBlunder ? 1 : 0;
  return x;
}

/**
 * Hand rules that score each output head — this is the teacher.
 * Chess knowledge lives here; the net learns to reproduce it smoothly
 * and to generalize the in-between moments the rules don't cover.
 */
function teacher(f, hypeCap = 1) {
  const drop = f.drop || 0;
  const severity = clamp((drop - 1) / 9, 0, 1)
    * (f.mateLost ? 1.25 : 1)
    * (f.hanging || f.bigPieceAtRisk ? 1.1 : 1);

  let excitement = 0;
  if (f.mateDelivered) excitement = 1;
  else if (f.brilliantZone) excitement = clamp(0.75 + f.materialGiven / 12, 0, 1);
  else if (f.fork && f.isUser) excitement = 0.55 + 0.1 * n01(drop / 5);
  else if (f.check && f.isUser && (f.eval || 0) > 0) excitement = 0.35;
  else if (f.oppBlundered && f.isUser) excitement = 0.5;
  if (!f.isUser) excitement *= 0.45; // their moments don't get our hype
  excitement = clamp(excitement, 0, hypeCap);

  // blame: 1 = the reviewed player's fault, 0 = the opponent's doing
  let blame = 0.5;
  if (drop > 0 || f.mateLost) blame = f.isUser ? 1 : 0;
  else if (f.brilliantZone && f.isUser) blame = 0;   // your brilliance
  else if (f.oppBlundered) blame = 0;
  if (f.isUser && (f.hanging || f.bigPieceAtRisk)) blame = 1;

  // teach: mistakes and missed chances carry the lesson
  let teach = 0;
  if (f.isUser) {
    teach = clamp(0.3 + severity * 0.5 + (f.mateLost ? 0.25 : 0), 0, 1);
    if (f.firstBlunder) teach = clamp(teach + 0.2, 0, 1);
    if (f.timeTrouble) teach = clamp(teach + 0.1, 0, 1);
    if (drop < 0.5 && !f.mateLost) teach *= 0.35;
    if (f.brilliantZone) teach = 0.5; // brilliants get shown off, not lectured
  }
  return { excitement, severity: clamp(severity, 0, 1), blame, teach };
}

/* ------------------------------------------------------------------ *
 * the public object
 * ------------------------------------------------------------------ */

export class NNCoach {
  constructor(game) {
    this.game = game;
    this.net = new Net([IN, HID, HID, OUT]);
    this.trainedRows = 0;
    this.facts = [];      // raw facts per ply (kept for re-training)
    this.preds = [];      // net outputs per ply
    this.hypeCap = 1;
  }

  /* ---- facts gathering, mostly from already-computed analysis ---- */

  _facts(j) {
    const g = this.game;
    const mv = g.moves[j];
    const c = g.cls ? g.cls[j] : null;
    const evBefore = g.evals[j];
    const evAfter = g.evals[j + 1];
    if (!mv || !evBefore || !evAfter) return null;

    const mover = mv.color;
    const sign = mover === 'w' ? 1 : -1;
    const toCp = (ev) => ev && ev.cpWhite != null ? sign * ev.cpWhite : null;

    const dropCp = Math.max(0, toCp(evBefore) - toCp(evAfter));
    const swingCp = Math.abs(toCp(evBefore) - toCp(evAfter));

    // was a forced mate on the board for the mover?
    const mateAvail = !!(evBefore.mateWhite != null && sign * evBefore.mateWhite > 0);
    const mateStill = !!(evAfter.mateWhite != null && sign * evAfter.mateWhite > 0);
    const mateLost = mateAvail && !mateStill && c && (c.cls === 'miss');

    // sacrifice: the move gave material away on purpose
    const boardAfter = g.positions[j + 1] ? parseFenLite(g.positions[j + 1].fen) : null;
    let materialGiven = 0;
    let bigPieceAtRisk = false;
    if (boardAfter) {
      const oppBest = (evAfter.pv || [])[0];
      if (oppBest) {
        const to = oppBest.slice(2, 4);
        const target = boardAfter[to];
        if (target && target.color === mover) {
          const gainedBack = target.v - (mv.captured ? VALP[mv.captured] : 0);
          if (gainedBack >= 2) {
            materialGiven = gainedBack;
            if (target.v >= 3) bigPieceAtRisk = true;
          }
        }
      }
    }

    // hanging piece of the mover after the move (>=3)
    let hanging = false;
    if (boardAfter) {
      for (const [sq, p] of Object.entries(boardAfter)) {
        if (p.color !== mover || p.v < 3) continue;
        if (isAttacked(boardAfter, sq, opposite(mover)) && !isAttacked(boardAfter, sq, mover)) { hanging = true; break; }
      }
    }

    const fork = !!(c && c.tags && c.tags.includes('Fork'));
    const check = /[+#]/.test(mv.san);
    const mateDelivered = mv.san.endsWith('#');

    const phase = phaseOf(g, j);
    const isUser = mover === g.userColor;

    // the opponent's previous move quality
    const oppPrev = j >= 1 ? (g.cls ? g.cls[j - 1] : null) : null;
    const oppBlundered = !!(oppPrev && ['blunder', 'mistake'].includes(oppPrev.cls));

    const oppRating = (mover === 'w' ? g.black : g.white).elo || 0;

    let clockSpent = 0;
    let timeTrouble = false;
    if (g.clocks && g.clocks[j] != null) {
      const prev = j >= 2 ? g.clocks[j - 2] : (g.timeControl && /^\d+(\+\d+)?$/.test(g.timeControl) ? +g.timeControl.split('+')[0] : null);
      if (prev != null) clockSpent = Math.max(0, prev - g.clocks[j]);
      timeTrouble = g.clocks[j] <= 20;
    }

    let blunderStreak = 0;
    for (let i = j - 2; i >= 0; i -= 2) {
      const cc = g.cls ? g.cls[i] : null;
      if (!cc) break;
      if (['blunder', 'mistake', 'miss'].includes(cc.cls)) blunderStreak++;
      else break;
    }
    let yourStreak = 0;
    for (let i = j - 2; i >= 0; i -= 2) {
      const cc = g.cls ? g.cls[i] : null;
      if (!cc) break;
      if (['best', 'excellent', 'great', 'brilliant', 'tricky'].includes(cc.cls)) yourStreak++;
      else break;
    }

    const evalMover = (toCp(evAfter) || 0);
    const captureValue = mv.captured ? VALP[mv.captured] : 0;

    const brilliantZone = !!(c && (c.cls === 'brilliant' || (c.cls === 'best' && materialGiven >= 2)));

    let yourBishopPair = false;
    if (boardAfter) {
      let b = 0;
      for (const sq of Object.keys(boardAfter)) {
        const p = boardAfter[sq];
        if (p.color === g.userColor && p.t === 'b') b++;
      }
      yourBishopPair = b >= 2;
    }

    // opponent threatening a big gain on their next move: it's their turn in
    // the position after this move — if their best line starts by capturing
    // one of the mover's >=3 pieces, that piece is on the menu
    let theirThreat = false;
    if (boardAfter && evAfter && evAfter.pv && evAfter.pv.length) {
      const turnAfter = g.positions[j + 1] ? g.positions[j + 1].turn : opposite(mover);
      if (turnAfter !== mover) {
        const theirBest = evAfter.pv[0];
        const to = theirBest.slice(2, 4);
        const tgt = boardAfter[to];
        if (tgt && tgt.color === mover && tgt.v >= 3) theirThreat = true;
      }
    }

    let firstBlunder = false;
    if (c && ['blunder', 'mistake', 'miss'].includes(c.cls)) {
      firstBlunder = true;
      for (let i = 0; i < j; i++) {
        const cc = g.cls ? g.cls[i] : null;
        if (cc && ['blunder', 'mistake', 'miss'].includes(cc.cls)) { firstBlunder = false; break; }
      }
    }

    return {
      j, drop: dropCp / 100, swing: swingCp / 100, mateAvail, mateLost,
      materialGiven, bigPieceAtRisk, hanging, fork, check, mateDelivered,
      phase, isUser, oppBlundered, oppRating, clockSpent, timeTrouble,
      blunderStreak, eval: evalMover, captureValue, brilliantZone,
      yourBishopPair, theirThreat, yourStreak, firstBlunder,
      // pass-through for the phrase layer
      cls: c ? c.cls : null,
      san: mv.san,
      color: mover,
    };
  }

  /** collect facts for every move once classifications exist */
  gatherFacts() {
    this.facts = [];
    for (let j = 0; j < this.game.moves.length; j++) {
      const f = this._facts(j);
      this.facts.push(f); // may be null
    }
    return this.facts;
  }

  /** train the net on the teacher's scores */
  train() {
    if (!this.facts.length) this.gatherFacts();
    const rows = [];
    for (const f of this.facts) {
      if (!f) continue;
      const y = teacher(f, this.hypeCap);
      // tanh output lives in [-1,1]; teacher scores are [0,1] — map across
      rows.push({ x: rowFromFacts(f), y: new Float32Array([y.excitement * 2 - 1, y.severity * 2 - 1, y.blame * 2 - 1, y.teach * 2 - 1]) });
    }
    if (!rows.length) return false;
    this.net.fit(rows);
    this.trainedRows = rows.length;
    // predictions per ply
    this.preds = this.facts.map((f) => (f ? this.predict(f) : null));
    return true;
  }

  predict(f) {
    const x = rowFromFacts(f);
    const acts = this.net.forward(x);
    const out = acts[acts.length - 1];
    return { excitement: (out[0] + 1) / 2, severity: (out[1] + 1) / 2, blame: (out[2] + 1) / 2, teach: (out[3] + 1) / 2 };
  }

  /** net's read for ply j (0-based) */
  at(j) {
    if (!this.preds.length) this.train();
    return this.preds[j] || null;
  }

  /** retrain from scratch when classifications change (deepening pass etc.) */
  invalidate() {
    this.preds = [];
  }
}

/* ------------------------------------------------------------------ *
 * shared tiny helpers (FEN board, attacks, values)
 * ------------------------------------------------------------------ */

export const VALP = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 40 };
const opposite = (c) => (c === 'w' ? 'b' : 'w');

function phaseOf(g, j) {
  const N = g.moves.length;
  if (j <= 12) return -1;
  if (j >= Math.max(16, N * 0.75)) return 1;
  return 0;
}

/** minimal board map: square -> { color, t, v } */
function parseFenLite(fen) {
  const out = {};
  const rows = fen.split(' ')[0].split('/');
  for (let i = 0; i < 8; i++) {
    let file = 0;
    for (const ch of rows[7 - i]) {
      if (/\d/.test(ch)) { file += +ch; continue; }
      const t = ch.toLowerCase();
      const sq = 'abcdefgh'[file] + (i + 1);
      out[sq] = { color: ch === ch.toUpperCase() ? 'w' : 'b', t, v: VALP[t] };
      file++;
    }
  }
  return out;
}

function isAttacked(board, square, byColor) {
  // pawns
  const f = 'abcdefgh'.indexOf(square[0]);
  const r = +square[1];
  const dir = byColor === 'w' ? 1 : -1; // a white pawn on r-1 attacks r
  for (const df of [-1, 1]) {
    const pf = f + df, pr = r - dir;
    if (pf >= 0 && pf <= 7 && pr >= 1 && pr <= 8) {
      const p = board['abcdefgh'[pf] + pr];
      if (p && p.color === byColor && p.t === 'p') return true;
    }
  }
  // knights
  for (const [dx, dy] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) {
    const p = board['abcdefgh'[f + dx] + (r + dy)];
    if (p && p.color === byColor && p.t === 'n') return true;
  }
  // king
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    if (!dx && !dy) continue;
    const nf = f + dx, nr = r + dy;
    if (nf < 0 || nf > 7 || nr < 1 || nr > 8) continue;
    const p = board['abcdefgh'[nf] + nr];
    if (p && p.color === byColor && p.t === 'k') return true;
  }
  // sliders
  const rays = {
    r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
    b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  };
  for (const [t, dirs] of Object.entries(rays)) {
    for (const [dx, dy] of dirs) {
      let nf = f + dx, nr = r + dy;
      while (nf >= 0 && nf <= 7 && nr >= 1 && nr <= 8) {
        const p = board['abcdefgh'[nf] + nr];
        if (p) {
          if (p.color === byColor && (p.t === t || p.t === 'q')) return true;
          break;
        }
        nf += dx; nr += dy;
      }
    }
  }
  return false;
}
