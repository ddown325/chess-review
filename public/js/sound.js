// sound.js — tiny WebAudio move sounds (no assets, no network)

let ctx = null;
let enabled = localStorage.getItem('cr-sound') !== '0';

function ac() {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

function blip(freq, vol, dur) {
  if (!enabled) return;
  const c = ac();
  if (!c) return;
  try {
    const t = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.55), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  } catch {}
}

export const sound = {
  get enabled() { return enabled; },
  set(v) { enabled = !!v; localStorage.setItem('cr-sound', enabled ? '1' : '0'); },
  move() { blip(340, 0.05, 0.07); },
  capture() { blip(200, 0.09, 0.12); },
};
