// board.js — chess board rendering, animation, arrows and free-move interaction

import { FILES, parseFen, sqToXY } from './util.js';

const PIECE_IMG = (color, type) => `pieces/${color}${type.toUpperCase()}.svg`;

export class Board {
  constructor(container, opts = {}) {
    this.container = container;
    this.onTryMove = opts.onTryMove || null;
    this.getLegalTargets = opts.getLegalTargets || null;
    this.getPieceInfo = opts.getPieceInfo || null;
    this.onSelect = opts.onSelect || null;
    this.onIllegalMove = opts.onIllegalMove || null;
    this.interactive = false;
    this.movableColor = null;
    this.orientation = 'w';
    this.boardMap = {};
    this.pieceEls = new Map();   // square -> element
    this.selected = null;
    this.legalTargets = new Map(); // toSquare -> {capture}
    this.dragging = null;

    this.el = document.createElement('div');
    this.el.className = 'board';
    container.appendChild(this.el);

    this.squares = new Map();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const d = document.createElement('div');
        const isLight = (x + y) % 2 === 0;
        d.className = 'sq ' + (isLight ? 'light' : 'dark');
        d.style.left = (x * 12.5) + '%';
        d.style.top = (y * 12.5) + '%';
        d.dataset.x = x; d.dataset.y = y;
        d.addEventListener('pointerdown', (e) => this._onSquareDown(e, d));
        this.el.appendChild(d);
        this.squares.set(x + ',' + y, d);
      }
    }

    this.pieceLayer = document.createElement('div');
    this.pieceLayer.className = 'piece-layer';
    this.el.appendChild(this.pieceLayer);

    this.arrowsSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.arrowsSvg.setAttribute('class', 'arrows-svg');
    this.arrowsSvg.setAttribute('viewBox', '0 0 8 8');
    this.el.appendChild(this.arrowsSvg);

    this.dotsLayer = document.createElement('div');
    this.dotsLayer.className = 'dots-layer';
    this.dotsLayer.style.cssText = 'position:absolute;inset:0;z-index:5;pointer-events:none;';
    this.el.appendChild(this.dotsLayer);

    this.ro = new ResizeObserver(() => this._syncSize());
    this.ro.observe(this.el);
    this._syncSize();
    this._renderCoords();
  }

  _syncSize() {
    const w = this.el.clientWidth;
    this.el.style.setProperty('--sq', (w / 8) + 'px');
  }

  _xy(square) { return sqToXY(square, this.orientation === 'b'); }

  _sqEl(square) {
    const { x, y } = this._xy(square);
    return this.squares.get(x + ',' + y);
  }

  /* ---------- orientation ---------- */

  setOrientation(color) {
    if (this.orientation === color) return;
    this.orientation = color;
    // squares are static (checkerboard is 180°-rotation invariant) — only pieces & coords move
    this._renderCoords();
    this.setPosition(this.boardMap);
    this.setLastMove(this._lastMove);
    this.setCheckSquare(this._checkSquare);
  }

  /* ---------- coords ---------- */

  _renderCoords() {
    for (const d of this.el.querySelectorAll('.coord')) d.remove();
    for (let x = 0; x < 8; x++) {
      const bottomSq = this.squares.get(x + ',7');
      const file = this.orientation === 'b' ? FILES[7 - x] : FILES[x];
      this._addCoord(bottomSq, file, 'file');
    }
    for (let y = 0; y < 8; y++) {
      const leftSq = this.squares.get('0,' + y);
      const rank = this.orientation === 'b' ? y + 1 : 8 - y;
      this._addCoord(leftSq, String(rank), 'rank');
    }
  }

  _addCoord(sqEl, text, kind) {
    const c = document.createElement('span');
    c.className = 'coord ' + kind;
    c.textContent = text;
    sqEl.appendChild(c);
  }

  /* ---------- position ---------- */

  setPosition(mapOrFen) {
    const map = typeof mapOrFen === 'string' ? parseFen(mapOrFen) : (mapOrFen || {});
    this._clearSelection();
    // single-move change (or a two-piece castle)? animate the sliding pieces
    if (this._animateTransition(this.boardMap, map)) {
      this.boardMap = map;
      this._updateDraggable();
      this.verify(mapOrFen);
      return;
    }
    this.boardMap = map;
    this.pieceLayer.innerHTML = '';
    this.pieceEls.clear();
    this.setClassBadge(null);
    for (const [square, piece] of Object.entries(map)) {
      const el = this._makePiece(piece, square);
      this.pieceLayer.appendChild(el);
      this.pieceEls.set(square, el);
    }
    this._updateDraggable();
  }

  /** If the map change is exactly one move (plus capture / en-passant / castle),
   *  animate it and return true. Returns false for anything bigger — caller
   *  falls back to a full rebuild. */
  _animateTransition(prev, next) {
    if (!prev || !this.pieceEls.size) return false;
    const froms = [], tos = [];
    for (const s in prev) {
      const a = prev[s], b = next[s];
      if (a && b && a.color === b.color && a.type === b.type) continue; // unchanged
      froms.push(s);
    }
    for (const s in next) {
      const a = prev[s], b = next[s];
      if (a && b && a.color === b.color && a.type === b.type) continue;
      if (b) tos.push(s);
    }
    if (!tos.length || tos.length > 2 || froms.length > tos.length + 1) return false;

    // match each arrival with a departure of the same piece
    const used = new Set();
    const pairs = [];
    for (const t of tos) {
      const p = next[t];
      const src = froms.find((s) => !used.has(s) && prev[s] && prev[s].color === p.color && prev[s].type === p.type);
      if (!src) return false;
      used.add(src);
      pairs.push({ from: src, to: t });
    }
    // leftover departures are the capture victims — fade them out BEFORE the
    // slides re-register movers, otherwise the mover can get faded by mistake
    // (that was the invisible-piece bug)
    const leftovers = [];
    for (const s of froms) {
      if (used.has(s)) continue;
      const q = prev[s];
      const mover = next[pairs[0].to];
      if (!q || !mover || q.color === mover.color) return false;
      const el = this.pieceEls.get(s);
      if (el) leftovers.push({ el, sq: s });
    }
    // all moving pieces must have live elements
    for (const p of pairs) if (!this.pieceEls.get(p.from)) return false;

    for (const p of pairs) this._slideEl(this.pieceEls.get(p.from), p.from, p.to);
    for (const lv of leftovers) {
      this.pieceEls.delete(lv.sq);
      lv.el.classList.add('captured');
      setTimeout(() => lv.el.remove(), 300);
    }
    return true;
  }

  /** slide one piece element to a new square (with capture fade) */
  _slideEl(el, from, to) {
    this.pieceEls.delete(from);
    const victim = this.pieceEls.get(to);
    if (victim) { this.pieceEls.delete(to); victim.classList.add('captured'); setTimeout(() => victim.remove(), 300); }
    el.dataset.square = to;
    el.classList.add('lifted');
    const { x, y } = this._xy(to);
    requestAnimationFrame(() => {
      el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
    });
    setTimeout(() => el.classList.remove('lifted'), 280);
    this.pieceEls.set(to, el);
  }

  _makePiece(piece, square) {
    const el = document.createElement('div');
    el.className = 'piece ' + piece.color;
    el.dataset.square = square;
    const img = document.createElement('img');
    img.src = PIECE_IMG(piece.color, piece.type);
    img.draggable = false;
    img.alt = '';
    el.appendChild(img);
    const { x, y } = this._xy(square);
    el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
    el.addEventListener('pointerdown', (e) => this._onPieceDown(e, el));
    return el;
  }

  _updateDraggable() {
    const canDrag = this.interactive && this.onTryMove;
    for (const [, el] of this.pieceEls) {
      const sq = el.dataset.square;
      const p = this.boardMap[sq];
      el.classList.toggle('draggable', !!(canDrag && p && p.color === this.movableColor));
    }
  }

  /** Animate a single move visually (does not touch state truth; caller syncs after). */
  animateMove(m) {
    // m: {from, to, flags, captured, promotion, color, piece}
    const pieceEl = this.pieceEls.get(m.from);
    if (pieceEl) {
      this.pieceEls.delete(m.from);
      // captured piece at destination (or en-passant square)
      let capSq = null;
      if (m.captured) {
        capSq = (m.flags.includes('e')) ? m.to[0] + m.from[1] : m.to;
      }
      if (capSq && this.pieceEls.get(capSq)) {
        const capEl = this.pieceEls.get(capSq);
        this.pieceEls.delete(capSq);
        capEl.classList.add('captured');
        setTimeout(() => capEl.remove(), 280);
      }
      pieceEl.dataset.square = m.to;
      const { x, y } = this._xy(m.to);
      pieceEl.style.transition = '';
      pieceEl.classList.add('lifted');
      requestAnimationFrame(() => {
        pieceEl.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
      });
      setTimeout(() => pieceEl.classList.remove('lifted'), 300);
      this.pieceEls.set(m.to, pieceEl);
      if (m.promotion) {
        const img = pieceEl.querySelector('img');
        if (img) setTimeout(() => { img.src = PIECE_IMG(m.color, m.promotion); }, 180);
      }
      // castling: also slide the rook
      if (m.flags.includes('k') || m.flags.includes('q')) {
        const rank = m.from[1];
        const rookFrom = (m.flags.includes('k') ? 'h' : 'a') + rank;
        const rookTo = (m.flags.includes('k') ? 'f' : 'd') + rank;
        const rookEl = this.pieceEls.get(rookFrom);
        if (rookEl) {
          this.pieceEls.delete(rookFrom);
          rookEl.dataset.square = rookTo;
          rookEl.classList.add('lifted');
          const rxy = this._xy(rookTo);
          requestAnimationFrame(() => {
            rookEl.style.transform = `translate(${rxy.x * 100}%, ${rxy.y * 100}%)`;
          });
          setTimeout(() => rookEl.classList.remove('lifted'), 300);
          this.pieceEls.set(rookTo, rookEl);
        }
      }
    }
  }

  /** Animate a single move visually and sync the internal board map.
   *  If the moving piece has no element the board was rebuilt elsewhere
   *  (navigation interrupted an async explore/mate-line reply) — a stale
   *  call like that must NOT touch state, or boardMap and the DOM drift apart
   *  and pieces start vanishing. No-op and let the owner of truth repaint. */
  applyMove(m, fenAfter) {
    if (!this.pieceEls.get(m.from)) return;
    this.animateMove(m);
    this.boardMap = parseFen(fenAfter);
    this._updateDraggable();
    this.verify(fenAfter);
  }

  /** Reverse-animate a move that is currently applied on the board (stepping back).
   *  The mover slides home, captured pieces reappear, promotions un-promote,
   *  castling rooks return. Syncs the internal board map to fenAfter. */
  undoMove(m, fenAfter) {
    const el = this.pieceEls.get(m.to);
    if (!el) return;   // stale call after a rebuild elsewhere — leave state alone

    // the mover vacates its square bookkeeping-wise BEFORE the captured
    // piece reappears there (they share the square for a moment)
    this.pieceEls.delete(m.to);

    // captured piece reappears on its square (en-passant: beside the pawn)
    if (m.captured) {
      const capSq = (m.flags && m.flags.includes('e')) ? m.to[0] + m.from[1] : m.to;
      if (!this.pieceEls.get(capSq)) {
        const capEl = this._makePiece({ color: m.color === 'w' ? 'b' : 'w', type: m.captured }, capSq);
        capEl.classList.add('restored');
        this.pieceLayer.appendChild(capEl);
        this.pieceEls.set(capSq, capEl);
        // flush the opacity:0 start state synchronously (rAF can get starved
        // in a background tab and leave the piece invisible forever)
        void capEl.offsetWidth;
        capEl.classList.remove('restored');
      }
    }

    // mover slides home
    el.dataset.square = m.from;
    const { x, y } = this._xy(m.from);
    el.classList.add('lifted');
    requestAnimationFrame(() => { el.style.transform = `translate(${x * 100}%, ${y * 100}%)`; });
    setTimeout(() => el.classList.remove('lifted'), 300);
    this.pieceEls.set(m.from, el);

    // promotion: the promoted piece turns back into a pawn as it lands
    if (m.promotion) {
      const img = el.querySelector('img');
      if (img) setTimeout(() => { img.src = PIECE_IMG(m.color, 'p'); }, 150);
    }

    // castling: the rook returns home too
    if (m.flags && (m.flags.includes('k') || m.flags.includes('q'))) {
      const rank = m.from[1];
      const rookFrom = (m.flags.includes('k') ? 'h' : 'a') + rank;
      const rookTo = (m.flags.includes('k') ? 'f' : 'd') + rank;
      const rookEl = this.pieceEls.get(rookTo);
      if (rookEl) {
        this.pieceEls.delete(rookTo);
        rookEl.dataset.square = rookFrom;
        rookEl.classList.add('lifted');
        const rxy = this._xy(rookFrom);
        requestAnimationFrame(() => { rookEl.style.transform = `translate(${rxy.x * 100}%, ${rxy.y * 100}%)`; });
        setTimeout(() => rookEl.classList.remove('lifted'), 300);
        this.pieceEls.set(rookFrom, rookEl);
      }
    }

    this.boardMap = parseFen(fenAfter);
    this._updateDraggable();
    this.verify(fenAfter);
  }

  /** Self-heal: make sure the piece registry and the live DOM still match the
   *  given position (fading capture victims don't count). If anything drifted
   *  — a piece lost mid-animation, a ghost left behind — rebuild from the fen
   *  so the board is always exactly what it should be. */
  verify(fenOrMap) {
    if (!fenOrMap) return true;
    const map = typeof fenOrMap === 'string' ? parseFen(fenOrMap) : fenOrMap;
    const keys = Object.keys(map);
    let ok = keys.length === this.pieceEls.size;
    if (ok) {
      for (const sq of keys) {
        const el = this.pieceEls.get(sq);
        if (!el || el.classList.contains('captured')) { ok = false; break; }  // a registered piece must never be fading
      }
    }
    if (ok) {
      for (const el of this.pieceLayer.children) {
        if (el.classList.contains('captured')) continue;   // mid-fade victim
        const sq = el.dataset.square;
        if (!sq || this.pieceEls.get(sq) !== el) { ok = false; break; }
      }
    }
    if (!ok) { this.setPosition(typeof fenOrMap === 'string' ? fenOrMap : map); return false; }
    return true;
  }

  /** shorten piece slide duration during rapid multi-ply jumps */
  setChainFast(on) { this.pieceLayer.classList.toggle('fast', !!on); }

  /* ---------- highlights ---------- */

  setLastMove(move) {
    this._lastMove = move;
    for (const d of this.el.querySelectorAll('.hl-last')) d.classList.remove('hl-last');
    if (move) {
      this._sqEl(move.from)?.classList.add('hl-last');
      this._sqEl(move.to)?.classList.add('hl-last');
    }
  }

  setCheckSquare(square) {
    this._checkSquare = square;
    for (const d of this.el.querySelectorAll('.hl-check')) d.classList.remove('hl-check');
    if (square) this._sqEl(square)?.classList.add('hl-check');
  }

  clearBest() {
    for (const d of this.el.querySelectorAll('.hl-best')) d.classList.remove('hl-best');
    this.arrowsSvg.innerHTML = '';
  }

  setBest(from, to, color = 'rgba(67, 192, 117, 0.85)', width = 0.115) {
    this.clearBest();
    this._sqEl(from)?.classList.add('hl-best');
    this._drawArrow(from, to, color, width);
  }

  /** Draw one extra arrow (e.g. 2nd/3rd engine line). */
  drawArrow(from, to, color, width = 0.115) {
    this._drawArrow(from, to, color, width);
  }

  /** chess.com-style classification badge shown on a square (destination of
   *  the classified move). spec = { glyph, color, fg } or null to clear. */
  setClassBadge(square, spec) {
    this._badge?.remove();
    this._badge = null;
    if (!square || !spec || !spec.glyph) return;
    const sqEl = this._sqEl(square);
    if (!sqEl) return;
    const b = document.createElement('div');
    b.className = 'sq-badge';
    b.textContent = spec.glyph;
    b.style.background = spec.color;
    b.style.color = spec.fg || '#fff';
    b.style.fontSize = `calc(var(--sq) * ${spec.glyph.length > 1 ? 0.16 : 0.24})`;
    sqEl.appendChild(b);
    this._badge = b;
  }

  _drawArrow(from, to, color, width = 0.115) {
    const a = this._xy(from), b = this._xy(to);
    const x1 = a.x + 0.5, y1 = a.y + 0.5, x2 = b.x + 0.5, y2 = b.y + 0.5;
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const head = 0.34, tailcut = 0.17;
    const ex = x2 - ux * head, ey = y2 - uy * head;    // stop before head
    const sx = x1 + ux * tailcut, sy = y1 + uy * tailcut;
    const w = width;
    const px = -uy, py = ux;

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('opacity', '0.95');

    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', sx); line.setAttribute('y1', sy);
    line.setAttribute('x2', ex); line.setAttribute('y2', ey);
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', w);
    line.setAttribute('stroke-linecap', 'round');
    g.appendChild(line);

    const headEl = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    const hx = x2 - ux * 0.04, hy = y2 - uy * 0.04;
    const hw = 0.26, hb = 0.34;
    headEl.setAttribute('points', [
      hx + ',' + hy,
      (hx - ux * hb - px * hw) + ',' + (hy - uy * hb - py * hw),
      (hx - ux * hb + px * hw) + ',' + (hy - uy * hb + py * hw),
    ].join(' '));
    headEl.setAttribute('fill', color);
    g.appendChild(headEl);

    this.arrowsSvg.appendChild(g);
  }

  /* ---------- interaction ---------- */

  setInteractive(color) {
    this.interactive = !!color;
    this.movableColor = color || null;
    if (!this.interactive) this._clearSelection();
    this._updateDraggable();
  }

  _onSquareDown(e, sqEl) {
    const x = +sqEl.dataset.x, y = +sqEl.dataset.y;
    const target = this.orientation === 'b'
      ? FILES[7 - x] + (y + 1)
      : FILES[x] + (8 - y);
    if (this.selected) {
      const selPiece = this.boardMap[this.selected];
      if (this.movableColor && this.legalTargets.has(target)) {
        this.onTryMove && this.onTryMove(this.selected, target);
      } else if (this.movableColor && selPiece && selPiece.color === this.movableColor
                 && target !== this.selected
                 && (this.boardMap[target] || selPiece.type === 'k')) {
        // capture attempt on a protected piece / king stepping into attack
        this.onIllegalMove && this.onIllegalMove(this.selected, target);
      }
      this._clearSelection();
    }
  }

  _onPieceDown(e, pieceEl) {
    if (!this.getLegalTargets) return;
    e.preventDefault();
    const sq = pieceEl.dataset.square;
    const p = this.boardMap[sq];
    if (!p) return;

    // always allow inspection: legal moves + what the piece attacks/defends
    this._select(sq);

    // dragging is only for the movable color (explore mode)
    if (!this.movableColor || !this.onTryMove || p.color !== this.movableColor) return;

    // start drag
    const boardRect = this.el.getBoundingClientRect();
    const sqSize = boardRect.width / 8;
    pieceEl.classList.add('dragging');
    const move = (ev) => {
      const px = ev.clientX - boardRect.left - sqSize / 2;
      const py = ev.clientY - boardRect.top - sqSize / 2;
      pieceEl.style.transform = `translate(${px}px, ${py}px)`;
    };
    move(e);
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      pieceEl.classList.remove('dragging');
      const x = Math.floor((ev.clientX - boardRect.left) / sqSize);
      const y = Math.floor((ev.clientY - boardRect.top) / sqSize);
      const target = this.orientation === 'b'
        ? FILES[7 - x] + (y + 1)
        : FILES[x] + (8 - y);
      // restore base transform first
      const { x: bx, y: by } = this._xy(sq);
      pieceEl.style.transform = `translate(${bx * 100}%, ${by * 100}%)`;
      if (target && target !== sq && this.legalTargets.has(target)) {
        this.onTryMove(sq, target);
      } else if (target && target !== sq && (this.boardMap[target] || p.type === 'k')) {
        this.onIllegalMove && this.onIllegalMove(sq, target);
      }
      this._clearSelection();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  _select(sq) {
    this._clearSelection();
    this.selected = sq;
    this._sqEl(sq)?.classList.add('hl-select');
    // ask controller for legal targets
    const targets = this.getLegalTargets ? this.getLegalTargets(sq) : [];
    this.legalTargets = new Map(targets.map(t => [t.to, t]));
    this._info = this.getPieceInfo ? (this.getPieceInfo(sq) || null) : null;
    this._renderDots();
    this._renderRings();
    if (this.onSelect) this.onSelect(this._info);
  }

  _clearSelection() {
    if (this.selected) this._sqEl(this.selected)?.classList.remove('hl-select');
    this.selected = null;
    this.legalTargets = new Map();
    this._info = null;
    this._renderDots();
    this._renderRings();
  }

  _renderDots() {
    this.dotsLayer.innerHTML = '';
    for (const [to, t] of this.legalTargets) {
      const { x, y } = this._xy(to);
      const d = document.createElement('div');
      d.className = t.capture ? 'move-dot-cap' : 'move-dot';
      d.style.left = (x * 12.5) + '%';
      d.style.top = (y * 12.5) + '%';
      this.dotsLayer.appendChild(d);
    }
  }

  /** green rings on squares this piece defends, red rings on enemies it attacks */
  _renderRings() {
    for (const d of this.dotsLayer.querySelectorAll('.ring')) d.remove();
    if (!this._info) return;
    const add = (square, cls) => {
      const { x, y } = this._xy(square);
      const d = document.createElement('div');
      d.className = 'ring ' + cls;
      d.style.left = (x * 12.5) + '%';
      d.style.top = (y * 12.5) + '%';
      this.dotsLayer.appendChild(d);
    };
    for (const s of this._info.defended || []) add(s, 'ring-defend');
    for (const s of this._info.attacked || []) add(s, 'ring-attack');
  }
}
