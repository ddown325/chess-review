// coachbrain.js — the coach's mind. There are no recorded lines in here.
// Every time the coach speaks, this module reads the position's real
// analysis — Stockfish's eval before and after the move, the engine's best
// move and line, material still on the board, hanging pieces, forks, the
// clock, the player's own habits from old games — AND the two extra
// layers:
//
//   nn      — the local net's read of the moment: excitement / severity /
//              blame / teach (nncoach.js, trained in your browser on this
//              game's own engine data)
//   opp     — the opponent model (opponent.js): who's across the board,
//              how they play, what they're about to do
//
// The single most important rule in this file: THE COACH IS ON YOUR SIDE.
//   - your moves get praised / scolded from YOUR corner
//   - the opponent's moves get analyzed like a rival scout watching the
//     enemy team: their good moves are acknowledged coldly, their errors
//     are gifts we pounce on, their captures of YOUR pieces hurt.
// The coach never cheers for the opponent and never blames you for a
// move the opponent made.

import { parseFen, attacksFrom, VAL } from './util.js';
import { pickLine } from './coaches.js';

const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/* ---------- rng with per-move determinism + a little drift ---------- */
function rng(seed) {
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const chance = (r, p) => r() < p;
const cap = (s) => {
  if (!s) return s;
  const i = s.search(/[a-z]/i);
  if (i < 0) return s;
  return s.slice(0, i) + s.charAt(i).toUpperCase() + s.slice(i + 1);
};

/* ---------- recent-line memory, shared across pools ----------
 * Even with big pools, the same line can recur across different moves
 * (e.g. three blunders in one game all drawing "My guy. MY GUY."). This
 * global memory pushes the brain away from anything said in the last few
 * lines, whatever pool it came from. */
const RECENT = [];
const RECENT_MAX = 5;
/** true if this exact line (or a close prefix of it) was said recently */
function heardRecently(line) {
  if (!line) return false;
  const bare = line.replace(/[^a-z]/gi, '').slice(0, 26).toLowerCase();
  if (!bare) return false;
  return RECENT.some((prev) => prev.replace(/[^a-z]/gi, '').slice(0, 26).toLowerCase() === bare);
}
/** remember a delivered line; call after the final line is assembled */
function remember(line) {
  if (!line) return;
  RECENT.push(line);
  while (RECENT.length > RECENT_MAX) RECENT.shift();
}
/** pick from a pool via the persona picker, then push away from anything
 *  said in the last few lines. Retries a few times before giving up. */
function freshSay(pool, ctx, key) {
  if (!pool || !pool.length) return null;
  for (let t = 0; t < 4; t++) {
    const line = pickLine(pool, key, (ctx.j || 0) * 13 + t * 101 + ((Math.random() * 997) | 0));
    if (!line) return null;
    if (!heardRecently(line)) return line;
  }
  // last resort: scan the pool back-to-front for anything unheard
  for (const cand of [...pool].reverse()) {
    if (!heardRecently(cand)) return cand;
  }
  return pool[pool.length - 1];
}

/* ---------- speaking chess notation ---------- */

/** SAN in human words: "Nxf7+" -> "knight takes f7, check" */
export function speakSan(san) {
  if (!san) return '';
  let s = String(san).replace(/[!?]+$/, '');
  let out = '';
  let check = '';
  if (s.includes('#')) { check = ', checkmate'; s = s.replace('#', ''); }
  else if (s.includes('+')) { check = ', check'; s = s.replace(/\+$/, ''); }
  if (/^O-O-O/.test(s)) out = 'castle long';
  else if (/^O-O/.test(s)) out = 'castle short';
  else {
    let promo = '';
    const pm = s.match(/=([QRBN])$/);
    if (pm) { promo = ', promoting to ' + PIECE_NAME[pm[1].toLowerCase()]; s = s.replace(/=[QRBN]$/, ''); }
    const m = s.match(/^([KQRBN])?([a-h]?)([1-8]?)(x?)([a-h][1-8])$/);
    if (!m) return san;
    const [, piece, , , takes, to] = m;
    const who = piece ? PIECE_NAME[piece.toLowerCase()] : 'pawn';
    out = who + (takes ? ' takes ' : ' ') + to + promo;
  }
  return out + check;
}

/** mover-POV centipawns -> human words */
function evalPhrase(cpMover, mateMover) {
  if (cpMover == null && (mateMover == null || mateMover === undefined)) return null;
  if (mateMover !== null && mateMover !== undefined && mateMover !== 0) {
    return (mateMover > 0 ? 'mating in ' : 'getting mated in ') + Math.abs(mateMover);
  }
  if (mateMover === 0) return cpMover > 0 ? 'delivering mate' : 'getting mated';
  const a = Math.abs(cpMover) / 100;
  if (a < 0.5) return 'dead level';
  if (a < 1.7) return (cpMover > 0 ? 'up about a pawn' : 'down about a pawn');
  if (a < 4) return (cpMover > 0 ? 'up about ' : 'down about ') + Math.round(a) + ' pawns';
  if (a < 9) return cpMover > 0 ? 'clearly winning' : 'clearly losing';
  return cpMover > 0 ? 'completely winning' : 'completely busted';
}

/** the damage done by one move, in words */
function swingPhrase(evBefore, evAfter) {
  if (!evBefore || !evAfter) return null;
  const b = evBefore.mateMover;
  const a = evAfter.mateMover;
  if (b != null && b > 0 && (a == null || a <= 0)) return 'you had a forced mate, and it is gone';
  if (b != null && b > 0 && a != null && a > 0) return 'the mate is still there, just slower';
  if (evBefore.cpMover == null || evAfter.cpMover == null) return null;
  const swing = (evBefore.cpMover - evAfter.cpMover) / 100;
  if (swing <= 0.6) return null;
  if (swing < 1.2) return 'about half a pawn of damage';
  if (swing < 2) return 'about a pawn of damage';
  if (swing < 5) return `a swing of about ${Math.round(swing)} pawns`;
  if (swing < 9) return 'a swing of several pawns';
  return 'a swing that flips the game';
}

/* ---------- board features, computed from the FENs ---------- */

/** most valuable hanging piece of `color` on this board (attacked, not defended) */
function hangingPiece(board, color) {
  let worst = null;
  for (const sq of Object.keys(board)) {
    const p = board[sq];
    if (p.color !== color || p.type === 'k' || VAL[p.type] < 3) continue;
    let attacked = false, defended = false;
    for (const s2 of Object.keys(board)) {
      const q = board[s2];
      if (s2 === sq || q.type === 'k') continue;
      const hits = attacksFrom(board, s2);
      if (!hits.includes(sq)) continue;
      if (q.color === color) { defended = true; if (q.type === 'p') defended = true; }
      else attacked = true;
      if (defended && attacked) break;
    }
    if (attacked && !defended && (!worst || VAL[p.type] > VAL[board[worst].type])) worst = sq;
  }
  if (!worst) return null;
  const p = board[worst];
  return { square: worst, name: PIECE_NAME[p.type] };
}

/** enemy pieces attacked by the piece on `square` (for fork phrasing) */
function forkTargets(board, square) {
  const p = board[square];
  if (!p) return [];
  return attacksFrom(board, square)
    .filter((s) => board[s] && board[s].color !== p.color)
    .map((s) => ({ name: PIECE_NAME[board[s].type], sq: s, val: board[s].type === 'k' ? 99 : VAL[board[s].type] }))
    .sort((a, b) => b.val - a.val)
    .slice(0, 2);
}

function clockWords(sec) {
  if (sec == null) return null;
  if (sec >= 90) return 'over a minute and a half';
  if (sec >= 60) return 'a full minute';
  if (sec >= 20) return `${Math.round(sec)} seconds`;
  if (sec >= 4) return `${Math.round(sec)} seconds`;
  return 'basically no time';
}

/* ---------- phrase pools shared by the brain (data-flavored) ---------- */

const FIX = [
  (san, eng) => `${eng} wanted ${speakSan(san)}.`,
  (san, eng) => `${eng}'s move was ${speakSan(san)}.`,
  (san) => `The move for it was ${speakSan(san)}.`,
  (san, eng) => `${speakSan(san)} was the move, says ${eng}.`,
];
const HANG = [
  (h) => `Your ${h.name} on ${h.square} is just hanging there.`,
  (h) => `That leaves your ${h.name} on ${h.square} attacked and undefended.`,
  (h) => `You walked away and left the ${h.name} on ${h.square} behind.`,
];
const SWING = [
  (w) => `You went from ${w.before} to ${w.after} — ${w.swing}.`,
  (w) => `That's ${w.before} turning into ${w.after} — ${w.swing}.`,
];
const FORK_LINE = (t) => t[0]
  ? `That's a fork — your ${t[0].name} and your ${t[1] ? t[1].name : 'king'} are both hit at once.`
  : null;
const STATUS = [
  (p) => `You're ${p} right now.`,
  (p) => `That keeps you ${p}.`,
];
const MISS_WIN = (san, eng) => san
  ? `${eng} had the win starting with ${speakSan(san)}.`
  : `There was a win available here.`;

/* ---------- hype moments ---------- */

/**
 * The loud moments. Fired when the net's excitement output clears a
 * threshold AND the raw facts back it up (a real sac of that piece, a
 * real queen capture, a real brilliant classification).
 * YOUR moves only — the enemy never gets our hype voice.
 */
function hypeLine(ctx, persona, nn) {
  const H = persona.hype;
  if (!H || !nn) return null;
  const exc = nn.excitement;
  if (exc < 0.55) return null;

  // what piece was sacrificed, from the facts
  const given = ctx.sacPiece;      // 'q' | 'r' | 'b' | 'n' | null (set by caller)
  const sacVal = ctx.sacValue || 0;

  if (ctx.mateDelivered) return null; // mate handled by its own pool

  // you SMACKED their queen (took it while it was defended, big capture)
  if (ctx.capturedQueen && exc >= 0.6) {
    return freshSay(H.smackQueen, ctx, 'hype-smack');
  }
  // queen sac
  if (given === 'q' && exc >= 0.6) return freshSay(H.queenSac, ctx, 'hype-qsac');
  // rook sac
  if (given === 'r' && exc >= 0.55) return freshSay(H.rookSac, ctx, 'hype-rsac');
  // other piece sac / brilliant
  if (ctx.cls === 'brilliant' && exc >= 0.65) return freshSay(H.brilliant, ctx, 'hype-bril');
  if (sacVal >= 2 && exc >= 0.6) return freshSay(H.pieceSac, ctx, 'hype-psac');
  // mate soon: engine sees forced mate for you after your move
  if (ctx.mateSoon && exc >= 0.6) return freshSay(H.mateSoon, ctx, 'hype-msoon');
  // their stuff is hanging
  if (ctx.theirStuffHanging && exc >= 0.55) return freshSay(H.hanging, ctx, 'hype-hang');
  return null;
}

/* ---------- the brain ---------- */

/**
 * Compose the coach's line for one reviewed move.
 * ctx is assembled by review.js and carries everything the engine knows:
 *   cls, tags, drop, missKind, san, piece, color, isUser, j
 *   evBefore/evAfter: {cpMover, mateMover}, bestSan, bestPvSans[]
 *   fenAfter, phase, capturedPieceName, isCheck, clockSpent
 *   book {san,count}, streakGoods, streakBads, counts
 *   nn: the net's read {excitement, severity, blame, teach} (may be null)
 *   opp: the opponent model (may be null)
 *   sacPiece / sacValue: what the move gave up on purpose, if it was a sac
 *   mateSoon, capturedQueen, theirStuffHanging: raw hype flags
 *   springTrap: this enemy move SPRUNG a trap on you (it worked)
 *   theirThreat: after this enemy move, they threaten something big
 * Returns a string, or null when the moment doesn't deserve words.
 */
export function comment(ctx, persona) {
  const r = rng((ctx.j || 0) * 31 + (ctx.san ? ctx.san.length : 0) * 17 + 7);

  // THE branch that keeps the coach on your side:
  // your moves and the opponent's moves get completely different voices.
  const isUser = ctx.color === ctx.gameUserColor;
  const line = isUser
    ? userLine(ctx, persona, r)
    : enemyLine(ctx, persona, r);
  if (line) remember(line);
  return line;
}

/* ------------------------------------------------------------------ *
 * YOUR moves: praise from your corner, scolding from your corner.
 * ------------------------------------------------------------------ */
function userLine(ctx, persona, r) {
  const eng = persona.engineName;
  const P = persona.pools;
  const nn = ctx.nn || null;

  // the hype layer gets first shot at the big moments
  const hype = hypeLine(ctx, persona, nn);
  if (hype) return hype;

  const opener = chance(r, 0.28) ? `${pickLine(P.opener, 'opener', ctx.j)} ` : '';
  const interject = chance(r, 0.2) ? ` ${pickLine(P.interject, 'interject', ctx.j + 1)}` : '';
  const hang = ctx.fenAfter ? hangingPiece(parseFen(ctx.fenAfter), ctx.color) : null;
  const swing = swingPhrase(ctx.evBefore, ctx.evAfter);

  switch (ctx.cls) {
    case 'brilliant': {
      const ph = ctx.evAfter && ctx.evAfter.cpMover != null ? evalPhrase(ctx.evAfter.cpMover, ctx.evAfter.mateMover) : null;
      const status = chance(r, 0.5) && ph ? ` ${STATUS[(r() * STATUS.length) | 0](ph)}` : '';
      return `${freshSay(P.brilliant, ctx, 'brilliant')}${status}`;
    }
    case 'great':
      return freshSay(P.great, ctx, 'great');
    case 'best':
    case 'excellent': {
      let extra = '';
      const ph = ctx.evAfter && ctx.evAfter.cpMover != null ? evalPhrase(ctx.evAfter.cpMover, ctx.evAfter.mateMover) : null;
      if (chance(r, 0.45) && ph) extra = ` ${STATUS[(r() * STATUS.length) | 0](ph)}`;
      else if (ctx.tags && ctx.tags.includes('Fork') && ctx.fenAfter) {
        const t = forkTargets(parseFen(ctx.fenAfter), ctx.to);
        if (t.length >= 2) extra = FORK_LINE(t);
      }
      return `${freshSay(P.best, ctx, 'best')}${extra}`;
    }
    case 'forced':
      return freshSay(P.forced, ctx, 'forced');
    case 'mate':
      return freshSay(P.mate, ctx, 'mate');
    case 'tricky': {
      const gap = ctx.trapGap ? Math.round(ctx.trapGap / 100) : null;
      const trapBit = gap ? ` The natural reply drops about ${gap} pawns if they take the bait.` : '';
      return `${freshSay(P.tricky, ctx, 'tricky')}${trapBit}`;
    }
    case 'miss': {
      const isMate = /mate/i.test(ctx.missKind || '');
      const rxn = freshSay(isMate ? P.mateMiss : P.miss, ctx, isMate ? 'mateMiss' : 'miss');
      const fix = ctx.bestSan ? ` ${MISS_WIN(ctx.bestSan, eng)}` : '';
      const swingBit = (!isMate && swing && ctx.evBefore.cpMover != null && ctx.evAfter.cpMover != null && chance(r, 0.5))
        ? ` ${SWING[(r() * SWING.length) | 0]({ before: evalPhrase(ctx.evBefore.cpMover, ctx.evBefore.mateMover), after: evalPhrase(ctx.evAfter.cpMover, ctx.evAfter.mateMover), swing })}`
        : '';
      return `${rxn}${cap(fix)}${cap(swingBit)}`.replace(/\s+/g, ' ');
    }
    case 'blunder':
    case 'mistake':
    case 'inaccuracy': {
      const cls = ctx.cls;
      const rxn = ctx.streakBads >= 2 && cls === 'blunder'
        ? freshSay(P.rant2, ctx, 'rant2')
        : freshSay(P[cls], ctx, cls);
      let why = '';
      if (cls !== 'inaccuracy' || chance(r, 0.6)) {
        if (hang && (cls === 'blunder' || cls === 'mistake')) why = ` ${HANG[(r() * HANG.length) | 0](hang)}`;
        else if (swing && ctx.evBefore.cpMover != null && ctx.evAfter.cpMover != null && chance(r, 0.75)) {
          const w = { before: evalPhrase(ctx.evBefore.cpMover, ctx.evBefore.mateMover), after: evalPhrase(ctx.evAfter.cpMover, ctx.evAfter.mateMover), swing };
          why = ` ${SWING[(r() * SWING.length) | 0](w)}`;
        }
      }
      let fix = '';
      if (ctx.bestSan && chance(r, cls === 'inaccuracy' ? 0.75 : 0.9)) {
        fix = ` ${FIX[(r() * FIX.length) | 0](speakSan(ctx.bestSan), eng)}`;
      }
      let clock = '';
      if (cls === 'blunder' && ctx.clockSpent != null && ctx.clockSpent >= 20 && chance(r, 0.5)) {
        clock = ` You spent ${clockWords(ctx.clockSpent)} on this one, too.`;
      }
      return `${opener}${rxn}${interject}${cap(why)}${cap(fix)}${cap(clock)}`.replace(/\s+/g, ' ').trim();
    }
    default:
      return ambientLine(ctx, persona, r);
  }
}

/* ------------------------------------------------------------------ *
 * THE OPPONENT'S moves: analyzed like a rival scout watching the enemy
 * team. We never praise them warmly, we never scold you for their move,
 * and when they blunder we GET EXCITED — that's our moment.
 * ------------------------------------------------------------------ */
function enemyLine(ctx, persona, r) {
  const E = persona.enemy;
  const opp = ctx.opp;
  if (!E || !opp || !opp.profile) return null;

  const cls = ctx.cls;
  const o = opp;

  // 1. they blundered — our moment, the coach lights up
  if ((cls === 'blunder' || cls === 'miss') && chance(r, 0.85)) {
    return E.blunderedNow(o);
  }
  // 2. they made a mistake — the door cracked open
  if ((cls === 'mistake' || cls === 'inaccuracy') && chance(r, 0.6)) {
    return E.mistakeNow(o);
  }
  // 3. they took one of your big pieces — acknowledge the pain
  if (ctx.capturedPieceName && ['queen', 'rook', 'bishop', 'knight'].includes(ctx.capturedPieceName) && chance(r, 0.7)) {
    return E.capturedYourBig(o);
  }
  // 4. this enemy move SPRUNG a trap on you (it worked)
  if (ctx.springTrap && chance(r, 0.8)) {
    return E.trappedYou(o);
  }
  // 5. after their move, they're threatening something big
  if (ctx.theirThreat && chance(r, 0.4)) {
    return E.theirThreat(o);
  }
  // 6. they played the best move — cold respect, then back to the plan
  if (['best', 'excellent', 'great', 'brilliant'].includes(cls) && chance(r, 0.25)) {
    return E.goodMove(o);
  }
  // 7. their check — noted, deflected
  if (ctx.isCheck && chance(r, 0.2)) {
    return E.theirCheck(o);
  }
  // 8. occasional scouting from the traits (rare, adds texture)
  const traits = opp.traits ? opp.traits() : [];
  if (traits.length && chance(r, 0.06)) {
    return pickLine(traits.map((t) => t.text + '.'), 'scout', ctx.j);
  }
  return null;
}

/** quiet moves get quiet words — but something real gets noticed */
function ambientLine(ctx, persona, r) {
  const A = persona.ambient;
  const bookNote = ctx.book && ctx.book.count >= 3 && ctx.book.san !== ctx.san && chance(r, 0.7)
    ? { line: A.book(ctx.book.san, ctx.book.count), weight: 4 } : null;
  const capNote = ctx.capturedPieceName && ['queen', 'rook', 'bishop', 'knight'].includes(ctx.capturedPieceName) && chance(r, 0.8)
    ? { line: A.captureBig(ctx.capturedPieceName), weight: 3 } : null;
  const promoNote = ctx.isPromotion ? { line: A.promotion(), weight: 8 } : null;
  const endNote = ctx.phase === 'endgame' && ctx.phasePrev !== 'endgame' && chance(r, 0.9)
    ? { line: A.endgame(), weight: 5 } : null;
  const checkNote = ctx.isCheck && chance(r, 0.4) ? { line: A.check(), weight: 2 } : null;
  const streakNote = ctx.streakGoods >= 6 && chance(r, 0.5) ? { line: A.streak(ctx.streakGoods), weight: 2 } : null;
  const picked = [bookNote, capNote, promoNote, endNote, checkNote, streakNote]
    .filter(Boolean)
    .sort((a, b) => b.weight - a.weight)
    .find((x) => chance(r, 0.62));
  return picked ? picked.line : null;
}

/** the end-of-review wrap-up, with the game's actual numbers in it */
export function summary(S, persona) {
  S = S || {};
  const you = S.you != null ? Math.round(S.you) : null;
  const opp = S.opp != null ? Math.round(S.opp) : null;
  if (you == null || opp == null) return null;
  const counts = S.counts || {};
  const info = {
    blunders: counts.blunder || 0,
    brilliants: (counts.brilliant || 0) + (counts.great || 0),
    mistakes: counts.mistake || 0,
  };
  let line = persona.summary(you, opp, S.oppName || 'your opponent', info);
  if (S.biggestSwing != null) {
    line += ` The game really turned at move ${Math.ceil((S.biggestSwing + 1) / 2)}.`;
  }
  return line;
}
