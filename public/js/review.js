// review.js — the game review screen controller

import { Board } from './board.js';
import { engine } from './engine.js';
import { sound } from './sound.js';
import {
  parseFen, winPct, formatEval, formatClock, timeClassLabel, fmtDate,
  CLS_META, VAL, PIECE_GLYPHS, clsBadgeGlyph, attacksFrom, FILES,
} from './util.js';
import {
  classifyPly, classifyAll, summarize, uciToMove, evalWh, detectTricky,
} from './analysis.js';

import {
  greeting as coachGreeting, setCoachId, getCoachId, getPersona, COACHES, voiceParams, pickLine,
} from './coaches.js';
import { comment as coachComment, summary as coachSummary } from './coachbrain.js';
import { NNCoach } from './nncoach.js';
import { OpponentModel } from './opponent.js';
import { hype } from './hype.js';
import * as voice from './voice.js';

const $ = (id) => document.getElementById(id);
const PIMG = (color, type) => `pieces/${color}${type.toUpperCase()}.svg`;
const PIECE_NAME = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

const FLAG_ARROW = {
  inaccuracy: 'rgba(214,181,66,0.92)',
  mistake: 'rgba(224,135,56,0.92)',
  miss: 'rgba(224,82,82,0.92)',
  blunder: 'rgba(224,82,82,0.95)',
};
const TOP_ARROW_COLORS = [
  'rgba(67,192,117,0.9)',
  'rgba(79,156,240,0.78)',
  'rgba(150,160,175,0.62)',
];
const FOCUS_ARROW = 'rgba(226,169,64,0.95)';

/* analysis profiles: movetime caps keep a full-game review fast and predictable */
const ANALYSIS_PROFILES = {
  8:  { label: 'Fast',     depth: 13, movetime: 90,  multipv: 2, deepen: 10 },
  12: { label: 'Standard', depth: 15, movetime: 220, multipv: 3, deepen: 18 },
  16: { label: 'Deep',     depth: 19, movetime: 700, multipv: 4, deepen: 28 },
};

/* SVG icons swapped into the play/pause button */
const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';

/* how many plies a single jump may animate across (bigger jumps snap) */
const SEQ_MAX = 12;

export class ReviewController {
  constructor(game, style) {
    this.game = game;
    this.style = style || null;   // learned from the player's own history
    this.ply = 0;
    this.autoplay = null;
    this.running = false;
    this.cls = new Array(game.moves.length).fill(null);
    this.summary = null;
    this.exploreChess = null;
    this.exploreLine = [];
    this.exploreEval = null;
    this.exploreUserColor = 'w';
    this.autoReply = localStorage.getItem('cr-autoreply') !== '0';
    this.coach = localStorage.getItem('cr-coach') !== '0';
    this.showTopArrows = false;
    this.focusedLine = null;
    this._exploreToken = 0;
    this._destroyed = false;
    this._exploreBefore = null;
    this._lastUserUci = null;
    this._boardPly = 0;      // ply the board is physically showing
    this._animTimers = [];   // pending multi-ply jump timers
    this._pbBars = null;

    this.board = new Board($('boardWrap'), {
      onTryMove: (from, to) => this._tryExploreMove(from, to),
      getLegalTargets: (sq) => this._legalTargets(sq),
      getPieceInfo: (sq) => this._pieceInfo(sq),
      onSelect: (info) => this._onPieceSelected(info),
      onIllegalMove: (from, to) => this._explainIllegal(from, to),
    });

    this.orientation = game.userColor || 'w';
    this.nn = null;            // reasoning net, built after analysis
    this.oppModel = null;      // opponent model, built after analysis
    this._wireUi();
    this._renderHead();
    this._renderMoveList();
    this._renderGraph();
    this._renderEnginePanel();
    this.setPly(0, { force: true });
  }

  destroy() {
    this._destroyed = true;
    this._exploreToken++;
    this._stopAutoplay();
    this._clearAnimTimers();
    this.board.ro.disconnect();
    $('boardWrap').innerHTML = '';
    this._unwireUi?.();
    document.removeEventListener('keydown', this._keyHandler);
    if (this._coachMenuDismiss) document.removeEventListener('pointerdown', this._coachMenuDismiss);
  }

  /* ---------------- static UI ---------------- */

  _renderHead() {
    const g = this.game;
    const p = $('reviewPlayers');
    p.innerHTML = '';
    const chip = (color, pl) => {
      const c = document.createElement('span');
      c.className = 'rp-chip ' + (color === 'w' ? 'white' : 'black');
      const dot = document.createElement('i');
      dot.className = 'rp-dot';
      c.appendChild(dot);
      const nm = document.createElement('span');
      nm.className = 'rp-name';
      nm.textContent = pl.name;
      c.appendChild(nm);
      if (pl.elo) {
        const r = document.createElement('b');
        r.className = 'rp-elo';
        r.textContent = pl.elo;
        c.appendChild(r);
      }
      if (g.userColor === color) {
        const you = document.createElement('span');
        you.className = 'rp-you';
        you.textContent = 'you';
        c.appendChild(you);
      }
      return c;
    };
    p.append(chip('w', g.white));
    const vs = document.createElement('span');
    vs.className = 'vs'; vs.textContent = 'vs';
    p.appendChild(vs);
    p.append(chip('b', g.black));

    const bits = [];
    if (g.timeClass) bits.push(timeClassLabel(g.timeClass));
    if (g.rated === false) bits.push('casual');
    if (g.headers.Opening) bits.push(g.headers.Opening);
    if (g.termination) {
      const t = g.termination.toLowerCase();
      if (t !== 'normal' && !t.startsWith('normal ')) {
        bits.push('ended by ' + (t.includes('checkmate') ? 'checkmate' : t.includes('resign') ? 'resignation' : t));
      }
    }
    if (g.endTime) bits.push(fmtDate(g.endTime));
    if (g.result && g.result !== '*') bits.push(g.result);
    $('reviewSub').textContent = bits.join(' · ');
  }

  _wireUi() {
    const on = (id, ev, fn) => $(id)?.addEventListener(ev, fn);
    this._handlers = [
      ['btnFirst', 'click', () => this.setPly(0)],
      ['btnPrev', 'click', () => this.setPly(this.ply - 1)],
      ['btnNext', 'click', () => this.setPly(this.ply + 1, { coach: true })],
      ['btnLast', 'click', () => this.setPly(this.game.moves.length)],
      ['btnPlay', 'click', () => this._toggleAutoplay()],
      ['btnFlip', 'click', () => this._flip()],
      ['btnAnalyze', 'click', () => this._startAnalysis()],
      ['btnCancelAnalysis', 'click', () => this._cancelAnalysis()],
      ['btnTakeback', 'click', () => this._takeback()],
      ['chkExplore', 'change', (e) => this._toggleExplore(e.target.checked)],
      ['chkAutoReply', 'change', (e) => {
        this.autoReply = e.target.checked;
        localStorage.setItem('cr-autoreply', this.autoReply ? '1' : '0');
        this._renderEnginePanel();
      }],
      ['chkCoach', 'change', (e) => {
        this.coach = e.target.checked;
        localStorage.setItem('cr-coach', this.coach ? '1' : '0');
        if (this.coach) this._coachSay(coachGreeting(this.game, this.oppModel));
        else { voice.stopSpeaking(); }
      }],
      ['chkSound', 'change', (e) => {
        sound.set(e.target.checked);
        if (sound.enabled) sound.move();
      }],
      ['chkHype', 'change', (e) => hype.set(e.target.checked)],
      ['chkTopArrows', 'change', (e) => { this.showTopArrows = e.target.checked; this._updateBestArrow(); }],
    ];
    for (const [id, ev, fn] of this._handlers) on(id, ev, fn);

    const chkAuto = $('chkAutoReply');
    if (chkAuto) chkAuto.checked = this.autoReply;
    const chkCoach = $('chkCoach');
    if (chkCoach) chkCoach.checked = this.coach;
    const chkSound = $('chkSound');
    if (chkSound) chkSound.checked = sound.enabled;
    const chkHype = $('chkHype');
    if (chkHype) chkHype.checked = hype.enabled;
    try { if ('speechSynthesis' in window) window.speechSynthesis.getVoices(); } catch {}
    voice.onVoicesReady(() => {}); // warm the voice list + picker

    this._keyHandler = (e) => this._key(e);
    document.addEventListener('keydown', this._keyHandler);

    // graph interactions
    const svg = $('evalGraph');
    svg.addEventListener('click', (e) => this._graphClick(e));
    svg.addEventListener('pointermove', (e) => this._graphHover(e));
    svg.addEventListener('pointerleave', () => { $('graphTooltip').hidden = true; });

    const depthSel = $('depthSelect');
    const saved = localStorage.getItem('cr-depth');
    if (saved && [...depthSel.options].some(o => o.value === saved)) depthSel.value = saved;
    depthSel.addEventListener('change', () => localStorage.setItem('cr-depth', depthSel.value));

    // coach picker — swap personalities any time
    this._buildCoachMenu();
    this._paintCoachBarChrome();
  }

  _buildCoachMenu() {
    const btn = $('coachPickerBtn');
    const menu = $('coachMenu');
    if (!btn || !menu) return;
    menu.innerHTML = '';
    for (const c of COACHES) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'coach-menu-row' + (c.id === getCoachId() ? ' cur' : '');
      row.setAttribute('role', 'menuitemradio');
      row.setAttribute('aria-checked', c.id === getCoachId() ? 'true' : 'false');
      const av = document.createElement('span');
      av.className = 'coach-menu-av';
      av.textContent = c.initials;
      av.style.background = `linear-gradient(135deg, ${c.colors[0]}, ${c.colors[1]})`;
      const info = document.createElement('span');
      info.className = 'coach-menu-info';
      const nm = document.createElement('span');
      nm.className = 'coach-menu-name';
      nm.textContent = c.name;
      const hd = document.createElement('span');
      hd.className = 'coach-menu-handle';
      hd.textContent = c.handle;
      const tg = document.createElement('span');
      tg.className = 'coach-menu-tagline';
      tg.textContent = c.tagline;
      info.append(nm, hd, tg);
      row.append(av, info);
      row.addEventListener('click', () => {
        if (getCoachId() === c.id) { this._closeCoachMenu(); return; }
        setCoachId(c.id);
        this._closeCoachMenu();
        this._buildCoachMenu();
        this._paintCoachBarChrome();
        if (this.coach) this._coachSay(coachGreeting(this.game, this.oppModel));
      });
      menu.appendChild(row);
    }
    menu.appendChild(this._buildVoiceSection());
    const note = document.createElement('p');
    note.className = 'coach-menu-note';
    note.textContent = 'Impressions done in your browser — not the real people, not their audio.';
    menu.appendChild(note);

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = !menu.hidden;
      this._closeCoachMenu();
      if (!wasOpen) {
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
      }
    });
    this._coachMenuDismiss = (e) => {
      if (menu.hidden) return;
      const picker = $('coachPicker');
      if (picker && picker.contains(e.target)) return;
      this._closeCoachMenu();
    };
    document.addEventListener('pointerdown', this._coachMenuDismiss);
  }

  /* the voice panel inside the coach menu: voice list, preview, and the
   * ElevenLabs BYOK toggle */
  _buildVoiceSection() {
    const wrap = document.createElement('div');
    wrap.className = 'voice-section';
    const head = document.createElement('p');
    head.className = 'voice-head';
    head.textContent = 'Voice';
    wrap.appendChild(head);

    const row = document.createElement('div');
    row.className = 'voice-row';

    // voice dropdown (browser voices, best first)
    const sel = document.createElement('select');
    sel.className = 'voice-select';
    sel.title = 'Which voice this coach uses';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = 'Auto (best available)';
    sel.appendChild(auto);
    row.appendChild(sel);

    // preview button
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'btn btn-ghost btn-xs voice-preview';
    prev.textContent = '▶';
    prev.title = 'Preview this coach\'s voice';
    row.appendChild(prev);
    wrap.appendChild(row);

    const fill = () => {
      const vs = voice.availableVoices();
      const cur = getCoachId();
      const assigned = voice.getCoachVoice(cur)?.name || '';
      while (sel.options.length > 1) sel.remove(1);
      for (const v of vs) {
        const o = document.createElement('option');
        o.value = v.name;
        o.textContent = `${v.name} (${v.lang})`;
        sel.appendChild(o);
      }
      sel.value = assigned && [...sel.options].some(o => o.value === assigned) ? assigned : '';
      const vp = voiceParams();
      prev.onclick = (e) => {
        e.stopPropagation();
        const p = getPersona();
        voice.preview(sel.value || undefined, p.greeting(this.game, this.oppModel), vp.rate, vp.pitch);
      };
    };
    fill();
    voice.onVoicesReady(fill);
    sel.addEventListener('change', () => voice.setCoachVoice(getCoachId(), sel.value));
    sel.addEventListener('click', (e) => e.stopPropagation());

    // ElevenLabs BYOK
    const elRow = document.createElement('div');
    elRow.className = 'voice-el';
    const elBtn = document.createElement('button');
    elBtn.type = 'button';
    elBtn.className = 'btn btn-ghost btn-xs voice-el-btn';
    const paintElBtn = () => {
      elBtn.textContent = voice.elMode() ? 'ElevenLabs: on' : 'ElevenLabs: off';
      elBtn.title = 'Use your own ElevenLabs key & voices (stored only in this browser)';
      elBtn.classList.toggle('on', voice.elMode());
    };
    paintElBtn();
    elBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (voice.elMode()) {
        voice.elSetMode('browser');
        paintElBtn();
        return;
      }
      const k = voice.elKey();
      const asked = prompt(
        'ElevenLabs API key (stays in this browser, only ever sent to elevenlabs.io):',
        k || ''
      );
      if (asked == null) return;
      voice.elSetKey(asked.trim());
      if (!voice.elKey()) { voice.elSetMode('browser'); paintElBtn(); return; }
      const voices = await voice.elFetchVoices();
      if (!voices.length) {
        alert('That key did not work or has no voices. Check it and try again.');
        voice.elSetMode('browser');
      } else {
        voice.elSetMode('eleven');
        // default each coach to a distinct ElevenLabs voice if unassigned
        const ids = voices.map(v => v.id);
        COACHES.forEach((c, i) => {
          if (!voice.getCoachElVoice(c.id)) voice.setCoachElVoice(c.id, ids[i % ids.length]);
        });
      }
      elBtn.classList.toggle('on', voice.elMode());
      paintElBtn();
    });
    elRow.appendChild(elBtn);

    const elHint = document.createElement('span');
    elHint.className = 'voice-el-hint';
    elHint.textContent = 'own key, own voices';
    elRow.appendChild(elHint);
    wrap.appendChild(elRow);

    return wrap;
  }

  _closeCoachMenu() {
    const menu = $('coachMenu');
    const btn = $('coachPickerBtn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  _paintCoachBarChrome() {
    const p = getPersona();
    const grad = `linear-gradient(135deg, ${p.colors[0]}, ${p.colors[1]})`;
    const av = $('coachAv');
    if (av) { av.textContent = p.initials; av.style.background = grad; }
    const nm = $('coachName');
    if (nm) nm.textContent = p.name + ': ';
    const cur = $('coachAvatarCur');
    if (cur) { cur.textContent = p.initials; cur.style.background = grad; }
    const cn = $('coachPickerName');
    if (cn) cn.textContent = p.name.split(' ')[0];
  }

  _unwireUi() {
    for (const [id, ev, fn] of this._handlers) $(id)?.removeEventListener(ev, fn);
  }

  _key(e) {
    if (document.body.dataset.screen !== 'review') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
    switch (e.key) {
      case 'ArrowLeft': this.setPly(this.ply - 1); e.preventDefault(); break;
      case 'ArrowRight': this.setPly(this.ply + 1, { coach: true }); e.preventDefault(); break;
      case 'Home': this.setPly(0); e.preventDefault(); break;
      case 'End': this.setPly(this.game.moves.length); e.preventDefault(); break;
      case 'f': case 'F': this._flip(); break;
      case 'e': case 'E': {
        const chk = $('chkExplore');
        chk.checked = !chk.checked;
        this._toggleExplore(chk.checked);
        break;
      }
      case ' ': this._toggleAutoplay(); e.preventDefault(); break;
    }
  }

  /* ---------------- navigation ---------------- */

  setPly(n, opts = {}) {
    const N = this.game.moves.length;
    n = Math.max(0, Math.min(N, n));
    if (n === this.ply && !opts.force) return;
    const prev = this.ply;
    this.ply = n;

    // reset exploration + line focus when moving around
    let exploreReset = false;
    if (this.exploreChess && (n !== prev || opts.force)) { this._resetExplore(n); exploreReset = true; }
    if (this.focusedLine && (n !== prev || opts.force)) this.focusedLine = null;

    if (!exploreReset) this._syncBoard(prev, n, opts);

    const m = n > 0 ? this.game.moves[n - 1] : null;
    this.board.setLastMove(m ? { from: m.from, to: m.to } : null);
    this.board.setCheckSquare(this.game.positions[n].checkSquare);

    // chess.com-style classification badge on the destination square
    const c = m ? this.cls[n - 1] : null;
    if (m && c && c.cls !== 'none' && c.cls !== 'good') {
      this.board.setClassBadge(m.to, {
        glyph: clsBadgeGlyph(c.cls),
        color: CLS_META[c.cls].color,
        fg: CLS_META[c.cls].fg || '#fff',
      });
    } else {
      this.board.setClassBadge(null);
    }

    this._updateBestArrow();
    this._updateEvalBar();
    this._renderPlayerBars();
    this._updateMoveListCursor();
    this._renderEnginePanel();
    this._updateGraphCursor();
    if (n === N) this._stopAutoplay();

    if (opts.coach && n > 0) {
      const line = this._coachForPly(n - 1);
      if (line) this._coachSay(line, { hyped: this._isHypeMove(n - 1) });
      this._hypeFor(n - 1);
    }
  }

  /** does this move deserve the loud voice + crowd? (net's call) */
  _isHypeMove(j) {
    const ctx = this.nn ? this.nn.at(j) : null;
    if (!ctx) return false;
    if (ctx.excitement < 0.6) return false;
    const c = this.cls[j];
    return !!c && ['brilliant', 'great', 'best'].includes(c.cls);
  }

  /* ---------------- animated navigation (forward AND backward) ---------------- */

  _clearAnimTimers() {
    for (const t of this._animTimers) clearTimeout(t);
    this._animTimers = [];
    this.board.setChainFast(false);
  }

  /** bring the board from `prev` to `n`, animating in either direction */
  _syncBoard(prev, n, opts = {}) {
    const moves = this.game.moves;
    const pos = this.game.positions;
    this._clearAnimTimers();

    // a previous animated jump was cut short? snap back to a true state first
    if (this._boardPly !== prev) {
      this.board.setPosition(pos[prev].fen);
      this._boardPly = prev;
    }

    if (n === prev && !opts.force) return;

    // single step forward — full-speed move animation
    if (n === prev + 1 && moves[n - 1]) {
      const mv = moves[n - 1];
      if (mv.captured) sound.capture(); else sound.move();
      this.board.applyMove(mv, pos[n].fen);
      this._boardPly = n;
      return;
    }

    // single step back — the move un-happens: piece slides home,
    // captured piece reappears, promotion turns back into a pawn
    if (n === prev - 1 && moves[prev - 1]) {
      const mv = moves[prev - 1];
      if (mv.captured) sound.capture(); else sound.move();
      this.board.undoMove(mv, pos[n].fen);
      this._boardPly = n;
      return;
    }

    const step = n - prev;
    if ((step > 0 && step <= SEQ_MAX) || (step < 0 && -step <= SEQ_MAX)) {
      this._chainMoves(prev, n);
    } else {
      this.board.setPosition(pos[n].fen);
      this._boardPly = n;
    }
  }

  /** rapid animated cascade across several plies (either direction) */
  _chainMoves(prev, n) {
    const moves = this.game.moves;
    const pos = this.game.positions;
    const count = Math.abs(n - prev);
    const gap = Math.max(55, 150 - count * 8);
    this.board.setChainFast(true);
    for (let k = 1; k <= count; k++) {
      const t = setTimeout(() => {
        this._animTimers = this._animTimers.filter(x => x !== t);
        if (n > prev) {
          const idx = prev + k - 1;
          this.board.applyMove(moves[idx], pos[prev + k].fen);
          this._boardPly = prev + k;
        } else {
          const idx = prev - k;
          this.board.undoMove(moves[idx], pos[idx].fen);
          this._boardPly = idx;
        }
        if (k === count) this._renderPlayerBars();
        if (!this._animTimers.length) this.board.setChainFast(false);
      }, k * gap);
      this._animTimers.push(t);
    }
  }

  _flip() {
    this.orientation = this.orientation === 'w' ? 'b' : 'w';
    this.board.setOrientation(this.orientation);
    this._renderPlayerBars();
  }

  _toggleAutoplay() {
    if (this.autoplay) {
      this._stopAutoplay();
    } else {
      if (this.ply >= this.game.moves.length) this.setPly(0);
      this.autoplay = setInterval(() => {
        if (this.ply >= this.game.moves.length) { this._stopAutoplay(); return; }
        this.setPly(this.ply + 1);
      }, 620);
      $('btnPlay').innerHTML = PAUSE_SVG;
      this.setPly(this.ply + 1);
    }
  }

  _stopAutoplay() {
    clearInterval(this.autoplay);
    this.autoplay = null;
    $('btnPlay').innerHTML = PLAY_SVG;
  }

  /* ---------------- eval bar / clocks ---------------- */

  _updateEvalBar() {
    const ev = this.game.evals[this.ply];
    const bar = $('evalBarWhite');
    const num = $('evalNum');
    if (!ev || ev.cpWhite === null || ev.cpWhite === undefined) {
      bar.style.height = '50%';
      num.textContent = '–';
      num.className = 'evalbar-num';
      return;
    }
    const wh = winPct(ev.cpWhite);
    bar.style.height = wh.toFixed(1) + '%';
    num.textContent = formatEval(ev.cpWhite, ev.mateWhite);
    num.className = 'evalbar-num ' + (ev.cpWhite > 40 ? 'white-adv' : ev.cpWhite < -40 ? 'black-adv' : '');
  }

  /* ---------------- player bars (strips above & below the board) ---------------- */

  _buildPlayerBar(color) {
    const g = this.game;
    const pl = color === 'w' ? g.white : g.black;
    const root = document.createElement('div');
    root.className = 'pbar ' + (color === 'w' ? 'white' : 'black');

    const av = document.createElement('span');
    av.className = 'pb-av';
    if (pl.avatar) {
      const img = document.createElement('img');
      img.alt = '';
      img.onerror = () => {
        img.onerror = () => { img.remove(); av.textContent = (pl.name || '?').slice(0, 1).toUpperCase(); };
        img.src = 'https://images.weserv.nl/?url=' + encodeURIComponent(pl.avatar.replace(/^https?:\/\//, ''));
      };
      img.src = pl.avatar;
      av.appendChild(img);
    } else {
      av.textContent = (pl.name || '?').slice(0, 1).toUpperCase();
    }
    root.appendChild(av);

    const name = document.createElement('span');
    name.className = 'pb-name';
    name.textContent = pl.name;
    if (g.userColor === color) name.classList.add('pb-you');
    root.appendChild(name);

    if (pl.elo) {
      const elo = document.createElement('span');
      elo.className = 'pb-elo';
      elo.textContent = pl.elo;
      root.appendChild(elo);
    }

    const spacer = document.createElement('span');
    spacer.className = 'pb-spacer';
    root.appendChild(spacer);

    const caps = document.createElement('span');
    caps.className = 'pb-caps';
    root.appendChild(caps);

    const plus = document.createElement('span');
    plus.className = 'pb-plus';
    plus.hidden = true;
    root.appendChild(plus);

    const clock = document.createElement('span');
    clock.className = 'pb-clock';
    root.appendChild(clock);

    return { root, color, caps, plus, clock };
  }

  _renderPlayerBars() {
    const g = this.game;
    const bottomColor = this.orientation;
    const topColor = bottomColor === 'w' ? 'b' : 'w';
    if (!this._pbBars || this._pbBars.bottomColor !== bottomColor || this._pbBars.game !== g) {
      const topBox = $('pbarTop'), bottomBox = $('pbarBottom');
      if (!topBox || !bottomBox) return;
      const top = this._buildPlayerBar(topColor);
      const bottom = this._buildPlayerBar(bottomColor);
      topBox.innerHTML = '';
      bottomBox.innerHTML = '';
      topBox.appendChild(top.root);
      bottomBox.appendChild(bottom.root);
      this._pbBars = { game: g, top, bottom, bottomColor };
    }
    this._updatePlayerBarDyn();
  }

  _updatePlayerBarDyn() {
    const g = this.game;
    if (!this._pbBars) return;
    const hasClocks = g.clocks && g.clocks.some(c => c !== null);

    // captured material per side, read off the live board map
    const INIT = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const VALS = { p: 1, n: 3, b: 3, r: 5, q: 9 };
    const cnt = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
    const map = this.board.boardMap || {};
    for (const sq in map) {
      const p = map[sq];
      if (p && cnt[p.color] && (p.type in cnt[p.color])) cnt[p.color][p.type]++;
    }
    const lost = { w: {}, b: {} };
    for (const c of ['w', 'b']) for (const t of ['p', 'n', 'b', 'r', 'q']) {
      lost[c][t] = Math.max(0, INIT[t] - cnt[c][t]);
    }
    const valOf = (side) => ['p', 'n', 'b', 'r', 'q'].reduce((a, t) => a + VALS[t] * lost[side][t], 0);
    const capturedByW = valOf('b');   // white took black's pieces
    const capturedByB = valOf('w');

    const clockFor = (color) => {
      for (let i = this.ply - 1; i >= 0; i--) {
        if (g.moves[i].color === color && g.clocks[i] !== null && g.clocks[i] !== undefined) return g.clocks[i];
      }
      if (g.timeControl && /^\d+(\+\d+)?$/.test(g.timeControl)) return +g.timeControl.split('+')[0];
      return null;
    };
    const turn = g.positions[this.ply].turn;

    for (const bar of [this._pbBars.top, this._pbBars.bottom]) {
      const color = bar.color;
      // what this player captured = the opponent's missing pieces
      const taken = color === 'w' ? lost.b : lost.w;
      bar.caps.innerHTML = '';
      for (const t of ['p', 'n', 'b', 'r', 'q']) {
        for (let i = 0; i < taken[t]; i++) {
          const img = document.createElement('img');
          img.src = PIMG(color === 'w' ? 'b' : 'w', t);
          img.alt = '';
          img.className = 'pb-cap';
          bar.caps.appendChild(img);
        }
      }
      const mine = color === 'w' ? capturedByW : capturedByB;
      const theirs = color === 'w' ? capturedByB : capturedByW;
      bar.plus.hidden = !(mine > theirs);
      bar.plus.textContent = '+' + (mine - theirs);
      if (hasClocks) {
        bar.clock.hidden = false;
        const v = clockFor(color);
        bar.clock.textContent = v === null ? '\u2013:\u2013\u2013' : formatClock(v);
        bar.clock.classList.toggle('active', !!(this.ply < g.moves.length && turn === color));
      } else {
        bar.clock.hidden = true;
      }
    }
  }

  /* ---------------- move list ---------------- */

  _renderMoveList() {
    const list = $('moveList');
    list.innerHTML = '';

    const legend = document.createElement('div');
    legend.className = 'move-legend';
    list.parentNode.querySelector('.move-legend')?.remove();
    const items = [
      ['brilliant', '!!', 'brilliant'],
      ['great', '!', 'great'],
      ['best', '★', 'best'],
      ['tricky', '¿', 'tricky'],
      ['inaccuracy', '?!', 'inaccuracy'],
      ['mistake', '?', 'mistake'],
      ['miss', '✕', 'miss'],
      ['blunder', '??', 'blunder'],
      ['mate', '#', 'mate'],
    ];
    for (const [key, icon, label] of items) {
      const b = document.createElement('b');
      b.className = 'legend-glyph lg-' + key;
      b.style.color = CLS_META[key].color;
      b.textContent = icon;
      b.title = CLS_META[key].label + (CLS_META[key].desc ? ': ' + CLS_META[key].desc : '');
      const s = document.createElement('span');
      s.textContent = label;
      legend.append(b, s);
    }
    legend.style.display = 'flex';
    list.parentNode.insertBefore(legend, list);

    const N = this.game.moves.length;
    for (let i = 0; i < N; i += 2) {
      const no = document.createElement('div');
      no.className = 'ml-no';
      no.textContent = (i / 2 + 1) + '.';
      list.appendChild(no);
      for (const j of [i, i + 1]) {
        if (j < N) list.appendChild(this._mvCell(j));
        else { const d = document.createElement('div'); list.appendChild(d); }
      }
    }
  }

  _mvCell(j) {
    const cell = document.createElement('div');
    cell.className = 'mv cls-none';
    cell.dataset.ply = j;
    const mv = this.game.moves[j];

    // chess.com-style: circular badge colored by classification, showing the
    // piece that moved (or !! / # / ¿ / ✕ for special classes)
    const badge = document.createElement('span');
    badge.className = 'mv-badge';
    cell.appendChild(badge);

    const icon = document.createElement('span');
    icon.className = 'mv-icon';
    icon.textContent = PIECE_GLYPHS[mv.piece] || '';
    icon.title = 'Piece moved: ' + mv.piece;
    cell.appendChild(icon);

    const san = document.createElement('span');
    san.className = 'mv-san';
    san.textContent = mv.san;
    cell.appendChild(san);
    cell.addEventListener('click', (e) => { e.stopPropagation(); this.setPly(j + 1, { coach: true }); });
    return cell;
  }

  _updateMoveCell(j) {
    const cell = $('moveList').querySelector(`[data-ply="${j}"]`);
    if (!cell) return;
    const c = this.cls[j];
    const mv = this.game.moves[j];
    cell.className = 'mv' + (c ? ' cls-' + c.cls : ' cls-none');
    const badge = cell.querySelector('.mv-badge');
    if (c && c.cls !== 'none' && c.cls !== 'good' && c.cls !== 'excellent') {
      const meta = CLS_META[c.cls];
      badge.style.display = 'grid';
      badge.textContent = clsBadgeGlyph(c.cls);
      badge.style.background = meta.color;
      badge.style.color = meta.fg || '#fff';
      badge.style.fontSize = badge.textContent.length > 1 ? '7px' : '10px';
      const tagHint = c.tags.length ? ' · ' + c.tags.join(', ') : '';
      cell.title = `${meta.label}${tagHint ? tagHint : ''}: ${meta.desc || ''}`;
    } else {
      badge.style.display = 'none';
      badge.textContent = '';
      cell.title = mv.san;
    }
  }

  _updateMoveListCursor() {
    const list = $('moveList');
    const prevCur = list.querySelector('.mv-cur');
    if (prevCur) prevCur.classList.remove('mv-cur');
    const j = this.ply - 1;
    if (j >= 0) {
      const cell = list.querySelector(`[data-ply="${j}"]`);
      if (cell) {
        cell.classList.add('mv-cur');
        // scroll only the move list itself — never the page
        const target = cell.offsetTop - (list.clientHeight - cell.offsetHeight) / 2;
        list.scrollTop = Math.max(0, target);
      }
    }
  }

  /* ---------------- graph ---------------- */

  _renderGraph() {
    const svg = $('evalGraph');
    svg.setAttribute('viewBox', '0 0 1000 100');
    svg.innerHTML = `
      <line x1="0" y1="50" x2="1000" y2="50" stroke="#2b3542" stroke-width="1"/>
      <path id="gWhite" fill="rgba(244,238,222,0.16)" stroke="none"/>
      <path id="gCurve" fill="none" stroke="#81b64c" stroke-width="1.6" stroke-linejoin="round"/>
      <path id="gBlack" fill="rgba(12,10,8,0.35)" stroke="none"/>
      <g id="gMarks"></g>
      <line id="gCursor" x1="0" y1="0" x2="0" y2="100" stroke="#81b64c" stroke-width="1.4" opacity="0.9"/>
    `;
    this._redrawGraph();
  }

  _graphPoints() {
    const N = this.game.moves.length;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const ev = this.game.evals[i];
      const wh = ev && ev.cpWhite !== null && ev.cpWhite !== undefined ? winPct(ev.cpWhite) : null;
      pts.push(wh);
    }
    return pts;
  }

  _redrawGraph() {
    const N = this.game.moves.length || 1;
    const pts = this._graphPoints();
    const X = (i) => (i / N) * 1000;
    const Y = (wh) => 100 - wh;

    let curve = 'M0,50';
    const up = ['M0,50'];
    const down = ['M0,50'];
    let lastKnown = 50;
    for (let i = 0; i <= N; i++) {
      const wh = pts[i];
      if (wh === null) { continue; }
      lastKnown = wh;
      const x = X(i).toFixed(1);
      curve += ` L${x},${Y(wh).toFixed(1)}`;
      up.push(` L${x},${Math.min(50, Y(wh)).toFixed(1)}`);
      down.push(` L${x},${Math.max(50, Y(wh)).toFixed(1)}`);
    }
    curve += ` L1000,${Y(lastKnown).toFixed(1)} L1000,50`;
    up.push(' L1000,50 Z');
    down.push(' L1000,50 Z');

    $('gCurve').setAttribute('d', curve);
    $('gWhite').setAttribute('d', up.join(''));
    $('gBlack').setAttribute('d', down.join(''));

    // markers for flagged moves
    const MARK_COLORS = {
      blunder: 'rgba(224,82,82,0.55)',
      mistake: 'rgba(224,135,56,0.45)',
      inaccuracy: 'rgba(214,181,66,0.35)',
      miss: 'rgba(239,95,95,0.5)',
      brilliant: 'rgba(39,192,238,0.6)',
      great: 'rgba(79,156,240,0.5)',
      tricky: 'rgba(181,124,232,0.55)',
      mate: 'rgba(240,182,74,0.65)',
    };
    const marks = $('gMarks');
    let mh = '';
    for (let j = 0; j < this.cls.length; j++) {
      const c = this.cls[j];
      if (!c) continue;
      const color = MARK_COLORS[c.cls];
      if (color) {
        const x = X(j + 1).toFixed(1);
        mh += `<line x1="${x}" y1="0" x2="${x}" y2="100" stroke="${color}" stroke-width="4"/>`;
      }
    }
    marks.innerHTML = mh;
    this._updateGraphCursor();
    const hasData = this.game.evals.some(e => e && e.cpWhite !== null && e.cpWhite !== undefined);
    $('graphEmpty').hidden = hasData;
    const cap = $('graphCaption');
    cap.textContent = hasData ? '· click to jump' : '';
  }

  _updateGraphCursor() {
    const N = this.game.moves.length || 1;
    const cur = $('gCursor');
    if (cur) cur.setAttribute('x1', ((this.ply / N) * 1000).toFixed(1));
    if (cur) cur.setAttribute('x2', ((this.ply / N) * 1000).toFixed(1));
  }

  _graphPlyFromEvent(e) {
    const svg = $('evalGraph');
    const r = svg.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const N = this.game.moves.length;
    return Math.round(Math.max(0, Math.min(1, x)) * N);
  }

  _graphClick(e) {
    this.setPly(this._graphPlyFromEvent(e), { coach: true });
  }

  _graphHover(e) {
    const N = this.game.moves.length;
    if (!N || !this.game.evals.some(ev => ev)) { $('graphTooltip').hidden = true; return; }
    const ply = this._graphPlyFromEvent(e);
    const tip = $('graphTooltip');
    const ev = this.game.evals[ply];
    if (!ev) { tip.hidden = true; return; }
    const mv = ply > 0 ? `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '…'} ${this.game.moves[ply - 1].san}` : 'start';
    const c = ply > 0 ? this.cls[ply - 1] : null;
    const evText = (ev.cpWhite === null || ev.cpWhite === undefined) ? '–' : formatEval(ev.cpWhite, ev.mateWhite);
    tip.textContent = `${mv}  ${evText}${c && c.cls !== 'none' && c.cls !== 'good' ? '  ' + CLS_META[c.cls].label.toLowerCase() : ''}`;
    const svg = $('evalGraph');
    const r = svg.getBoundingClientRect();
    tip.style.left = ((ply / N) * r.width) + 'px';
    tip.style.top = (100 - winPct(ev.cpWhite || 0)) / 100 * r.height + 'px';
    tip.hidden = false;
  }

  /* ---------------- engine panel ---------------- */

  _pvToSan(fen, pv, limit = 10) {
    try {
      const c = new window.Chess();
      c.load(fen);
      const sans = [];
      for (const uci of pv.slice(0, limit)) {
        const { from, to, promo } = uciToMove(uci);
        const m = c.move({ from, to, promotion: promo || 'q' });
        if (!m) break;
        sans.push(m.san);
      }
      return sans.join(' ');
    } catch { return pv.slice(0, limit).join(' '); }
  }

  _updateBestArrow() {
    this.board.clearBest();
    const g = this.game;

    // focused top-move (user clicked a row) — draw its arrow in gold
    if (this.focusedLine && this.focusedLine.uci) {
      const { from, to } = uciToMove(this.focusedLine.uci);
      this.board.setBest(from, to, FOCUS_ARROW, 0.14);
      return;
    }

    const j = this.ply - 1;
    if (j >= 0) {
      const c = this.cls[j];
      const flagged = c && FLAG_ARROW[c.cls];
      if (flagged && c.bestUci && c.bestUci !== g.moves[j].uci) {
        const { from, to } = uciToMove(c.bestUci);
        this.board.setBest(from, to, FLAG_ARROW[c.cls], c.cls === 'blunder' ? 0.14 : 0.115);
        return;
      }
    }

    // otherwise: engine's best move for the CURRENT position (+ optional 2nd/3rd)
    const pos = g.positions[this.ply];
    const evHere = g.evals[this.ply];
    if (!pos.over && evHere && Array.isArray(evHere.lines) && evHere.lines.length) {
      const l0 = evHere.lines[0];
      if (l0 && l0.uci) {
        const { from, to } = uciToMove(l0.uci);
        this.board.setBest(from, to, TOP_ARROW_COLORS[0], 0.115);
      }
      if (this.showTopArrows) {
        evHere.lines.slice(1, 3).forEach((l, i) => {
          if (l && l.uci) {
            const { from, to } = uciToMove(l.uci);
            this.board.drawArrow(from, to, TOP_ARROW_COLORS[i + 1], 0.08);
          }
        });
      }
    }
  }

  _focusLine(line) {
    if (!line || !line.uci) return;
    if (this.focusedLine && this.focusedLine.uci === line.uci) {
      this.focusedLine = null; // toggle off
    } else {
      this.focusedLine = line;
    }
    this._updateBestArrow();
    this._renderEnginePanel();
  }

  _renderEnginePanel() {
    const body = $('engineBody');
    const g = this.game;
    body.className = 'engine-body';
    body.innerHTML = '';

    // exploration mode panel
    if (this.exploreChess) {
      const fromPly = this.ply;
      const startTxt = fromPly > 0
        ? `after ${Math.ceil(fromPly / 2)}${g.moves[fromPly - 1].color === 'w' ? '.' : '…'} ${g.moves[fromPly - 1].san}`
        : 'from the start';
      const head = document.createElement('div');
      head.className = 'cur-move-head';
      const tag = document.createElement('span');
      tag.className = 'pos-chip explore-tag';
      tag.textContent = 'EXPLORE';
      const info = document.createElement('span');
      info.className = 'muted';
      info.style.fontSize = '11.5px';
      info.textContent = `what-if ${startTxt}`;
      const en = this._enemyInfo();
      const enemySpan = document.createElement('span');
      enemySpan.className = 'ex-enemy';
      enemySpan.textContent = `enemy ${en.name} · playing at ${en.elo}`;
      head.append(tag, info, enemySpan);
      body.appendChild(head);

      const actions = document.createElement('div');
      actions.className = 'cur-move-head';
      const mkBtn = (label, fn, disabled, title) => {
        const b = document.createElement('button');
        b.className = 'btn btn-ghost btn-xs';
        b.textContent = label;
        b.disabled = !!disabled;
        if (title) b.title = title;
        b.addEventListener('click', fn);
        return b;
      };
      actions.append(
        mkBtn('↶ Take back', () => this._takeback(), !this.exploreLine.length, 'Undo your last move (and the engine reply)'),
        mkBtn('Reset line', () => this._resetExplore(this.ply), !this.exploreLine.length),
        mkBtn('Ask engine', () => this._evalExplore(), this.running),
      );
      const auto = document.createElement('label');
      auto.className = 'toggle';
      auto.title = 'Engine answers your moves automatically';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = this.autoReply;
      cb.addEventListener('change', (e) => {
        this.autoReply = e.target.checked;
        localStorage.setItem('cr-autoreply', this.autoReply ? '1' : '0');
        const nav = $('chkAutoReply');
        if (nav) nav.checked = this.autoReply;
      });
      const cbTxt = document.createElement('span');
      cbTxt.textContent = 'Enemy reply';
      auto.append(cb, cbTxt);
      actions.appendChild(auto);
      body.appendChild(actions);

      // position status (check / checkmate / draw) in the explore line
      if (this.exploreChess.in_checkmate()) {
        const winner = this.exploreChess.turn() === 'w' ? g.black.name : g.white.name;
        const st = document.createElement('div');
        st.className = 'cur-move-head';
        st.innerHTML = `<span class="pos-chip mate"># Checkmate · ${winner} wins</span>`;
        body.appendChild(st);
      } else if (this.exploreChess.game_over()) {
        const st = document.createElement('div');
        st.className = 'cur-move-head';
        st.innerHTML = '<span class="pos-chip draw">½ Draw · game over</span>';
        body.appendChild(st);
      } else if (this.exploreChess.in_check()) {
        const st = document.createElement('div');
        st.className = 'cur-move-head';
        st.innerHTML = '<span class="pos-chip check">+ Check</span>';
        body.appendChild(st);
      }

      if (this.exploreLine.length) {
        const line = document.createElement('div');
        line.className = 'engine-line';
        line.innerHTML = '<span class="muted">your line:</span> ' + this._exploreLineHtml();
        body.appendChild(line);
      } else {
        const note = document.createElement('p');
        note.className = 'engine-note';
        note.innerHTML = 'Try a move the game didn\'t: drag a piece or click a dot.' +
          (this.autoReply ? ' The engine plays the other side.' : '');
        body.appendChild(note);
      }

      if (this.exploreEval) this._renderExploreEvals(body);

      const ev = this.exploreEval;
      const lines = (ev && ((ev.final && ev.final.lines) || (ev.after && ev.after.lines))) ||
        (!this.exploreLine.length && g.evals[this.ply] && g.evals[this.ply].lines) || null;
      if (this.exploreChess && !this.exploreChess.game_over() && Array.isArray(lines) && lines.length) {
        this._appendTopMoves(body, this.exploreChess.fen(), lines, this.exploreChess.turn(), { title: 'Try instead' });
      }
      return;
    }

    const pos = g.positions[this.ply];
    const evHere = g.evals[this.ply];
    const j = this.ply - 1;
    const c = j >= 0 ? this.cls[j] : null;

    // position status chips (check / checkmate / draw)
    if (pos.over === 'mate') {
      const winner = j >= 0 ? (g.moves[j].color === 'w' ? g.white.name : g.black.name) : '';
      const chip = document.createElement('span');
      chip.className = 'pos-chip mate';
      chip.textContent = `# Checkmate · ${winner} wins`;
      const chipWrap = document.createElement('div');
      chipWrap.className = 'cur-move-head';
      chipWrap.appendChild(chip);
      body.appendChild(chipWrap);
    } else if (pos.over === 'drawn') {
      const chip = document.createElement('span');
      chip.className = 'pos-chip';
      chip.style.cssText = 'color:var(--muted);border:1px solid var(--border);padding:2px 8px;border-radius:6px;font-size:11px;font-family:var(--mono);';
      chip.textContent = '½ Draw · game over';
      const chipWrap = document.createElement('div');
      chipWrap.className = 'cur-move-head';
      chipWrap.appendChild(chip);
      body.appendChild(chipWrap);
    } else if (pos.checkSquare) {
      const chip = document.createElement('span');
      chip.className = 'pos-chip check';
      chip.textContent = '+ Check';
      const chipWrap = document.createElement('div');
      chipWrap.className = 'cur-move-head';
      chipWrap.appendChild(chip);
      body.appendChild(chipWrap);
    }

    // last move verdict
    if (j >= 0 && c) {
      const head = document.createElement('div');
      head.className = 'cur-move-head';
      const badge = document.createElement('span');
      badge.className = 'cls-badge cls-' + c.cls;
      const meta = CLS_META[c.cls];
      badge.textContent = (meta.icon && meta.icon.trim() ? meta.icon + ' ' : '') + meta.label;
      head.appendChild(badge);
      // piece icon of the mover
      const pieceIcon = document.createElement('img');
      pieceIcon.src = PIMG(g.moves[j].color, g.moves[j].piece);
      pieceIcon.alt = '';
      pieceIcon.className = 'verdict-piece';
      head.appendChild(pieceIcon);
      const mvTxt = document.createElement('span');
      mvTxt.innerHTML = `<b>${Math.ceil((j + 1) / 2)}${g.moves[j].color === 'w' ? '.' : '…'} ${g.moves[j].san}</b> by ${g.moves[j].color === 'w' ? g.white.name : g.black.name}`;
      head.appendChild(mvTxt);
      if (c.tags.length) {
        for (const t of c.tags) {
          const tag = document.createElement('span');
          tag.className = 'tactic-tag' + (t === 'Fell into trap' ? ' sprung' : '');
          tag.textContent = t;
          head.appendChild(tag);
        }
      }
      body.appendChild(head);

      // class-specific explanation
      const note = document.createElement('p');
      note.className = 'engine-note';
      if (c.cls === 'tricky') {
        const pawns = ((c.trapGap || 120) / 100).toFixed(1);
        note.innerHTML = `<b>It's a trap.</b> Looks harmless, but the natural replies drop <b>${pawns}+ pawns</b>. ` +
          (c.spring ? 'The opponent <b>walked right into it</b>. ' : 'Only the engine\'s defence holds. ') +
          `Trap line: <b>${(c.trapLines && c.trapLines[0] && c.trapLines[0].san) || ''}</b>`;
        body.appendChild(note);
      } else if (c.cls === 'mate') {
        note.textContent = 'Checkmate. The game ends here.';
        body.appendChild(note);
      } else if (c.cls === 'miss') {
        note.innerHTML = `You had a <b>${c.missKind || 'win'}</b> here` +
          (c.bestSan ? `, <b>${c.bestSan}</b> was the move.` : '.');
        body.appendChild(note);
      } else if (c.cls === 'great') {
        note.textContent = 'The only move that kept things together. Everything else was clearly worse.';
        body.appendChild(note);
      } else if (c.cls === 'brilliant') {
        note.textContent = 'A sacrifice that actually works, the engine checked it.';
        body.appendChild(note);
      } else if (c.cls === 'forced') {
        note.textContent = 'Forced. It was the only legal move.';
        body.appendChild(note);
      } else if (c.bestSan && c.bestUci !== g.moves[j].uci) {
        const evBefore = g.evals[j];
        const bestEval = evBefore ? formatEval(evBefore.cpWhite, evBefore.mateWhite) : '';
        note.innerHTML = `This cost about <span class="delta-chip">${(c.cplMover / 100).toFixed(1)} pawns</span>. <b>${c.bestSan}</b> was better${bestEval ? ' <span class="mono">(' + bestEval + ')</span>' : ''}.`;
        body.appendChild(note);
      } else if (c.cls === 'best' || c.cls === 'excellent') {
        note.textContent = 'Same as the engine\'s first choice.';
        body.appendChild(note);
      }
    } else if (j >= 0) {
      const note = document.createElement('p');
      note.className = 'engine-note';
      note.textContent = 'Move not analyzed yet.';
      body.appendChild(note);
    }

    // ---- the player's own book: what they usually play here ----
    if (this.style && g.userColor && pos.turn === g.userColor && this.ply <= 24) {
      const seq = g.moves.slice(0, this.ply).map((m) => m.san);
      const e = this.style.lookup(seq);
      if (e) {
        const row = document.createElement('div');
        row.className = 'book-row';
        const tag = document.createElement('span');
        tag.className = 'book-tag';
        tag.textContent = 'YOUR USUAL';
        const san = document.createElement('b');
        san.textContent = e.san;
        const tail = document.createElement('span');
        tail.className = 'muted';
        tail.textContent = ` from your own games (${e.count}${e.count === 1 ? ' game' : ' games'})`;
        row.append(tag, san, tail);
        body.appendChild(row);
      }
    }

    // ---- fastest forced mate for the side to move ----
    if (!pos.over && evHere && evHere.mateWhite != null) {
      const turn = pos.turn;
      const moverMates = turn === 'w' ? evHere.mateWhite > 0 : evHere.mateWhite < 0;
      if (moverMates) {
        const banner = document.createElement('div');
        banner.className = 'mate-banner';
        const label = document.createElement('span');
        label.className = 'mate-label';
        label.innerHTML = `<b>MATE IN ${Math.abs(evHere.mateWhite)}</b> · ${turn === 'w' ? g.white.name : g.black.name} can force it`;
        const play = document.createElement('button');
        play.className = 'btn btn-xs mate-play';
        play.textContent = '▶ Show the mate';
        play.title = 'Play the whole forced mating line on the board';
        play.addEventListener('click', () => this._playMateLine());
        banner.append(label, play);
        body.appendChild(banner);
      }
    }

    // ---- top moves for the current position (MultiPV) ----
    if (!pos.over && evHere && Array.isArray(evHere.lines) && evHere.lines.length) {
      this._appendTopMoves(body, pos.fen, evHere.lines, pos.turn, {
        caption: `depth ${evHere.depth || '–'}`,
      });
    }

    // current position best line
    if (evHere && evHere.pv && evHere.pv.length) {
      const line = document.createElement('div');
      line.className = 'engine-line';
      const label = document.createElement('div');
      label.style.cssText = 'font-size:11px;color:var(--faint);margin-bottom:4px;';
      label.textContent = `Best line for ${g.positions[this.ply].turn === 'w' ? g.white.name : g.black.name} (depth ${evHere.depth})`;
      const content = document.createElement('div');
      content.innerHTML = `<b>${formatEval(evHere.cpWhite, evHere.mateWhite)}</b> ${this._pvToSan(g.positions[this.ply].fen, evHere.pv, 12)}`;
      line.append(label, content);
      body.appendChild(line);
    } else if (!this.game.evals.some(e => e)) {
      const note = document.createElement('p');
      note.className = 'engine-note';
      note.textContent = 'Hit Analyze game to get evals, blunder flags and top moves for every position.';
      body.appendChild(note);
    }
  }

  /* ---------------- exploration ---------------- */

  _toggleExplore(on) {
    if (on) {
      this._resetExplore(this.ply);
    } else {
      this._exploreToken++;
      this.exploreChess = null;
      this.exploreLine = [];
      this.exploreEval = null;
      this.board.setInteractive(null);
      this.board.setPosition(this.game.positions[this.ply].fen);
      this._boardPly = this.ply;
      const m = this.ply > 0 ? this.game.moves[this.ply - 1] : null;
      this.board.setLastMove(m ? { from: m.from, to: m.to } : null);
      this.board.setCheckSquare(this.game.positions[this.ply].checkSquare);
      this._updateBestArrow();
      this._renderEnginePanel();
      this._setHint();
    }
  }

  _resetExplore(ply) {
    this._exploreToken++;
    this.exploreChess = new window.Chess();
    try { this.exploreChess.load(this.game.positions[ply].fen); } catch {}
    this.exploreLine = [];
    this.exploreEval = null;
    this.exploreUserColor = this.game.positions[ply].turn;
    this.board.setPosition(this.game.positions[ply].fen);
    this._boardPly = ply;
    const m = ply > 0 ? this.game.moves[ply - 1] : null;
    this.board.setLastMove(m ? { from: m.from, to: m.to } : null);
    this.board.setCheckSquare(this.game.positions[ply].checkSquare);
    this.board.setInteractive(this.game.positions[ply].turn);
    // ghost arrow: the move actually played here, for comparison
    if (ply < this.game.moves.length) {
      const gm = this.game.moves[ply];
      this.board.drawArrow(gm.from, gm.to, 'rgba(120,130,150,0.35)', 0.07);
    }
    this._renderEnginePanel();
    this._setHint();
  }

  /** chess.js instance matching what's on the board (explore line or game position) */
  _viewChess() {
    if (this.exploreChess) return this.exploreChess;
    if (!this._inspect) this._inspect = new window.Chess();
    const fen = this.game.positions[this.ply].fen;
    if (this._inspect.fen() !== fen) {
      try { this._inspect.load(fen); } catch {}
    }
    return this._inspect;
  }

  _legalTargets(sq) {
    try {
      return this._viewChess().moves({ square: sq, verbose: true })
        .map(m => ({ to: m.to, capture: !!m.captured }));
    } catch { return []; }
  }

  /** geometry-based: what this piece attacks (enemies) and defends (own pieces) */
  _pieceInfo(sq) {
    const map = this.board.boardMap;
    const p = map[sq];
    if (!p) return null;
    const attacks = attacksFrom(map, sq);
    return {
      square: sq,
      piece: p,
      defended: attacks.filter(s => map[s] && map[s].color === p.color),
      attacked: attacks.filter(s => map[s] && map[s].color !== p.color),
      moves: this._legalTargets(sq).length,
    };
  }

  _sqLabel(s) {
    const p = this.board.boardMap[s];
    return (p ? PIECE_GLYPHS[p.type] : '') + s;
  }

  _onPieceSelected(info) {
    const hint = $('boardHint');
    if (!hint) return;
    if (!info) { this._setHint(); return; }
    const NAMES = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
    const name = NAMES[info.piece.type] || 'Piece';
    const col = info.piece.color === 'w' ? 'White' : 'Black';
    const parts = [];
    if (info.moves) parts.push(`${info.moves} legal move${info.moves === 1 ? '' : 's'}`);
    if (info.defended.length) parts.push('defends ' + info.defended.map(s => this._sqLabel(s)).join(', '));
    if (info.attacked.length) parts.push('attacks ' + info.attacked.map(s => this._sqLabel(s)).join(', '));
    hint.innerHTML = `<b>${col} ${name} on ${info.square}</b> · ${parts.join(' · ') || 'no legal moves'}`;
  }

  _setHint() {
    const hint = $('boardHint');
    if (!hint) return;
    if (this.exploreChess) {
      hint.innerHTML = '<b>Explore</b>: drag a piece or click a dot to try a different move. The engine plays the other side. <b>Take back</b> undoes it.';
    } else {
      hint.innerHTML = 'Click a piece to see where it can go and what it guards · ← → step through the game · F flips · E explore';
    }
  }

  /* ---------------- coach (spoken + text) ---------------- */

  _toast(msg, ms = 3600) {
    const t = $('moveToast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('show'), ms);
  }

  _coachSay(text, opts = {}) {
    const bar = $('coachBar');
    const txt = $('coachText');
    if (bar && txt) {
      txt.textContent = text;
      bar.hidden = false;
      bar.classList.toggle('hyped', !!opts.hyped);
      this._paintCoachBarChrome();
    }
    this._speak(text, opts);
  }

  _speak(text, opts = {}) {
    if (!this.coach || !text) return;
    const vp = voiceParams();
    voice.speak(text, {
      coachId: getCoachId(),
      rate: vp.rate,
      pitch: vp.pitch,
      hints: vp.hints,
      hyped: !!opts.hyped,
      onstart: () => $('coachBar')?.classList.add('speaking'),
      onend: () => $('coachBar')?.classList.remove('speaking'),
    });
  }

  /* what the player usually plays at the position before move j */
  _bookEntryFor(j) {
    if (!this.style || !this.game.userColor || j > 24) return null;
    if (this.game.moves[j] && this.game.moves[j].color !== this.game.userColor) return null;
    const seq = this.game.moves.slice(0, j).map((m) => m.san);
    return this.style.lookup(seq);
  }

  _phaseAt(ply) {
    const N = this.game.moves.length;
    if (ply <= 16) return 'opening';
    if (ply >= Math.max(20, N * 0.75)) return 'endgame';
    return 'middlegame';
  }

  _phase() { return this._phaseAt(this.ply); }

  /* consecutive good / bad run for the mover, walking back from j */
  _streaksUpTo(j, color) {
    let goods = 0, bads = 0;
    for (let i = j - 1; i >= 0; i--) {
      const m = this.game.moves[i];
      if (!m) break;
      if (m.color !== color) continue;
      const c = this.cls[i];
      if (!c) break;
      if (['best', 'excellent', 'great', 'brilliant', 'tricky'].includes(c.cls)) { goods++; bads = 0; }
      else if (['blunder', 'mistake', 'inaccuracy', 'miss'].includes(c.cls)) { bads++; goods = 0; }
      // neutral moves (good / none / forced / mate) don't break the run
    }
    return { goods, bads };
  }

  /* everything the coach brain gets to think with, for move j */
  _coachContext(j) {
    const g = this.game;
    const mv = g.moves[j];
    const c = this.cls[j] || null;
    const moverEval = (ev) => {
      if (!ev) return { cpMover: null, mateMover: null };
      const sign = mv.color === 'w' ? 1 : -1;
      return {
        cpMover: (ev.cpWhite === null || ev.cpWhite === undefined) ? null : sign * ev.cpWhite,
        mateMover: (ev.mateWhite === null || ev.mateWhite === undefined) ? null : sign * ev.mateWhite,
      };
    };
    let clockSpent = null;
    const clk = g.clocks;
    if (clk && clk[j] != null) {
      const prev = j >= 2 ? clk[j - 2]
        : (g.timeControl && /^\d+(\+\d+)?$/.test(g.timeControl) ? +g.timeControl.split('+')[0] : null);
      if (prev != null) clockSpent = Math.max(0, prev - clk[j]);
    }
    const streak = this._streaksUpTo(j, mv.color);

    // --- new layers: the net's read + the opponent model + raw hype flags ---
    const nn = this.nn ? this.nn.at(j) : null;
    const opp = this.oppModel;

    // what did this move give away on purpose (sac), from the board
    let sacPiece = null;
    let sacValue = 0;
    const evAfter = g.evals[j + 1];
    if (evAfter && evAfter.pv && evAfter.pv.length && c && (c.cls === 'brilliant' || (c.bestUci && c.bestUci === mv.uci))) {
      const board = g.positions[j + 1] ? parseFen(g.positions[j + 1].fen) : null;
      if (board) {
        const to = evAfter.pv[0].slice(2, 4);
        const target = board[to];
        if (target && target.color === mv.color) {
          const givenBack = VAL[target.type] - (mv.captured ? VAL[mv.captured] : 0);
          if (givenBack >= 2) { sacPiece = target.type; sacValue = givenBack; }
        }
      }
    }

    // the queen-smack flag: this move captured the enemy QUEEN
    const capturedQueen = mv.captured === 'q' && !!nn && nn.excitement >= 0.55;

    // mate soon: after this move the engine sees a forced mate for the mover
    const mateSoon = !!(evAfter && evAfter.mateMover != null && evAfter.mateMover > 0 && c && ['best', 'excellent', 'brilliant', 'great'].includes(c.cls));

    // their stuff hanging: after YOUR move, the opponent's best reply can grab a big piece
    let theirStuffHanging = false;
    if (evAfter && evAfter.pv && evAfter.pv.length && mv.color === (g.userColor || 'w')) {
      const board = g.positions[j + 1] ? parseFen(g.positions[j + 1].fen) : null;
      if (board) {
        const to = evAfter.pv[0].slice(2, 4);
        const tgt = board[to];
        if (tgt && tgt.color !== mv.color && VAL[tgt.type] >= 5) theirStuffHanging = true;
      }
    }

    // after an ENEMY move, are they threatening one of your big pieces?
    // (their move done; now it's your turn and their best line hits you)
    let theirThreat = false;
    if (evAfter && evAfter.pv && evAfter.pv.length && mv.color !== (g.userColor || 'w') && !g.positions[j + 1]?.over) {
      const board = g.positions[j + 1] ? parseFen(g.positions[j + 1].fen) : null;
      if (board) {
        const to = evAfter.pv[0].slice(2, 4);
        const tgt = board[to];
        if (tgt && tgt.color === (g.userColor || 'w') && VAL[tgt.type] >= 3) theirThreat = true;
      }
    }

    // did this ENEMY move spring a trap on you? (your reply got flagged
    // 'Fell into trap' on the move right after)
    let springTrap = false;
    if (mv.color !== (g.userColor || 'w') && this.cls[j + 1]) {
      springTrap = (this.cls[j + 1].tags || []).includes('Fell into trap');
    }

    return {
      j,
      san: mv.san,
      to: mv.to,
      color: mv.color,
      cls: c ? c.cls : undefined,
      tags: c ? c.tags : [],
      missKind: c ? c.missKind : null,
      trapGap: c ? c.trapGap : null,
      bestSan: c ? c.bestSan : null,
      evBefore: moverEval(g.evals[j]),
      evAfter: moverEval(g.evals[j + 1]),
      fenAfter: g.positions[j + 1] ? g.positions[j + 1].fen : null,
      phase: this._phaseAt(j + 1),
      phasePrev: this._phaseAt(j),
      capturedPieceName: mv.captured ? PIECE_NAME[mv.captured] : null,
      isCheck: /[+#]/.test(mv.san),
      isPromotion: !!mv.promotion,
      clockSpent,
      book: this._bookEntryFor(j),
      streakGoods: streak.goods,
      streakBads: streak.bads,
      // new layers
      nn,
      opp,
      gameUserColor: g.userColor,
      sacPiece,
      sacValue,
      mateSoon,
      capturedQueen,
      theirStuffHanging,
      theirThreat,
      springTrap,
    };
  }

  _coachForPly(j) {
    const mv = this.game.moves[j];
    if (!mv) return null;
    try {
      // the brain reads the engine's numbers, the net's read of the moment
      // and the opponent model — and composes a fresh line in the coach's
      // voice. Nothing canned.
      return coachComment(this._coachContext(j), getPersona());
    } catch { return null; }
  }

  /** fire the hype audio for a big moment, matching what the line says */
  _hypeFor(j) {
    const mv = this.game.moves[j];
    const c = this.cls[j] || null;
    if (!mv) return;
    const ctx = this._coachContext(j);
    if (!ctx) return;
    const nn = ctx.nn;
    const exc = nn ? nn.excitement : 0;
    const isUser = mv.color === (this.game.userColor || 'w');
    try {
      if (mv.san.endsWith('#')) { hype.mate(); return; }
      if (!isUser) {
        // THEIR moments: the only crowd sound we give them is the "oooh"
        // when they crack — never our roar, never our sting
        if ((c && (c.cls === 'blunder' || c.cls === 'miss'))) { hype.enemyCrack(); return; }
        return;
      }
      if (ctx.capturedQueen && exc >= 0.55) { hype.ohOhOh(); return; }
      if (ctx.sacPiece === 'q' && exc >= 0.55) { hype.big(); return; }
      if (ctx.sacPiece && ctx.sacValue >= 2 && exc >= 0.6) { hype.big(); return; }
      if (c && c.cls === 'brilliant' && exc >= 0.6) { hype.big(); return; }
      if (c && c.cls === 'blunder' && exc < 0.4) { hype.thud(); return; }
    } catch {}
  }

  /** plain-language reason for an illegal move (king safety, pins, check) */
  _explainIllegal(from, to) {
    const c = this._viewChess();
    const map = this.board.boardMap;
    const mover = map[from];
    if (!mover || !to) return;
    const NAMES = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
    const label = (sq) => { const q = map[sq]; return q ? `${NAMES[q.type]} on ${sq}` : sq; };
    const attackersOf = (sq, color, srcMap) => {
      const m = srcMap || map;
      const out = [];
      for (const [s, q] of Object.entries(m)) {
        if (q.color !== color || s === sq) continue;
        if (attacksFrom(m, s).includes(sq)) out.push(label(s));
      }
      return out;
    };
    const enemy = mover.color === 'w' ? 'b' : 'w';
    let msg = null;
    if (mover.type === 'k') {
      if (map[to] && map[to].color === enemy) {
        const defs = attackersOf(to, enemy);
        if (defs.length) msg = `Your king can't take the ${label(to)}. It's defended by ${defs.join(' and ')}.`;
      }
      if (!msg) {
        const atk = attackersOf(to, enemy);
        if (atk.length) msg = `Your king can't go to ${to}. It's attacked by ${atk.join(' and ')}.`;
      }
    }
    if (!msg && c.in_check()) {
      msg = `You're in check, so ${label(from)} can't go to ${to}. Block it, capture the checker, or move the king.`;
    }
    if (!msg) {
      try {
        const clone = { ...map };
        delete clone[from];
        const kingSq = Object.keys(clone).find(s => clone[s].type === 'k' && clone[s].color === mover.color);
        if (kingSq) {
          const atk = attackersOf(kingSq, enemy, clone);
          if (atk.length) msg = `${label(from)} is pinned. Moving it would expose your king to the ${atk.join(' and ')}.`;
        }
      } catch {}
    }
    if (!msg) msg = `Not a legal move: ${label(from)} can't go to ${to}.`;
    this._toast(msg, 4200);
    if (this.coach) this._speak(msg);
  }

  _tryExploreMove(from, to) {
    if (!this.exploreChess) return;
    const fenBefore = this.exploreChess.fen();
    let m = this.exploreChess.move({ from, to });
    if (!m) m = this.exploreChess.move({ from, to, promotion: 'q' });
    if (m) {
      this._captureBeforeState(m, fenBefore);
      if (m.captured) sound.capture(); else sound.move();
      this.board.clearBest(); // ghost arrow no longer relevant
      this.board.applyMove(m, this.exploreChess.fen());
      this.exploreLine.push({ san: m.san, auto: false });
      this.board.setCheckSquare(this._kingSquareIfCheck());
      this.board.setInteractive(this.exploreChess.turn());
      this.exploreEval = null;
      this._renderEnginePanel();
      this._exploreAutoStep();
    } else {
      this.board.setPosition(this.exploreChess.fen());
    }
  }

  /** remember the position before the user's what-if move so it can be graded */
  _captureBeforeState(m, fenBefore) {
    this._exploreBeforeFen = fenBefore;
    this._exploreBefore = (this.exploreEval && (this.exploreEval.final || this.exploreEval.after))
      || this.game.evals[this.ply] || null;
    this._lastUserUci = m.from + m.to + (m.promotion || '');
    this._lastUserSan = m.san;
  }

  _enemyInfo() {
    const enemyColor = this.exploreUserColor === 'w' ? 'b' : 'w';
    const enemy = enemyColor === 'w' ? this.game.white : this.game.black;
    return { color: enemyColor, name: enemy.name, elo: enemy.elo || 1500 };
  }

  /** pick the enemy's reply at THEIR elo strength — not always the best move */
  _pickEnemyMove(r) {
    if (!r || !r.best) return null;
    const { elo } = this._enemyInfo();
    const s = Math.max(0, Math.min(1, (elo - 500) / 2300));
    const lines = Array.isArray(r.lines) ? r.lines.filter(l => l && l.uci) : [];
    if (!lines.length) return r.best;
    if (Math.random() < 0.35 + 0.6 * s) return lines[0].uci;
    if (elo < 900 && Math.random() < 0.22) {
      const moves = this.exploreChess.moves({ verbose: true });
      if (moves.length) {
        const m = moves[(Math.random() * moves.length) | 0];
        return m.from + m.to + (m.promotion || '');
      }
    }
    const pool = lines.slice(1, 3);
    return pool.length ? pool[(Math.random() * pool.length) | 0].uci : lines[0].uci;
  }

  /** quick-eval the explore position; auto-play the enemy reply at their elo */
  async _exploreAutoStep() {
    if (!this.exploreChess || this.running) return;
    const token = ++this._exploreToken;
    const fen = this.exploreChess.fen();
    let r;
    try { r = await engine.analyze(fen, 10, 3, 90); } catch { return; }
    if (token !== this._exploreToken || !this.exploreChess || this.exploreChess.fen() !== fen) return;
    const replyUci = this._pickEnemyMove(r);
    const replySan = replyUci ? (this._pvToSan(fen, [replyUci], 1) || replyUci) : null;
    this.exploreEval = { after: r, afterBest: replySan, final: null };
    this._renderEnginePanel();
    if (!replyUci || !this.autoReply || this.exploreChess.game_over()) return;
    await new Promise((res) => setTimeout(res, 260));
    if (token !== this._exploreToken || !this.exploreChess) return;
    const { from, to, promo } = uciToMove(replyUci);
    const rm = this.exploreChess.move({ from, to, promotion: promo || 'q' });
    if (!rm) return;
    if (rm.captured) sound.capture(); else sound.move();
    this.board.applyMove(rm, this.exploreChess.fen());
    this.exploreLine.push({ san: rm.san, auto: true });
    this.board.setCheckSquare(this._kingSquareIfCheck());
    this.board.setInteractive(this.exploreChess.turn());
    this._renderEnginePanel();
    try {
      const r2 = await engine.analyze(this.exploreChess.fen(), 10, 3, 90);
      if (token !== this._exploreToken || !this.exploreChess) return;
      this.exploreEval.final = r2;
      this._gradeExploreMove();
      this._renderEnginePanel();
    } catch {}
  }

  /** grade the user's what-if move like the game reviewer does */
  _gradeExploreMove() {
    const before = this._exploreBefore;
    const userUci = this._lastUserUci;
    if (!this.exploreEval) return;
    this.exploreEval.grade = null;
    if (!before || !this.exploreEval.final || !userUci) return;
    const wp = (ev) => (ev && ev.cpWhite !== null && ev.cpWhite !== undefined) ? winPct(ev.cpWhite) : null;
    const b = wp(before);
    const a = wp(this.exploreEval.final);
    if (b === null || a === null) return;
    const mover = this.exploreUserColor;
    const moverPct = (x) => (mover === 'w' ? x : 100 - x);
    const drop = Math.max(0, moverPct(b) - moverPct(a));
    let grade;
    if (before.best && before.best === userUci) grade = 'best';
    else if (drop >= 18) grade = 'blunder';
    else if (drop >= 9) grade = 'mistake';
    else if (drop >= 3.5) grade = 'inaccuracy';
    else grade = 'good';
    let bestSan = null;
    if (before.best && before.best !== userUci && this._exploreBeforeFen) {
      try {
        const cc = new window.Chess();
        cc.load(this._exploreBeforeFen);
        const { from: bf, to: bt, promo: bp } = uciToMove(before.best);
        const mm = cc.move({ from: bf, to: bt, promotion: bp || 'q' });
        if (mm) bestSan = mm.san;
      } catch {}
    }
    let pawnDrop = 0;
    if (before.cpWhite !== null && before.cpWhite !== undefined && this.exploreEval.final.cpWhite !== null && this.exploreEval.final.cpWhite !== undefined) {
      pawnDrop = Math.max(0, (mover === 'w' ? 1 : -1) * (before.cpWhite - this.exploreEval.final.cpWhite) / 100);
    }
    this.exploreEval.grade = { grade, drop, bestSan, userSan: this._lastUserSan };

    if (this.coach && ['blunder', 'mistake', 'inaccuracy'].includes(grade)) {
      const P = getPersona().pools;
      const pool = grade === 'blunder' ? P.blunder : grade === 'mistake' ? P.mistake : P.inaccuracy;
      const rxn = pickLine(pool, 'explore-' + grade, (Math.random() * 1e9) | 0) || pool[0];
      const pawnBit = pawnDrop >= 0.3 ? ` — about ${pawnDrop.toFixed(1)} pawns gone` : '';
      this._coachSay(`${rxn} That one costs you${pawnBit}.${bestSan ? ` ${bestSan} was the move.` : ''}`);
    }
  }

  /** apply a top move / mate-line move on the board (entering explore if needed) */
  async _playUci(uci) {
    if (!uci) return;
    if (!this.exploreChess) {
      const chk = $('chkExplore');
      chk.checked = true;
      this._resetExplore(this.ply);
    }
    if (!this.exploreChess || this.exploreChess.game_over()) return;
    const { from, to, promo } = uciToMove(uci);
    const fenBefore = this.exploreChess.fen();
    const m = this.exploreChess.move({ from, to, promotion: promo || 'q' });
    if (!m) return;
    this._captureBeforeState(m, fenBefore);
    if (m.captured) sound.capture(); else sound.move();
    this.board.clearBest();
    this.board.applyMove(m, this.exploreChess.fen());
    this.exploreLine.push({ san: m.san, auto: false });
    this.board.setCheckSquare(this._kingSquareIfCheck());
    this.board.setInteractive(this.exploreChess.turn());
    this._renderEnginePanel();
    await this._exploreAutoStep();
  }

  /** play the engine's forced mating line on the board */
  async _playMateLine() {
    const ev = this.game.evals[this.ply];
    if (!ev || !ev.pv || !ev.pv.length) return;
    if (!this.exploreChess) {
      const chk = $('chkExplore');
      chk.checked = true;
      this._resetExplore(this.ply);
    }
    const token = ++this._exploreToken;
    const pv = ev.pv.slice(0, 16);
    for (const uci of pv) {
      if (token !== this._exploreToken || !this.exploreChess || this.exploreChess.game_over()) break;
      const { from, to, promo } = uciToMove(uci);
      const m = this.exploreChess.move({ from, to, promotion: promo || 'q' });
      if (!m) break;
      if (m.captured) sound.capture(); else sound.move();
      this.board.clearBest();
      this.board.applyMove(m, this.exploreChess.fen());
      this.exploreLine.push({ san: m.san, auto: true });
      this.board.setCheckSquare(this._kingSquareIfCheck());
      this.board.setInteractive(this.exploreChess.turn());
      this._renderEnginePanel();
      await new Promise((res) => setTimeout(res, 500));
    }
    if (this.exploreChess) {
      this.board.setInteractive(this.exploreChess.turn());
      this._renderEnginePanel();
      this._exploreAutoStep(); // eval the final position so the line ends with a verdict
    }
  }

  _takeback() {
    if (!this.exploreChess || !this.exploreLine.length) return;
    this._exploreToken++;
    const last = this.exploreLine[this.exploreLine.length - 1];
    const steps = last.auto && this.exploreLine.length > 1 ? 2 : 1;
    for (let i = 0; i < steps; i++) {
      try { this.exploreChess.undo(); } catch { break; }
      this.exploreLine.pop();
    }
    this.exploreEval = null;
    this.board.setPosition(this.exploreChess.fen());
    this._boardPly = null;   // board is off the game timeline until the next setPly
    this.board.setInteractive(this.exploreChess.turn());
    this.board.setCheckSquare(this._kingSquareIfCheck());
    this._renderEnginePanel();
  }

  _exploreLineHtml() {
    let turn = this.game.positions[this.ply].turn;
    let num = Math.floor(this.ply / 2) + 1;
    const out = [];
    for (const it of this.exploreLine) {
      out.push(turn === 'w' ? `${num}.` : `${num}…`);
      out.push(`<span class="${it.auto ? 'ex-auto' : 'ex-user'}">${it.san}</span>`);
      if (turn === 'b') num++;
      turn = turn === 'w' ? 'b' : 'w';
    }
    return out.join(' ');
  }

  _renderExploreEvals(body) {
    const ev = this.exploreEval;
    if (!ev) return;
    const fmt = (e) => (e && ((e.cpWhite !== null && e.cpWhite !== undefined) || e.mateWhite != null))
      ? formatEval(e.cpWhite, e.mateWhite) : '–';
    const box = document.createElement('div');
    box.className = 'ex-evals';

    const row1 = document.createElement('div');
    row1.className = 'ex-eval-row';
    row1.innerHTML = `<span class="ex-tag you">after your move</span><b>${fmt(ev.after)}</b>` +
      (ev.afterBest ? `<span class="ex-best">engine reply: <b>${ev.afterBest}</b></span>` : '');
    box.appendChild(row1);

    if (ev.final) {
      const row2 = document.createElement('div');
      row2.className = 'ex-eval-row';
      row2.innerHTML = `<span class="ex-tag engine">after engine reply</span><b>${fmt(ev.final)}</b>`;
      box.appendChild(row2);
      if (ev.final.pv && ev.final.pv.length > 1 && this.exploreChess) {
        const pv = document.createElement('div');
        pv.className = 'ex-pv';
        pv.textContent = 'Best line now: ' + this._pvToSan(this.exploreChess.fen(), ev.final.pv, 10);
        box.appendChild(pv);
      }
    }

    const cur = ev.final || ev.after;
    if (cur && cur.mateWhite != null && this.exploreChess) {
      const turn = this.exploreChess.turn();
      const moverMates = turn === 'w' ? cur.mateWhite > 0 : cur.mateWhite < 0;
      if (moverMates) {
        const chip = document.createElement('div');
        chip.className = 'ex-mate';
        chip.textContent = `MATE IN ${Math.abs(cur.mateWhite)} · ${turn === 'w' ? this.game.white.name : this.game.black.name} to move`;
        box.appendChild(chip);
      }
    }

    if (ev.grade) {
      const g = document.createElement('div');
      g.className = 'ex-grade-row';
      const chip = document.createElement('span');
      chip.className = 'ex-grade ' + ev.grade.grade;
      chip.textContent = ev.grade.grade === 'best' ? 'BEST MOVE' : ev.grade.grade.toUpperCase();
      g.appendChild(chip);
      const note = document.createElement('span');
      note.className = 'ex-grade-note';
      note.textContent = ev.grade.grade === 'best'
        ? `${ev.grade.userSan}, the engine's top choice.`
        : (ev.grade.bestSan ? `Better was ${ev.grade.bestSan}.` : `${ev.grade.userSan} is playable.`);
      g.appendChild(note);
      box.appendChild(g);
    }
    body.appendChild(box);
  }

  _appendTopMoves(body, fen, lines, turn, opts = {}) {
    const g = this.game;
    const wrap = document.createElement('div');
    wrap.className = 'tm-wrap';
    const head = document.createElement('div');
    head.className = 'tm-head';
    head.textContent = opts.title || `Top moves for ${turn === 'w' ? g.white.name : g.black.name}`;
    if (opts.caption) {
      const cap = document.createElement('span');
      cap.className = 'tm-cap';
      cap.textContent = ' · ' + opts.caption;
      head.appendChild(cap);
    }
    wrap.appendChild(head);

    let boardMap = null;
    try { boardMap = parseFen(fen); } catch {}

    const rankLabel = (k) => k === 0 ? 'BEST' : (k + 1) + 'TH';
    const rankClass = (k) => 'r' + Math.min(k, 2);
    const maxRows = opts.maxRows || 5;

    lines.slice(0, maxRows).forEach((line, k) => {
      if (!line || !line.uci) return;
      const row = document.createElement('div');
      row.className = 'tm-row' + (this.focusedLine && this.focusedLine.uci === line.uci ? ' tm-focus' : '');

      const rank = document.createElement('span');
      rank.className = 'tm-rank ' + rankClass(k);
      rank.textContent = rankLabel(k);
      row.appendChild(rank);

      if (boardMap) {
        const piece = boardMap[line.uci.slice(0, 2)];
        if (piece) {
          const img = document.createElement('img');
          img.src = PIMG(turn, piece.type);
          img.alt = '';
          img.className = 'tm-piece';
          row.appendChild(img);
        }
      }

      const san = document.createElement('span');
      san.className = 'tm-san';
      san.textContent = this._pvToSan(fen, [line.uci], 1) || line.uci;
      row.appendChild(san);

      if (line.mateWhite !== null && line.mateWhite !== undefined) {
        const moverMates = turn === 'w' ? line.mateWhite > 0 : line.mateWhite < 0;
        const chip = document.createElement('span');
        chip.className = 'tm-mate ' + (moverMates ? 'win' : 'loss');
        chip.textContent = moverMates ? `MATE IN ${Math.abs(line.mateWhite)}` : `MATED IN ${Math.abs(line.mateWhite)}`;
        row.appendChild(chip);
      } else {
        const ev = document.createElement('span');
        ev.className = 'tm-eval';
        ev.textContent = formatEval(line.cpWhite, null);
        row.appendChild(ev);
      }

      const play = document.createElement('button');
      play.className = 'tm-play';
      play.textContent = '▶';
      play.title = 'Play this move on the board (what-if)';
      play.addEventListener('click', (e) => { e.stopPropagation(); this._playUci(line.uci); });
      row.appendChild(play);

      row.addEventListener('click', () => this._focusLine(line));
      wrap.appendChild(row);
    });

    body.appendChild(wrap);
  }

  _kingSquareIfCheck() {
    if (!this.exploreChess || !this.exploreChess.in_check()) return null;
    const board = this.exploreChess.board();
    const turn = this.exploreChess.turn();
    for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
      const p = board[r][f];
      if (p && p.type === 'k' && p.color === turn) return FILES[f] + (8 - r);
    }
    return null;
  }

  async _evalExplore() {
    if (!this.exploreChess || this.running) return;
    const token = ++this._exploreToken;
    const fen = this.exploreChess.fen();
    try {
      const r = await engine.analyze(fen, 12, 3, 250);
      if (token !== this._exploreToken || !this.exploreChess) return;
      this.exploreEval = {
        after: r,
        afterBest: r.best ? (this._pvToSan(fen, [r.best], 1) || r.best) : null,
        final: null,
      };
      this._renderEnginePanel();
    } catch {
      // aborted or engine unavailable — keep silent
    }
  }

  /* ---------------- analysis pipeline ---------------- */

  async _startAnalysis() {
    if (this.running) return;
    const profile = ANALYSIS_PROFILES[+$('depthSelect').value] || ANALYSIS_PROFILES[8];
    const depth = profile.depth;
    const multipv = profile.multipv;
    const N = this.game.positions.length; // positions count
    this.running = true;
    this.focusedLine = null;
    this.game.evals = new Array(this.game.positions.length).fill(null);
    this.cls = new Array(this.game.moves.length).fill(null);
    this.summary = null;

    // reset UI
    this._stopAutoplay();
    for (let j = 0; j < this.game.moves.length; j++) this._updateMoveCell(j);
    this._redrawGraph();
    this._renderSummary(null);
    this._renderEnginePanel();
    this._updateEvalBar();
    this._updateBestArrow();
    this.board.setClassBadge(null);

    $('btnAnalyze').disabled = true;
    $('analysisProgress').hidden = false;

    const t0 = performance.now();
    let aborted = false;
    let failed = false;

    // the pool runs several positions at once; results land out of order, so
    // classifications wait for their pair in an ordered sweep
    engine.grow(depth >= 15 ? 4 : 3);
    try { engine.newGame(); } catch {}
    const evals = this.game.evals;
    let doneCount = 0;
    let classifiedUpto = 0; // first move index not yet classified
    const moveCount = this.game.moves.length;

    const sweep = () => {
      while (classifiedUpto < moveCount && evals[classifiedUpto] && evals[classifiedUpto + 1]) {
        const j = classifiedUpto;
        const c = classifyPly(this.game, j, evals[j], evals[j + 1]);
        if (c) { this.cls[j] = c; this._updateMoveCell(j); }
        classifiedUpto++;
      }
    };

    const onOneDone = (i) => {
      doneCount++;
      sweep();
      if (i === this.ply) { this._updateEvalBar(); this._renderEnginePanel(); this._updateBestArrow(); }
      const elapsed = (performance.now() - t0) / 1000;
      const eta = doneCount > 0 ? elapsed / doneCount * (N - doneCount) : 0;
      $('apLabel').textContent = `Evaluating position ${doneCount} of ${N} · ${profile.label} mode${eta > 3 ? ` · ~${eta < 90 ? Math.ceil(eta) + 's' : Math.ceil(eta / 60) + ' min'} left` : ''}`;
      $('apFill').style.width = (doneCount / N * 100).toFixed(1) + '%';
    };

    for (let i = 0; i < N; i++) {
      const pos = this.game.positions[i];
      if (pos.over) {
        // terminal position (mate / draw) — no engine call needed
        evals[i] = pos.over === 'mate'
          ? { best: null, cpWhite: pos.turn === 'w' ? -12000 : 12000, mateWhite: 0, pv: [], depth: 0, lines: [] }
          : { best: null, cpWhite: 0, mateWhite: null, pv: [], depth: 0, lines: [] };
        onOneDone(i);
        continue;
      }
      // single-legal-move positions don't need MultiPV
      const mpv = pos.legalCount === 1 ? 1 : multipv;
      engine.analyze(pos.fen, depth, mpv, profile.movetime)
        .then((r) => {
          if (aborted) return;
          evals[i] = r;
          onOneDone(i);
        })
        .catch((e) => {
          if (e && e.aborted) { aborted = true; engine.abortAll(); return; }
          if (!failed && !aborted) {
            failed = true;
            aborted = true; // stop counting further results
            engine.abortAll();
            this._renderEngineUnavailable(e);
          }
        });
    }
    // drain: resolve when every position has an eval (or the run was aborted)
    await new Promise((resolve) => {
      const check = () => {
        if (aborted || failed) { resolve(); return; }
        if (doneCount >= N) { resolve(); return; }
        setTimeout(check, 60);
      };
      check();
    });
    if (aborted || failed) {
      // the aborted/failed flags above already reset the UI pieces that matter
    } else {
      sweep(); // classify the trailing pair in case the last result raced ahead
    }

    // deepening pass — verify borderline & flagged moves at extra depth
    if (!aborted && !failed) {
      const suspects = [];
      for (let j = 0; j < this.cls.length; j++) {
        if (this.cls[j] && this.cls[j].drop >= 4) suspects.push({ j, drop: this.cls[j].drop });
      }
      suspects.sort((a, b) => b.drop - a.drop);
      const picks = suspects.slice(0, profile.deepen);
      const deepPos = new Set();
      for (const s of picks) { deepPos.add(s.j); deepPos.add(s.j + 1); }
      const posList = [...deepPos].sort((a, b) => a - b).filter((p) => !this.game.positions[p].over);
      if (posList.length) {
        $('apLabel').textContent = 'Double-checking the critical moves…';
        const deepRs = await Promise.allSettled(posList.map((p) =>
          engine.analyze(this.game.positions[p].fen, depth + 3, 1, profile.movetime * 2)));
        aborted = deepRs.some((r) => r.status === 'rejected' && r.reason && r.reason.aborted);
        if (!aborted) {
          for (const [k, r] of deepRs.entries()) {
            if (r.status !== 'fulfilled') continue;
            const p = posList[k];
            // keep the MultiPV lines from the first pass (trap detection / top-moves panel)
            const prev = this.game.evals[p];
            if (prev && Array.isArray(prev.lines) && prev.lines.length > (r.value.lines ? r.value.lines.length : 1)) {
              r.value.lines = prev.lines;
            }
            this.game.evals[p] = r.value;
          }
          $('apFill').style.width = '92%';
          // full reclassification with refined evals
          this.cls = classifyAll(this.game);
        }
      }
    }

    // tricky-move pass (pure JS over the collected MultiPV lines)
    if (!aborted && !failed) {
      $('apLabel').textContent = 'Looking for traps…';
      try { detectTricky(this.game, this.cls); } catch {}
      for (let j = 0; j < this.cls.length; j++) this._updateMoveCell(j);
    }

    // build the reasoning layers: the net learns this game's moments, the
    // opponent model learns who's across the board
    if (!aborted && !failed) {
      $('apLabel').textContent = 'Reading the opponent…';
      try {
        this.oppModel = new OpponentModel(this.game).build(this.cls);
      } catch { this.oppModel = null; }
      try {
        this.game.cls = this.cls;
        this.nn = new NNCoach(this.game);
        this.nn.gatherFacts();
        this.nn.train();
      } catch { this.nn = null; }
    }

    this.running = false;
    $('btnAnalyze').disabled = false;
    $('analysisProgress').hidden = true;
    $('apLabel').textContent = 'Analysis complete.';
    $('btnAnalyze').textContent = 'Re-analyze';

    if (!failed) {
      this.summary = summarize(this.game, this.cls);
      this._renderSummary(this.summary);
      const s2 = this.summary;
      if (s2 && s2.accuracy.w !== null && s2.accuracy.b !== null) {
        // speak from the user's perspective, like chess.com's review does
        const uColor = this.game.userColor || 'w';
        const you = uColor === 'w' ? s2.accuracy.w : s2.accuracy.b;
        const oppName = uColor === 'w' ? this.game.black.name : this.game.white.name;
        const opp = uColor === 'w' ? s2.accuracy.b : s2.accuracy.w;
        const line = coachSummary({
          you, opp, oppName,
          counts: (s2.counts && s2.counts[uColor]) || {},
          biggestSwing: s2.biggestSwing ? s2.biggestSwing.ply : null,
        }, getPersona());
        if (line) this._coachSay(line);
      }
    }
    this._redrawGraph();
    this._updateEvalBar();
    this._renderEnginePanel();
    this._updateMoveListCursor();
    this._updateBestArrow();
    this.setPly(this.ply, { force: true }); // refresh badge/panels with final classifications

    if (aborted) {
      const body = $('summaryBody');
      const note = document.createElement('div');
      note.className = 'cc-accuracy-note';
      note.textContent = 'Stopped early. Partial results below.';
      body.prepend(note);
    }
  }

  _renderEngineUnavailable() {
    $('analysisProgress').hidden = true;
    $('btnAnalyze').disabled = false;
    $('btnAnalyze').textContent = 'Analyze game';
    const body = $('summaryBody');
    body.innerHTML = `<div class="state-box state-error" style="padding:18px">The engine would not start in this browser.
      Try a recent Chrome, Edge or Firefox.</div>`;
    this.running = false;
  }

  _cancelAnalysis() {
    if (this.running) engine.abortCurrent();
  }

  /** kick off the full-game review automatically after a game is opened */
  autoStart() {
    setTimeout(() => {
      if (this._destroyed || this.running) return;
      if (document.body.dataset.screen !== 'review') return;
      // a first-pass opponent model from rating alone, so the greeting
      // already knows who you're up against
      try { this.oppModel = new OpponentModel(this.game).build(this.cls); } catch {}
      if (this.coach) this._coachSay(coachGreeting(this.game, this.oppModel));
      this._startAnalysis();
    }, 220);
  }

  /* ---------------- summary ---------------- */

  _renderSummary(s) {
    const body = $('summaryBody');
    if (!s) {
      body.innerHTML = '<div class="muted summary-placeholder">Run <b>Analyze game</b> for the full review.</div>';
      return;
    }
    body.innerHTML = '';

    const g = this.game;

    // accuracies
    const accWrap = document.createElement('div');
    accWrap.className = 'summary-body';
    for (const [color, name] of [['w', g.white.name], ['b', g.black.name]]) {
      const val = s.accuracy[color];
      const row = document.createElement('div');
      row.className = 'acc-row';
      const nm = document.createElement('span');
      nm.className = 'acc-name';
      nm.innerHTML = `${name.length > 9 ? name.slice(0, 9) + '…' : name} <span class="acc-side">(${color === 'w' ? 'white' : 'black'})</span>`;
      const bar = document.createElement('span');
      bar.className = 'acc-bar';
      const fill = document.createElement('span');
      fill.className = 'acc-fill';
      fill.style.width = '0%';
      bar.appendChild(fill);
      const valEl = document.createElement('span');
      valEl.className = 'acc-val';
      valEl.textContent = val === null ? '–' : val.toFixed(1) + '%';
      row.append(nm, bar, valEl);
      accWrap.appendChild(row);
      requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = (val || 0) + '%'; }));
    }
    body.appendChild(accWrap);

    // per-player move dots "fingerprint"
    const fg = document.createElement('div');
    fg.className = 'counts-grid';
    for (const [color, name] of [['w', g.white.name], ['b', g.black.name]]) {
      const row = document.createElement('div');
      row.className = 'count-row';
      const label = document.createElement('span');
      label.className = 'cr-label';
      label.textContent = (name.length > 12 ? name.slice(0, 12) + '…' : name);
      const dots = document.createElement('span');
      dots.className = 'cr-dots';
      for (let j = 0; j < g.moves.length; j++) {
        if (g.moves[j].color !== color) continue;
        const c = this.cls[j];
        const d = document.createElement('span');
        d.className = 'cdot';
        d.style.background = c ? CLS_META[c.cls].color : '#333d4a';
        d.title = c ? `${Math.ceil((j + 1) / 2)} ${g.moves[j].san} · ${CLS_META[c.cls].label}` : `${g.moves[j].san}`;
        dots.appendChild(d);
      }
      row.append(label, dots);
      fg.appendChild(row);
    }
    body.appendChild(fg);

    // counts text
    const PLURAL = {
      brilliant: 'brilliants', great: 'greats', best: 'best moves', tricky: 'tricky moves',
      excellent: 'excellent moves', good: 'good moves', inaccuracy: 'inaccuracies', mistake: 'mistakes',
      miss: 'misses', blunder: 'blunders', forced: 'forced', mate: 'mates',
    };
    const counts = document.createElement('div');
    counts.className = 'counts-grid';
    for (const [color, name] of [['w', g.white.name], ['b', g.black.name]]) {
      const parts = [];
      for (const k of ['brilliant', 'great', 'best', 'tricky', 'excellent', 'inaccuracy', 'mistake', 'miss', 'blunder']) {
        const n = (s.counts[color] && s.counts[color][k]) || 0;
        if (n) parts.push(`<span style="color:${CLS_META[k].color}">${n} ${PLURAL[k]}</span>`);
      }
      if (!parts.length) parts.push('<span class="muted">flawless so far</span>');
      const row = document.createElement('div');
      row.className = 'count-row';
      row.innerHTML = `<span class="cr-label">${color === 'w' ? 'White' : 'Black'}</span><span>${parts.join(' · ')}</span>`;
      counts.appendChild(row);
    }
    body.appendChild(counts);

    // verdict
    const v = document.createElement('p');
    v.className = 'verdict';
    let text = '';
    const accW = s.accuracy.w, accB = s.accuracy.b;
    if (accW !== null && accB !== null) {
      const better = accW > accB + 1 ? g.white.name : accB > accW + 1 ? g.black.name : null;
      if (better) text += `<b>${better}</b> played the more accurate game (${Math.max(accW, accB).toFixed(1)}% vs ${Math.min(accW, accB).toFixed(1)}%). `;
      else text += 'A tight game. ';
    }
    if (s.sprung) text += `<b>${s.sprung}</b> trap${s.sprung > 1 ? 's' : ''} caught the opponent. `;
    if (s.biggestSwing) {
      const mv = g.moves[s.biggestSwing.ply];
      const who = mv.color === 'w' ? g.white.name : g.black.name;
      text += `The game swung hardest at move <b>${Math.ceil((s.biggestSwing.ply + 1) / 2)} (${mv.san})</b>, a blunder by ${who}.`;
    }
    v.innerHTML = text || 'Analysis complete.';
    body.appendChild(v);
  }
}
