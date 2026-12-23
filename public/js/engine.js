// engine.js — Stockfish worker wrapper (UCI + MultiPV) and a small worker pool
// so a full-game review can chew through several positions at once.
// Worker build order: local SF19 wasm, old asm.js SF10, then a CDN copy of the
// asm.js build if the local files are somehow gone.

const SF19 = 'engine/stockfish-19-lite-single.js';
const SF10 = 'engine/stockfish.js';
const CDN10 = 'https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js';

export class Engine {
  constructor() {
    this.worker = null;
    this.ready = false;
    this.dead = false;
    this._queue = Promise.resolve();
    this._abortFlag = false;
    this._startP = null;
    this.lastNps = 0;
  }

  _mkWorker(url) {
    try { return new Worker(url); } catch { return null; }
  }

  _line(e) {
    const d = e.data;
    if (typeof d === 'string') return d;
    if (d && typeof d === 'object' && typeof d.data === 'string') return d.data;
    return '';
  }

  _start() {
    if (this._startP) return this._startP;
    this._startP = this._startInner().catch((e) => {
      this._startP = null; // allow a later retry
      throw e;
    });
    return this._startP;
  }

  async _startInner() {
    if (this.ready) return;
    if (this.dead) throw new Error('engine-dead');

    // wasm build first, asm.js fallback, cdn copy last
    try {
      const w = this._mkWorker(SF19);
      if (w) {
        await this._handshake(w, 12000);
        this.worker = w;
        this.ready = true;
        return;
      }
    } catch {}

    try {
      const w = this._mkWorker(SF10);
      if (w) {
        await this._handshake(w, 20000);
        this.worker = w;
        this.ready = true;
        return;
      }
    } catch {}

    // last resort: blob worker from the CDN copy of the asm.js build
    const res = await fetch(CDN10);
    if (!res.ok) { this.dead = true; throw new Error('engine-unavailable'); }
    const src = await res.text();
    const blobUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
    const w2 = this._mkWorker(blobUrl);
    if (!w2) { this.dead = true; throw new Error('engine-unavailable'); }
    await this._handshake(w2, 20000);
    this.worker = w2;
    this.ready = true;
  }

  _handshake(w, ms) {
    return new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('timeout')), ms);
      const onmsg = (e) => {
        if (this._line(e).includes('uciok')) {
          clearTimeout(to);
          w.removeEventListener('message', onmsg);
          w.removeEventListener('error', onerr);
          resolve();
        }
      };
      const onerr = (e) => {
        clearTimeout(to);
        w.removeEventListener('message', onmsg);
        reject(new Error('worker-error:' + (e.message || 'unknown')));
      };
      w.addEventListener('message', onmsg);
      w.addEventListener('error', onerr);
      w.postMessage('uci');
    });
  }

  _send(cmd) { if (this.worker) this.worker.postMessage(cmd); }

  newGame() { this._send('ucinewgame'); }

  /** Start loading the engine ahead of time so the first analysis begins instantly. */
  warmup() {
    this._start().catch(() => {});
    return this;
  }

  /**
   * Analyze a position (serialized through an internal queue).
   * Returns { best, cpWhite, mateWhite, pv, depth, lines } where `lines` is the
   * MultiPV list: [{ uci, cpWhite, mateWhite, pv, depth }, ...] ranked best-first.
   */
  analyze(fen, depth = 12, multipv = 1, movetime = 0) {
    const run = () => this._analyzeNow(fen, depth, multipv, movetime);
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  async _analyzeNow(fen, depth, multipv, movetime) {
    await this._start();
    this._abortFlag = false;

    const turn = fen.split(' ')[1] === 'b' ? 'b' : 'w';
    const toWhite = (raw) => (turn === 'w' ? raw : -raw);

    return new Promise((resolve, reject) => {
      const lines = new Map();   // multipv index -> latest info record
      let done = false;

      const finish = (best) => {
        if (done) return;
        done = true;
        clearTimeout(watchdog);
        this.worker.removeEventListener('message', onmsg);
        if (this._abortFlag || best === 'ABORTED') {
          const err = new Error('aborted');
          err.aborted = true;
          reject(err);
          return;
        }
        if (best === 'TERMINAL') {
          // side to move is already mated/stalemated — no bestmove will ever arrive
          resolve({
            best: null,
            cpWhite: turn === 'w' ? -12000 : 12000,
            mateWhite: 0,
            pv: [],
            depth: 0,
            lines: [],
          });
          return;
        }
        const sorted = [...lines.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, v]) => v);
        const top = lines.get(1) || null;
        resolve({
          best: best.split(' ')[0],
          cpWhite: top ? top.cpWhite : null,
          mateWhite: top ? top.mateWhite : null,
          pv: top ? top.pv : [],
          depth: top ? top.depth : 0,
          lines: sorted,
        });
      };

      const onmsg = (e) => {
        const line = this._line(e);
        if (!line) return;
        if (line.startsWith('info')) {
          if (line.includes(' string ') && !line.includes(' pv ')) return; // engine chatter
          const depthM = line.match(/\bdepth (\d+)/);
          const scoreM = line.match(/\bscore (cp|mate) (-?\d+)/);
          const pvM = line.match(/\bpv (.+)$/);
          if (depthM && scoreM && pvM) {
            const mpvM = line.match(/\bmultipv (\d+)/);
            const idx = mpvM ? +mpvM[1] : 1;
            const kind = scoreM[1];
            const raw = +scoreM[2];
            const white = toWhite(raw);
            lines.set(idx, {
              depth: +depthM[1],
              pv: pvM[1].trim().split(/\s+/),
              cpWhite: kind === 'cp' ? white : (white > 0 ? 12000 : white < 0 ? -12000 : null),
              mateWhite: kind === 'mate' ? white : null,
              uci: pvM[1].trim().split(/\s+/)[0],
            });
          } else if (scoreM && !pvM && scoreM[1] === 'mate' && +scoreM[2] === 0 && +line.match(/\bdepth (\d+)/)?.[1] === 0) {
            // terminal position: this build reports "info depth 0 score mate 0" and never
            // sends a bestmove — synthesize the result instead of waiting forever
            finish('TERMINAL');
            return;
          }
          const nps = line.match(/\bnps (\d+)/);
          if (nps) this.lastNps = +nps[1];
        } else if (line.startsWith('bestmove')) {
          finish(line.slice(9).trim());
        }
      };

      // movetime caps each search so a full game review stays fast and predictable
      const watchdog = setTimeout(() => {
        this._send('stop');
        setTimeout(() => finish('ABORTED'), 1500);
      }, movetime ? Math.max(2500, movetime * 8) : 120000);

      this.worker.addEventListener('message', onmsg);
      this._send('setoption name MultiPV value ' + Math.max(1, multipv | 0));
      this._send('position fen ' + fen);
      this._send('go depth ' + depth + (movetime ? ' movetime ' + movetime : ''));
    });
  }

  /** Abort the in-flight search; its promise rejects with an 'aborted' error. */
  abortCurrent() {
    this._abortFlag = true;
    this._send('stop');
  }
}

/* ------------------------------------------------------------------ */

/**
 * A pool of engine workers. Tasks are dispatched FIFO to whichever worker is
 * free; extra workers spin up lazily as demand appears (up to `max`), so a
 * one-off "quick eval" still costs a single worker while a full-game review
 * runs several in parallel.
 */
export class EnginePool {
  constructor(max) {
    const cores = navigator.hardwareConcurrency || 4;
    this.max = Math.max(2, Math.min(4, cores - 1));
    if (navigator.deviceMemory && navigator.deviceMemory <= 2) this.max = 2;
    if (max) this.max = Math.min(max, this.max);
    this.workers = [];   // { eng, busy }
    this.queue = [];     // { fen, depth, multipv, movetime, resolve, reject, epoch }
    this.epoch = 0;      // bumped on abort — queued tasks from the old epoch die
    this.lastNps = 0;
  }

  get size() { return this.workers.length; }

  /** Pre-spawn up to `n` workers (used when a full-game review begins). */
  grow(n) {
    const want = Math.min(this.max, Math.max(1, n | 0));
    while (this.workers.length < want) {
      const eng = new Engine();
      eng.warmup();
      this.workers.push({ eng, busy: false });
    }
    this._pump();
    return this.workers.length;
  }

  warmup() { this.grow(1); return this; }

  newGame() { for (const w of this.workers) w.eng.newGame(); }

  analyze(fen, depth = 12, multipv = 1, movetime = 0) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fen, depth, multipv, movetime, resolve, reject, epoch: this.epoch });
      this._pump();
    });
  }

  /** Abort everything in flight and drop everything queued. */
  abortAll() {
    this.epoch++;
    const q = this.queue.splice(0);
    for (const t of q) {
      const err = new Error('aborted');
      err.aborted = true;
      try { t.reject(err); } catch {}
    }
    for (const w of this.workers) w.eng.abortCurrent();
  }

  abortCurrent() { this.abortAll(); } // legacy alias

  _pump() {
    while (this.queue.length) {
      let slot = this.workers.find((w) => !w.busy);
      if (!slot) {
        if (this.workers.length >= this.max) break;
        // demand exists — spin up another worker to soak it up
        this.grow(this.workers.length + 1);
        slot = this.workers[this.workers.length - 1];
      }
      const t = this.queue.shift();
      if (t.epoch !== this.epoch) {
        const err = new Error('aborted');
        err.aborted = true;
        try { t.reject(err); } catch {}
        continue;
      }
      slot.busy = true;
      slot.eng.analyze(t.fen, t.depth, t.multipv, t.movetime)
        .then((r) => {
          this.lastNps = slot.eng.lastNps || this.lastNps;
          t.resolve(r);
        })
        .catch((e) => t.reject(e))
        .finally(() => { slot.busy = false; this._pump(); });
    }
  }
}

export const engine = new EnginePool();
