// util.js — shared helpers

export const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
export const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'];

export const PIECE_GLYPHS = {
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

// solid glyphs used for BOTH colors (color applied via CSS)
export const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

export function sq(f, r) { return f + r; }           // 'e','4' -> 'e4'
export function fileOf(s) { return s[0]; }
export function rankOf(s) { return s[1]; }

export function sqToXY(square, flipped) {
  const f = FILES.indexOf(square[0]);
  const r = +square[1];
  return flipped
    ? { x: 7 - f, y: r - 1 }
    : { x: f, y: 8 - r };
}

export function xyToSq(x, y, flipped) {
  if (x < 0 || x > 7 || y < 0 || y > 7) return null;
  return flipped
    ? FILES[7 - x] + (y + 1)
    : FILES[x] + (8 - y);
}

/** Parse FEN board part into { 'e4': {type:'n', color:'b'}, ... } */
export function parseFen(fen) {
  const board = {};
  const rows = fen.split(' ')[0].split('/');
  for (let i = 0; i < 8; i++) {
    let file = 0;
    for (const ch of rows[7 - i]) {          // rows[0] is rank 8
      if (/\d/.test(ch)) { file += +ch; continue; }
      const sqName = FILES[file] + (i + 1);
      board[sqName] = {
        type: ch.toLowerCase(),
        color: ch === ch.toUpperCase() ? 'w' : 'b',
      };
      file++;
    }
  }
  return board;
}

export function fenTurn(fen) { return fen.split(' ')[1] === 'b' ? 'b' : 'w'; }

/**
 * Squares attacked BY the piece standing on `square` (color given).
 * Pure geometry — ignores legality (pins etc.), perfect for fork spotting.
 */
export function attacksFrom(board, square) {
  const p = board[square];
  if (!p) return [];
  const f = FILES.indexOf(square[0]);
  const r = +square[1];
  const out = [];
  const push = (x, y) => {
    if (x >= 0 && x <= 7 && y >= 1 && y <= 8) out.push(FILES[x] + y);
  };
  const dir = p.color === 'w' ? 1 : -1;
  if (p.type === 'p') {
    push(f - 1, r + dir); push(f + 1, r + dir);
  } else if (p.type === 'n') {
    for (const [dx, dy] of [[1,2],[2,1],[-1,2],[-2,1],[1,-2],[2,-1],[-1,-2],[-2,-1]]) push(f + dx, r + dy);
  } else if (p.type === 'k') {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) push(f + dx, r + dy);
  } else {
    const rays = [];
    if (p.type === 'r' || p.type === 'q') rays.push([1,0],[-1,0],[0,1],[0,-1]);
    if (p.type === 'b' || p.type === 'q') rays.push([1,1],[1,-1],[-1,1],[-1,-1]);
    for (const [dx, dy] of rays) {
      let x = f + dx, y = r + dy;
      while (x >= 0 && x <= 7 && y >= 1 && y <= 8) {
        out.push(FILES[x] + y);
        if (board[FILES[x] + y]) break;
        x += dx; y += dy;
      }
    }
  }
  return out;
}

/** Fork check: does the piece on `square` attack ≥2 valuable targets (or the king)? */
export function detectFork(board, square) {
  const p = board[square];
  if (!p || p.type === 'k' || p.type === 'q') return false; // king forks are rare labels; queen forks kept? too noisy — allow knight/b/p/r
  const attacked = attacksFrom(board, square).filter(s => board[s] && board[s].color !== p.color);
  const vals = attacked.map(s => board[s].type === 'k' ? 99 : VAL[board[s].type]);
  const kingIdx = attacked.findIndex(s => board[s].type === 'k');
  if (kingIdx >= 0 && attacked.length >= 2) return true;
  const sorted = vals.slice().sort((a, b) => b - a);
  return sorted.length >= 2 && sorted[0] >= 3 && sorted[1] >= 3;
}

/** lichess-style win probability (in %, white POV) */
export function winPct(cp) {
  const c = Math.max(-1500, Math.min(1500, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

/** convert engine "score cp X" / "score mate N" (mover POV) into white-POV centipawns (mate ~ ±10000-ish) */
export function scoreToWhiteCp(score, turn) {
  let cp;
  if (score.type === 'mate') {
    cp = score.value > 0 ? 100000 - 100 * score.value : -100000 - 100 * score.value;
    // clamp magnitude to keep sigmoid sane
    if (cp > 12000) cp = 12000; else if (cp < -12000) cp = -12000;
  } else {
    cp = score.value;
  }
  return turn === 'w' ? cp : -cp;
}

export function formatEval(cpWhite, mateWhite) {
  if (mateWhite !== null && mateWhite !== undefined) {
    if (mateWhite === 0) return '#';
    return (mateWhite > 0 ? '+M' : '-M') + Math.abs(mateWhite);
  }
  const v = cpWhite / 100;
  const s = (v > 0 ? '+' : v < 0 ? '' : '') + v.toFixed(1);
  return s === '+0.0' || s === '0.0' ? '0.0' : s;
}

export function formatClock(seconds) {
  if (seconds === null || seconds === undefined) return '–:––';
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return m + ':' + String(r).padStart(2, '0');
}

export function timeClassLabel(tc) {
  return { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', daily: 'Daily' }[tc] || tc;
}

export function fmtDate(epoch) {
  const d = new Date(epoch * 1000);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtTime(epoch) {
  const d = new Date(epoch * 1000);
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function fmtTimeControl(tc) {
  if (!tc) return '';
  if (tc.includes('/')) return 'daily'; // 1/259200 style: N moves per period
  if (tc === '600' || /^\d+$/.test(tc)) {
    // simple seconds value
    const n = +tc;
    if (n >= 60) return (n / 60) + ' min';
    return n + 's';
  }
  const parts = tc.split('+').map(p => +p);
  let base;
  if (parts[0] >= 60) base = Math.round(parts[0] / 60) + ' min'; else base = parts[0] + 's';
  return base + '+' + parts[1] + 's';
}

export function $sel(id) { return document.getElementById(id); }

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export const CLS_META = {
  brilliant:  { icon: '!!', label: 'Brilliant',    color: 'var(--brilliant)', fg: '#ffffff', desc: 'A sacrifice that works. The engine confirms it.' },
  great:      { icon: '!',  label: 'Great move',  color: '#4f9cf0',        fg: '#ffffff', desc: 'The only good move here, everything else was clearly worse.' },
  best:       { icon: '★',  label: 'Best move',    color: 'var(--best)',     fg: '#ffffff', desc: 'The engine\'s top choice.' },
  tricky:     { icon: '¿',  label: 'Tricky move',  color: '#b57ce8',        fg: '#ffffff', desc: 'Sets a trap, the natural-looking replies lose material.' },
  excellent:   { icon: '✓', label: 'Excellent',    color: '#69d6a5',        fg: '#0e2a1c', desc: 'A strong move.' },
  good:       { icon: '✓',  label: 'Good',         color: '#b9c4cf',        fg: '#1c2430', desc: 'A perfectly reasonable move.' },
  forced:     { icon: '⇒',  label: 'Forced',       color: '#9aa6b5',        fg: '#1c2430', desc: 'The only legal move, no real choice.' },
  inaccuracy: { icon: '?!', label: 'Inaccuracy',   color: 'var(--inacc)',   fg: '#332d09', desc: 'A bit loose, a better move existed.' },
  mistake:    { icon: '?',  label: 'Mistake',      color: 'var(--mistake)', fg: '#ffffff', desc: 'A clear mistake, this lost material or an advantage.' },
  miss:       { icon: '✕',  label: 'Miss',         color: 'var(--blunder)', fg: '#ffffff', desc: 'Missed a win, a forced mate or decisive tactic was available.' },
  blunder:    { icon: '??', label: 'Blunder',      color: 'var(--blunder)', fg: '#ffffff', desc: 'A serious error, this swung the game.' },
  mate:       { icon: '#',  label: 'Checkmate',    color: '#f0b64a',       fg: '#221a06', desc: 'Checkmate, the game ends here.' },
  none:       { icon: '',   label: '—',            color: 'var(--muted)',   fg: '#ffffff', desc: '' },
};

/** glyph shown inside a classification badge — always the move's grade icon
 *  (!!, !, ★, ¿, ?!, ?, ✕, ??, #, ⇒), chess.com-style colored by class. */
export function clsBadgeGlyph(cls) {
  return (CLS_META[cls] && CLS_META[cls].icon) || '';
}
