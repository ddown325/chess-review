// hype.js — the crowd. Big moments get big audio: a synthesized roar, a
// sting, a drum. No sound files, no downloads — everything is built from
// oscillators and noise in the browser's audio graph. It fires together
// with the coach's shouted line (hype lines from the persona pools).

let ctx = null;
let master = null;
let enabled = localStorage.getItem('cr-hype') !== '0';

function ac() {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    if (!master) {
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
    }
    return ctx;
  } catch { return null; }
}

function ok() { return enabled && ac(); }

/* ------------------------------------------------------------------ *
 * building blocks
 * ------------------------------------------------------------------ */

function noiseBuffer(c, seconds = 1) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

function env(c, t0, a, peak, d, end = 0.0001) {
  // simple attack-decay gain envelope
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + a);
  g.gain.exponentialRampToValueAtTime(end, t0 + a + d);
  return g;
}

/* a crowd roar: filtered noise swelling up and fading */
function roar(c, t0, dur = 1.4, vol = 0.5) {
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, dur + 0.2);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(400, t0);
  bp.frequency.linearRampToValueAtTime(950, t0 + dur * 0.35);
  bp.frequency.linearRampToValueAtTime(500, t0 + dur);
  bp.Q.value = 0.7;
  const g = env(c, t0, dur * 0.3, vol, dur * 0.7);
  src.connect(bp).connect(g).connect(master);
  src.start(t0);
  src.stop(t0 + dur + 0.1);
}

/* an airhorn: three stacked saws sliding up, in-out-in */
function airhorn(c, t0) {
  const times = [0, 0.28, 0.56];
  times.forEach((off, i) => {
    const t = t0 + off;
    const dur = i === 2 ? 0.42 : 0.2;
    for (const f0 of [220, 277, 330]) {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * 1.06, t + dur);
      const g = env(c, t, 0.02, 0.07, dur);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2400;
      o.connect(lp).connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  });
}

/* a bright sting (the "!!" moment): quick rising arpeggio */
function sting(c, t0) {
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
  notes.forEach((f, i) => {
    const t = t0 + i * 0.07;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = f;
    const g = env(c, t, 0.012, 0.12, 0.3);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.4);
  });
}

/* a low boom for the disaster moments */
function thud(c, t0) {
  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(120, t0);
  o.frequency.exponentialRampToValueAtTime(38, t0 + 0.35);
  const g = env(c, t0, 0.008, 0.5, 0.5);
  o.connect(g).connect(master);
  o.start(t0);
  o.stop(t0 + 0.6);
  // noise crack on top
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 0.2);
  const hp = c.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 900;
  const g2 = env(c, t0, 0.005, 0.08, 0.18);
  src.connect(hp).connect(g2).connect(master);
  src.start(t0);
  src.stop(t0 + 0.25);
}

/* the "oh oh oh" chant: three pitched horn hits, rising */
function chant(c, t0) {
  const hits = [0, 0.22, 0.44];
  const freqs = [392, 466, 523]; // G4 A#4 C5
  hits.forEach((off, i) => {
    const t = t0 + off;
    const o = c.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(freqs[i] * 0.98, t);
    o.frequency.linearRampToValueAtTime(freqs[i], t + 0.05);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1800;
    const g = env(c, t, 0.02, 0.1, 0.16);
    o.connect(lp).connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.25);
  });
}

/* applause: many short noise ticks */
function applause(c, t0, dur = 1.6) {
  const n = 42;
  for (let i = 0; i < n; i++) {
    const t = t0 + (i / n) * dur + Math.random() * 0.02;
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, 0.05);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1500 + Math.random() * 2200;
    bp.Q.value = 2.5;
    const vol = 0.02 + Math.random() * 0.025;
    const g = env(c, t, 0.004, vol, 0.05);
    src.connect(bp).connect(g).connect(master);
    src.start(t);
    src.stop(t + 0.08);
  }
}

/* ------------------------------------------------------------------ *
 * the public moments
 * ------------------------------------------------------------------ */

export const hype = {
  get enabled() { return enabled; },
  set(v) {
    enabled = !!v;
    localStorage.setItem('cr-hype', enabled ? '1' : '0');
  },

  /** the big one — a sac or a brilliant */
  big() {
    const c = ok();
    if (!c) return;
    const t = c.currentTime + 0.02;
    sting(c, t);
    roar(c, t + 0.15, 1.6, 0.4);
    if (Math.random() < 0.5) airhorn(c, t + 0.5);
  },

  /** queen captured / smack moment — the "OH OH OH" */
  ohOhOh() {
    const c = ok();
    if (!c) return;
    const t = c.currentTime + 0.02;
    chant(c, t);
    roar(c, t + 0.3, 1.1, 0.3);
  },

  /** checkmate — everything at once */
  mate() {
    const c = ok();
    if (!c) return;
    const t = c.currentTime + 0.02;
    sting(c, t);
    applause(c, t + 0.25, 1.8);
    roar(c, t + 0.2, 1.4, 0.45);
  },

  /** a blunder — the crowd goes quiet, one low thud */
  thud() {
    const c = ok();
    if (!c) return;
    thud(c, c.currentTime + 0.02);
  },

  /** the OPPONENT cracked — a rising crowd "oooh", our moment */
  enemyCrack() {
    const c = ok();
    if (!c) return;
    const t = c.currentTime + 0.02;
    // rising "oooh": bandpass sweep up then down, longer than a roar
    const src = c.createBufferSource();
    src.buffer = noiseBuffer(c, 1.6);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.linearRampToValueAtTime(800, t + 0.5);
    bp.frequency.linearRampToValueAtTime(350, t + 1.4);
    bp.Q.value = 1.1;
    const g = env(c, t, 0.25, 0.5, 1.2);
    src.connect(bp).connect(g).connect(master);
    src.start(t);
    src.stop(t + 1.7);
    // a couple of bright "ha!" stabs on top
    [0.15, 0.42].forEach((off, i) => {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(520 - i * 60, t + off);
      o.frequency.exponentialRampToValueAtTime(180, t + off + 0.28);
      const g2 = env(c, t + off, 0.012, 0.09, 0.26);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1600;
      o.connect(lp).connect(g2).connect(master);
      o.start(t + off);
      o.stop(t + off + 0.32);
    });
  },
};
