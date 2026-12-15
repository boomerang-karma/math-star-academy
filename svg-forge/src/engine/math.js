// math.js — deterministic helpers shared by every engine module.
// No DOM, no network, no randomness that isn't seeded: the same input
// always produces the same character, the same simulation, the same frame.

export const PPM = 100; // pixels per metre. 1 m = 100 px everywhere in the engine.

export function hashString(s) {
  // FNV-1a 32-bit. Stable across browsers and Node.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function makeRng(seed) {
  // mulberry32: tiny, fast, good enough for procedural variation.
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
  };
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const fmt = (n) => (Math.round(n * 10) / 10).toString();

export function uid(prefix = 'id') {
  return prefix + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
}

// ---------- SVG path builders (take {x,y} points) ----------

export function polyPath(pts, closed = false) {
  if (!pts.length) return '';
  let d = 'M' + fmt(pts[0].x) + ' ' + fmt(pts[0].y);
  for (let i = 1; i < pts.length; i++) d += 'L' + fmt(pts[i].x) + ' ' + fmt(pts[i].y);
  return closed ? d + 'Z' : d;
}

export function smoothPath(pts, closed = false) {
  // Catmull-Rom spline converted to cubic Béziers. Passes through every point.
  const n = pts.length;
  if (n < 3) return polyPath(pts, closed);
  const P = (i) => (closed ? pts[(i + n) % n] : pts[clamp(i, 0, n - 1)]);
  let d = 'M' + fmt(P(0).x) + ' ' + fmt(P(0).y);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    const c1x = p1.x + (p2.x - p0.x) / 6, c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6, c2y = p2.y - (p3.y - p1.y) / 6;
    d += 'C' + fmt(c1x) + ' ' + fmt(c1y) + ' ' + fmt(c2x) + ' ' + fmt(c2y) + ' ' + fmt(p2.x) + ' ' + fmt(p2.y);
  }
  return closed ? d + 'Z' : d;
}

// ---------- colour helpers ----------

export function hexToRgb(hex) {
  let h = String(hex || '#888').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return [136, 136, 136];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r, g, b) {
  const c = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

export function mixColor(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t));
}

// amt in [-1, 1]: negative darkens toward black, positive lightens toward white.
export function shade(hex, amt) {
  return amt < 0 ? mixColor(hex, '#000000', -amt) : mixColor(hex, '#ffffff', amt);
}

export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

// ---------- geometry ----------

export function simplifyStroke(pts, spacing) {
  // Resample a freehand polyline to (roughly) uniform spacing along its length.
  if (pts.length < 2) return pts.slice();
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    let ax = pts[i - 1].x, ay = pts[i - 1].y;
    const bx = pts[i].x, by = pts[i].y;
    let seg = Math.hypot(bx - ax, by - ay);
    while (carry + seg >= spacing) {
      const t = (spacing - carry) / seg;
      ax = ax + (bx - ax) * t;
      ay = ay + (by - ay) * t;
      out.push({ x: ax, y: ay });
      seg = Math.hypot(bx - ax, by - ay);
      carry = 0;
    }
    carry += seg;
  }
  const end = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(end.x - tail.x, end.y - tail.y) > spacing * 0.35) out.push({ x: end.x, y: end.y });
  return out;
}

export function strokeLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return L;
}

export function signedArea(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
