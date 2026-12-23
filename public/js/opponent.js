// opponent.js — the opponent model. The coach doesn't just talk about YOU;
// it reads the person across the board as a player with habits, and talks
// about them like a real person would.
//
// Everything here is derived from THIS game (plus the opponent's rating):
//   aggression    — did they grab material / push pawns at your king
//   sloppiness    — how often they let tactics slip (drop per move)
//   timeHabit     — how they handle the clock
//   phaseStrength — where in the game they're dangerous and where they fade
//   lastMood      — are they currently in form or falling apart
//
// and predict() turns that into "what they're about to do", which the
// coach uses before and after your moves — the same way a real coach
// says "careful, this guy loves grabbing material" before you blunder
// into a trap they set.

const VALP = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 40 };

export class OpponentModel {
  constructor(game) {
    this.game = game;
    this.enemyColor = game.userColor === 'w' ? 'b' : 'w';
    this.opp = this.enemyColor === 'w' ? game.white : game.black;
    this.elo = this.opp.elo || null;
    this.moves = [];        // per-enemy-move records
    this.profile = null;    // computed summary
  }

  /** call after classifications exist (cls per move) */
  build(cls) {
    const g = this.game;
    this.moves = [];
    for (let j = 0; j < g.moves.length; j++) {
      const mv = g.moves[j];
      if (mv.color !== this.enemyColor) continue;
      const c = cls[j] || null;
      const evB = g.evals[j];
      const evA = g.evals[j + 1];
      if (!evB || !evA) continue;
      const sign = this.enemyColor === 'w' ? 1 : -1;
      const before = evB.cpWhite != null ? sign * evB.cpWhite : null;
      const after = evA.cpWhite != null ? sign * evA.cpWhite : null;
      this.moves.push({
        j,
        san: mv.san,
        drop: before != null && after != null ? Math.max(0, before - after) : null,
        cls: c ? c.cls : null,
        capture: !!mv.captured,
        captureVal: mv.captured ? VALP[mv.captured] : 0,
        check: /[+#]/.test(mv.san),
        clock: g.clocks && g.clocks[j] != null ? g.clocks[j] : null,
        phase: j < 12 ? 'opening' : j >= Math.max(16, g.moves.length * 0.75) ? 'endgame' : 'middlegame',
      });
    }
    this._compute();
    return this;
  }

  _compute() {
    const m = this.moves;
    if (!m.length) { this.profile = null; return; }

    const drops = m.filter((x) => x.drop != null).map((x) => x.drop);
    const avgDrop = drops.length ? drops.reduce((a, b) => a + b, 0) / drops.length / 100 : null;
    const bad = m.filter((x) => x && ['blunder', 'mistake', 'miss', 'inaccuracy'].includes(x.cls)).length;
    const good = m.filter((x) => x && ['best', 'excellent', 'great', 'brilliant', 'tricky'].includes(x.cls)).length;

    // aggression: captures + checks per move, weighted by their value
    const grabs = m.reduce((a, x) => a + (x.capture ? 1 : 0), 0);
    const checks = m.reduce((a, x) => a + (x.check ? 1 : 0), 0);
    const aggression = clamp01(((grabs / m.length) * 1.6 + (checks / m.length) * 2.2) / 1.2);

    // clock: did they speed up or collapse?
    const clocks = m.map((x) => x.clock).filter((c) => c != null && c > 0);
    const earlyClock = clocks.slice(0, Math.ceil(clocks.length / 3));
    const lateClock = clocks.slice(-Math.ceil(clocks.length / 3));
    const clockStart = avg(earlyClock) || null;
    const clockEnd = avg(lateClock) || null;
    const rushes = m.filter((x) => x.clock != null && x.clock <= 20).length;

    // form over time: last 6 enemy moves vs the rest
    const lastN = m.slice(-6);
    const lastDrop = avg(lastN.filter((x) => x.drop != null).map((x) => x.drop)) / 100;
    const earlyDrop = avg(m.slice(0, Math.max(1, m.length - 6)).filter((x) => x.drop != null).map((x) => x.drop)) / 100;

    // how they finish: if the game ended badly for them in the last phase
    const endgameMoves = m.filter((x) => x.phase === 'endgame');
    const endgameDrop = avg(endgameMoves.filter((x) => x.drop != null).map((x) => x.drop)) / 100;
    const openingMoves = m.filter((x) => x.phase === 'opening');
    const openingDrop = avg(openingMoves.filter((x) => x.drop != null).map((x) => x.drop)) / 100;

    this.profile = {
      n: m.length,
      name: this.opp.name,
      elo: this.elo,
      avgDrop: avgDrop,                       // pawns lost per move by inaccuracy
      sloppy: avgDrop != null ? clamp01(avgDrop / 1.2) : null,
      badRate: bad / m.length,
      goodRate: good / m.length,
      aggression,                             // 0 calm .. 1 attacks everything
      grabs, checks,
      clockStart, clockEnd,                   // seconds
      rushes,                                 // moves played under 20s
      flagging: clockStart && clockEnd ? clamp01((clockStart - clockEnd) / (clockStart || 1)) : null,
      lastMood: lastDrop != null && earlyDrop != null ? clamp01((lastDrop - earlyDrop) / 1.5) : null, // 0 steady .. 1 falling apart
      openingDrop: openingDrop || null,
      endgameDrop: endgameDrop || null,
      lastMoves: lastN,
    };
  }

  /** short human sentences about them, used by the coach brain */
  traits() {
    const p = this.profile;
    const out = [];
    if (!p) return out;
    if (p.elo) {
      const band = p.elo >= 2200 ? 'a strong player'
        : p.elo >= 1800 ? 'a solid player'
        : p.elo >= 1400 ? 'a decent club player'
        : 'still finding their way';
      out.push({ key: 'level', text: `${p.name} is ${band} (${p.elo})` });
    }
    if (p.sloppy != null && p.n >= 6) {
      if (p.sloppy > 0.55) out.push({ key: 'sloppy', text: `${p.name} gives chances away — the engine sees it every few moves` });
      else if (p.sloppy < 0.22) out.push({ key: 'tight', text: `${p.name} is playing tight, not much loose change to grab` });
    }
    if (p.n >= 8 && p.aggression > 0.55) out.push({ key: 'aggressive', text: `${p.name} plays for blood — grabs everything, checks everything` });
    else if (p.n >= 8 && p.aggression < 0.25) out.push({ key: 'passive', text: `${p.name} plays it safe, sits back and waits` });
    if (p.flagging != null && p.flagging > 0.5 && p.clockEnd != null) out.push({ key: 'clock', text: `${p.name} is losing time — the clock is doing your work for you` });
    if (p.lastMood != null && p.lastMood > 0.5) out.push({ key: 'tilting', text: `${p.name} is coming apart in the final phase` });
    if (p.endgameDrop != null && p.openingDrop != null && p.endgameDrop > p.openingDrop + 0.4) out.push({ key: 'fades', text: `${p.name} starts well and fades — the longer it goes, the looser it gets` });
    return out;
  }

  /** what the opponent is likely to do in the position you're looking at */
  predict(fen, evHere, turn) {
    const p = this.profile;
    if (!p) return null;
    if (turn !== this.enemyColor) return null; // not their move — no prediction
    const out = { expectGrab: false, expectTrade: false, expectQuiet: false, why: '' };
    // a capture available to them + they're grabby
    const grabby = p.aggression > 0.5 || (p.sloppy != null && p.sloppy < 0.25 && false);
    if (grabby && evHere && evHere.pv && evHere.pv.length) {
      // does their best line start with a capture? (cheap stand-in for scan)
      // handled more precisely by the caller with board access
      out.expectGrab = true;
      out.why = 'they take whatever isn\'t nailed down';
    }
    if (p.sloppy != null && p.sloppy > 0.5 && out.expectGrab) {
      // sloppy + material ahead for them: they'll probably take and not see deeper
      out.why = 'they see the piece, not the follow-up';
    }
    out.expectQuiet = !out.expectGrab && (p.aggression != null && p.aggression < 0.3);
    if (out.expectQuiet) out.why = 'they like it slow — expect probing, not fireworks';
    return out;
  }

  /** one-line scouting report shown under the board / used in greetings */
  report() {
    const t = this.traits();
    if (!t.length) return null;
    return t.map((x) => x.text).join('; ');
  }
}

const clamp01 = (x) => Math.max(0, Math.min(1, x || 0));
const avg = (a) => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
