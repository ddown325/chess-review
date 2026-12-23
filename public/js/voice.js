// voice.js — how the coach sounds. Three tiers, best available wins:
//
//   1. ElevenLabs (bring-your-own-key) — the user's own account, own
//      voices, own quota. The key lives ONLY in this browser's
//      localStorage; it is never sent anywhere except api.elevenlabs.io
//      and never leaves the device with the repo.
//   2. Quality-ranked browser voices — every installed voice is scored
//      (Google/Neural/Premium > Natural > Enhanced > plain local), each
//      coach remembers its assigned voice, and the picker avoids the
//      robotic defaults when anything better exists.
//   3. Plain speechSynthesis fallback — still gets per-coach rate/pitch.
//
// Delivery matters as much as the voice: lines are chunked into
// sentences, pauses are inserted at punctuation, elongated words
// (ROOOOOK) are expanded so TTS engines actually voice them, and hype
// lines get faster/louder delivery with pitch contour.

const LS = {
  key: 'cr-el-key',
  voice: 'cr-voice-map',   // { coachId: voiceName }
  mode: 'cr-voice-mode',   // 'browser' | 'eleven'
  settings: 'cr-voice-settings', // { rate, pitch, volume } overrides
};

/* ------------------------------------------------------------------ *
 * voice quality ranking — never settle for the robotic default
 * ------------------------------------------------------------------ */

function voiceScore(v) {
  const n = v.name || '';
  let s = 0;
  // the good stuff: cloud/neural voices
  if (/google/i.test(n)) s += 50;
  if (/neural|natural|premium|enhanced|siri/i.test(n)) s += 45;
  if (/microsoft/i.test(n)) s += 12;
  // known-good local voices
  if (/samantha|daniel|alex|fred|karen|serena|david|zira|aria|jenny|guy/i.test(n)) s += 25;
  // anything explicitly labeled "compact"/"espeak" is the robotic tier
  if (/compact|espeak|pico/i.test(n)) s -= 40;
  // prefer the persona's language
  if (/^en[-_]/i.test(v.lang || '')) s += 10;
  if (/^en[-_]us/i.test(v.lang || '')) s += 4;
  return s;
}

let cachedVoices = null;
let voicesReady = false;

export function refreshVoices() {
  try {
    cachedVoices = (window.speechSynthesis.getVoices() || []).slice();
    voicesReady = cachedVoices.length > 0;
  } catch { cachedVoices = []; }
  return cachedVoices;
}

export function availableVoices() {
  if (!cachedVoices || !cachedVoices.length) refreshVoices();
  // English first, then everything else; best quality first
  return (cachedVoices || [])
    .slice()
    .sort((a, b) => (voiceScore(b) - voiceScore(a)) || (a.lang || '').localeCompare(b.lang || ''));
}

export function onVoicesReady(cb) {
  if (!('speechSynthesis' in window)) { cb([]); return; }
  refreshVoices();
  if (cachedVoices.length) { cb(cachedVoices); return; }
  // Chrome fires voiceschanged lazily; keep a short watch
  let tries = 0;
  const t = setInterval(() => {
    refreshVoices();
    if (cachedVoices.length || ++tries > 20) {
      clearInterval(t);
      cb(cachedVoices);
    }
  }, 150);
}

/** best voice for a persona from its hint list, quality-ranked */
export function pickVoiceFor(hints) {
  const vs = availableVoices().filter((v) => /^en[-_]/i.test(v.lang || ''));
  if (!vs.length) return null;
  for (const re of hints || []) {
    const hit = vs.find((v) => re.test(v.name));
    if (hit) return hit;
  }
  return vs[0]; // highest-scored English voice
}

/* ------------------------------------------------------------------ *
 * per-coach voice assignment (persisted)
 * ------------------------------------------------------------------ */

function loadMap() {
  try { return JSON.parse(localStorage.getItem(LS.voice) || '{}') || {}; }
  catch { return {}; }
}
function saveMap(m) {
  try { localStorage.setItem(LS.voice, JSON.stringify(m)); } catch {}
}

export function getCoachVoice(coachId) {
  const m = loadMap();
  const name = m[coachId];
  if (!name) return null;
  return (cachedVoices || []).find((v) => v.name === name) ||
    (window.speechSynthesis.getVoices() || []).find((v) => v.name === name) || null;
}

export function setCoachVoice(coachId, voiceName) {
  const m = loadMap();
  if (voiceName) m[coachId] = voiceName;
  else delete m[coachId];
  saveMap(m);
}

/* ------------------------------------------------------------------ *
 * text prep — make TTS actually perform the line
 * ------------------------------------------------------------------ */

/** "ROOOOOK" -> "ROO-O-O-OK": engines voice long runs of one letter as
 *  one sound; splitting makes the elongation audible. */
function stretchCaps(word) {
  if (word.length < 4) return word;
  const m = word.match(/^([A-Z])\1{2,}([A-Z]*)$/); // RRRROOOK style
  if (m) {
    const lead = m[1].repeat(2);
    const rest = m[2].split('').join('-');
    return `${lead}-${rest}`;
  }
  // QUEEEEEN -> QUEE-E-E-EN
  const q = word.match(/^([A-Z]{1,3})\1*([A-Z])\2{2,}([A-Z]*)$/);
  if (q) {
    const head = q[1];
    const mid = q[2] + '-' + q[2] + '-' + q[2];
    return `${head}${mid}${q[3]}`;
  }
  return word;
}

/** prepare a line for TTS: stretched caps, em-dashes as pauses, clean
 *  whitespace. Returns the plain display text (untouched). */
export function ttsText(text) {
  return String(text)
    .split(/(\s+)/)
    .map((tok) => (/^[A-Z]{3,}[.!,?]?$/.test(tok) ? stretchCaps(tok.replace(/[.!,?]$/, '')) + (tok.match(/[.!,?]$/)?.[0] || '') : tok))
    .join('')
    .replace(/—/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** split a line into speakable chunks at sentence boundaries; each chunk
 *  carries its trailing punctuation so the engine pauses naturally. */
function chunkSentences(text) {
  const parts = String(text).split(/(?<=[.!?])\s+/);
  return parts.filter(Boolean);
}

/* ------------------------------------------------------------------ *
 * ElevenLabs (BYOK) — user's own key, user's own voices
 * ------------------------------------------------------------------ */

const elState = {
  key: null,
  voices: null,     // [{id,name,labels}]
  previewing: null,
  cache: new Map(), // text -> Audio URL
};

export function elKey() { return elState.key || localStorage.getItem(LS.key) || ''; }
export function elSetKey(k) {
  elState.key = (k || '').trim();
  elState.voices = null;
  if (elState.key) localStorage.setItem(LS.key, elState.key);
  else localStorage.removeItem(LS.key);
}
export function elMode() { return localStorage.getItem(LS.mode) === 'eleven' && !!elKey(); }
export function elSetMode(m) { localStorage.setItem(LS.mode, m === 'eleven' ? 'eleven' : 'browser'); }

export async function elFetchVoices() {
  const key = elKey();
  if (!key) return [];
  if (elState.voices) return elState.voices;
  try {
    const r = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': key },
    });
    if (!r.ok) throw new Error('voices ' + r.status);
    const j = await r.json();
    elState.voices = (j.voices || []).map((v) => ({
      id: v.voice_id,
      name: v.name,
      labels: v.labels ? [v.labels.gender, v.labels.accent, v.labels.description].filter(Boolean).join(' · ') : '',
    }));
    return elState.voices;
  } catch {
    elState.voices = null;
    return [];
  }
}

/** per-coach ElevenLabs voice id, kept in the same map as browser voices
 *  but namespaced */
function elMapKey(coachId) { return 'el:' + coachId; }
export function getCoachElVoice(coachId) {
  const m = loadMap();
  return m[elMapKey(coachId)] || null;
}
export function setCoachElVoice(coachId, voiceId) {
  const m = loadMap();
  if (voiceId) m[elMapKey(coachId)] = voiceId;
  else delete m[elMapKey(coachId)];
  saveMap(m);
}

export async function elSpeak(text, opts = {}) {
  const key = elKey();
  const voiceId = opts.voiceId || getCoachElVoice(opts.coachId) || '21m00Tcm4TlvDq8ikWAM';
  const t = ttsText(text);
  const cacheKey = voiceId + '|' + (opts.hyped ? 'H' : '') + '|' + t;
  if (elState.cache.has(cacheKey)) {
    const url = elState.cache.get(cacheKey);
    playUrl(url, opts.volume != null ? opts.volume : 1);
    return true;
  }
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
      method: 'POST',
      headers: {
        'xi-api-key': key,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg',
      },
      body: JSON.stringify({
        text: t,
        model_id: 'eleven_turbo_v2_5',
        voice_settings: {
          stability: opts.hyped ? 0.28 : 0.5,
          similarity_boost: 0.75,
          style: opts.hyped ? 0.65 : 0.15,
          use_speaker_boost: true,
        },
      }),
    });
    if (!r.ok) return false;
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    // keep the cache bounded
    if (elState.cache.size > 40) {
      const first = elState.cache.keys().next().value;
      const old = elState.cache.get(first);
      if (old) URL.revokeObjectURL(old);
      elState.cache.delete(first);
    }
    elState.cache.set(cacheKey, url);
    playUrl(url, opts.volume != null ? opts.volume : 1);
    return true;
  } catch {
    return false;
  }
}

let lastAudio = null;
function playUrl(url, volume) {
  try {
    if (lastAudio) { lastAudio.pause(); lastAudio = null; }
    const a = new Audio(url);
    a.volume = Math.max(0, Math.min(1, volume));
    a.play().catch(() => {});
    lastAudio = a;
  } catch {}
}
export function stopAudio() {
  if (lastAudio) { lastAudio.pause(); lastAudio = null; }
}

/* ------------------------------------------------------------------ *
 * the public speak() — one call, best tier wins
 * ------------------------------------------------------------------ */

/**
 * Speak a line as the coach.
 * opts: { coachId, rate, pitch, hints, hyped, onstart, onend }
 * Returns 'eleven' | 'browser' | false.
 */
export function speak(text, opts = {}) {
  if (!text) return false;
  stopAudio();
  try { window.speechSynthesis.cancel(); } catch {}

  // tier 1: ElevenLabs, if the user set it up
  if (elMode()) {
    elSpeak(text, opts).then((ok) => { if (!ok) speakBrowser(text, opts); });
    return 'eleven';
  }
  // tier 2/3: browser voices with quality picking + prosody
  return speakBrowser(text, opts);
}

function speakBrowser(text, opts = {}) {
  if (!('speechSynthesis' in window)) return false;
  const chunks = chunkSentences(ttsText(text));
  if (!chunks.length) return false;

  const coachId = opts.coachId;
  const baseRate = opts.rate || 1;
  const basePitch = opts.pitch || 1;

  // assigned voice for this coach, else quality-picked from hints
  let voice = coachId ? getCoachVoice(coachId) : null;
  if (!voice && opts.hints) voice = pickVoiceFor(opts.hints);

  let started = false;
  const onstart = () => { if (!started) { started = true; opts.onstart?.(); } };
  let idx = 0;

  const next = () => {
    if (idx >= chunks.length) { opts.onend?.(); return; }
    const chunk = chunks[idx++];
    try {
      const u = new SpeechSynthesisUtterance(chunk);
      if (voice) u.voice = voice;
      if (opts.hyped) {
        // shouted delivery: faster, higher, louder — and a little drift
        // per chunk so it doesn't sound flat
        u.rate = Math.min(1.5, baseRate * 1.16 + (idx % 2) * 0.03);
        u.pitch = Math.min(2, basePitch * 1.2 + (idx % 2) * 0.04);
        u.volume = 1;
      } else {
        u.rate = Math.max(0.5, Math.min(1.6, baseRate + (idx % 3) * 0.015));
        u.pitch = Math.max(0.4, Math.min(1.8, basePitch + (idx % 2 ? 0.02 : -0.02)));
        u.volume = opts.volume != null ? opts.volume : 1;
      }
      u.onstart = onstart;
      u.onend = next;
      u.onerror = next;
      window.speechSynthesis.speak(u);
    } catch { opts.onend?.(); }
  };
  next();
  return 'browser';
}

export function stopSpeaking() {
  stopAudio();
  try { window.speechSynthesis.cancel(); } catch {}
}

/** quick preview for the settings UI */
export function preview(voiceName, text, rate, pitch) {
  try { window.speechSynthesis.cancel(); } catch {}
  const v = (cachedVoices || []).find((x) => x.name === voiceName);
  const u = new SpeechSynthesisUtterance(ttsText(text || 'Levy here. Press next, and remember: I am legally obligated to judge you.'));
  if (v) u.voice = v;
  u.rate = rate || 1;
  u.pitch = pitch || 1;
  window.speechSynthesis.speak(u);
}
