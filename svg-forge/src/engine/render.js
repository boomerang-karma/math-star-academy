// render.js — physics bodies → live SVG.
//
// Each skin op creates its SVG nodes ONCE; per frame we only rewrite a few
// attributes (path d / transform). Rigid-ish parts (heads, boxes, wings) are
// drawn in local coordinates and moved with a single transform.

import { fmt, smoothPath, polyPath, shade, luminance } from './math.js';

const NS = 'http://www.w3.org/2000/svg';
export function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
const deg = (r) => (r * 180) / Math.PI;

function centroidOf(ps) {
  let x = 0, y = 0;
  for (const p of ps) { x += p.x; y += p.y; }
  return { x: x / ps.length, y: y / ps.length };
}

function taperPath(pts, w, taper) {
  const n = pts.length;
  if (n < 2) return '';
  const L = [], R = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    const hw = (w / 2) * (1 - taper * (i / (n - 1)));
    L.push({ x: pts[i].x - dy * hw, y: pts[i].y + dx * hw });
    R.push({ x: pts[i].x + dy * hw, y: pts[i].y - dx * hw });
  }
  return smoothPath([...L, ...R.reverse()], true);
}

// ------------------------------------------------------------ faces & heads

function inkFor(fill) { return luminance(fill) < 0.33 ? '#f4f4f4' : '#2b2424'; }

export function drawFace(g, r, op, fill) {
  const ink = inkFor(fill || '#ffffff');
  const n = Math.max(0, Math.min(6, op.eyes ?? 2));
  let eyes;
  if (n === 1) eyes = [[0.28, -0.12, 0.34]];
  else if (n === 2) eyes = [[0.0, -0.15, 0.22], [0.5, -0.15, 0.22]];
  else if (n === 3) eyes = [[-0.14, -0.06, 0.18], [0.28, -0.34, 0.18], [0.64, -0.06, 0.18]];
  else eyes = Array.from({ length: n }, (_, i) => { const a = -2.6 + (i / (n - 1)) * 2.2; return [0.25 + Math.cos(a) * 0.45, Math.sin(a) * 0.4 + 0.05, 0.14]; });
  const robot = op.style === 'box';
  const mood = op.mood || 'happy';
  for (const [ex, ey, es] of eyes) {
    const cx = ex * r, cy = ey * r, er = es * r;
    if (robot) {
      el('rect', { x: fmt(cx - er), y: fmt(cy - er * 0.7), width: fmt(er * 2), height: fmt(er * 1.4), rx: fmt(er * 0.3), fill: '#1b1f2a' }, g);
      el('rect', { x: fmt(cx - er * 0.7), y: fmt(cy - er * 0.4), width: fmt(er * 1.4), height: fmt(er * 0.8), rx: fmt(er * 0.2), fill: op.accent || '#4cc9f0' }, g);
      continue;
    }
    el('circle', { cx: fmt(cx), cy: fmt(cy), r: fmt(er), fill: '#ffffff', stroke: ink, 'stroke-width': fmt(Math.max(1, r * 0.04)) }, g);
    el('circle', { cx: fmt(cx + er * 0.3), cy: fmt(cy + er * 0.05), r: fmt(er * 0.52), fill: op.eye || '#1d1d1f' }, g);
    el('circle', { cx: fmt(cx + er * 0.45), cy: fmt(cy - er * 0.18), r: fmt(er * 0.17), fill: '#ffffff' }, g);
    if (mood === 'sleepy') el('path', { d: `M${fmt(cx - er * 1.05)} ${fmt(cy + er * 0.05)}A${fmt(er * 1.05)} ${fmt(er * 1.05)} 0 0 1 ${fmt(cx + er * 1.05)} ${fmt(cy + er * 0.05)}Z`, fill: fill, stroke: ink, 'stroke-width': fmt(Math.max(1, r * 0.04)) }, g);
    if (mood === 'angry') el('path', { d: `M${fmt(cx - er)} ${fmt(cy - er * 1.5)}L${fmt(cx + er)} ${fmt(cy - er * 0.85)}`, stroke: ink, 'stroke-width': fmt(r * 0.08), 'stroke-linecap': 'round' }, g);
    if (mood === 'sad') el('path', { d: `M${fmt(cx - er)} ${fmt(cy - er * 0.9)}L${fmt(cx + er)} ${fmt(cy - er * 1.5)}`, stroke: ink, 'stroke-width': fmt(r * 0.07), 'stroke-linecap': 'round' }, g);
    if (mood === 'surprised') el('path', { d: `M${fmt(cx - er)} ${fmt(cy - er * 1.4)}Q${fmt(cx)} ${fmt(cy - er * 2)} ${fmt(cx + er)} ${fmt(cy - er * 1.4)}`, stroke: ink, fill: 'none', 'stroke-width': fmt(r * 0.06), 'stroke-linecap': 'round' }, g);
  }
  if (mood === 'cool' && eyes.length) {
    const xs = eyes.map((e) => e[0] * r), y = eyes[0][1] * r, er = eyes[0][2] * r * 1.25;
    const x0 = Math.min(...xs) - er, x1 = Math.max(...xs) + er;
    el('rect', { x: fmt(x0), y: fmt(y - er * 0.75), width: fmt(x1 - x0), height: fmt(er * 1.4), rx: fmt(er * 0.5), fill: '#1b1b22' }, g);
    el('rect', { x: fmt(x0 + er * 0.3), y: fmt(y - er * 0.5), width: fmt(er * 0.9), height: fmt(er * 0.3), rx: fmt(er * 0.15), fill: '#ffffff', opacity: 0.5 }, g);
  }
  const mx = robot ? 0.25 : 0.27, mw = robot ? 0.28 : 0.26, my = 0.36;
  const sw = fmt(Math.max(1.2, r * 0.07));
  const m = (d) => el('path', { d, stroke: ink, fill: 'none', 'stroke-width': sw, 'stroke-linecap': 'round' }, g);
  const X = (v) => fmt((mx + v) * r), Y = (v) => fmt((my + v) * r);
  switch (mood) {
    case 'sad': m(`M${X(-mw)} ${Y(0.12)}Q${X(0)} ${Y(-0.1)} ${X(mw)} ${Y(0.12)}`); break;
    case 'angry': m(`M${X(-mw)} ${Y(0.08)}Q${X(0)} ${Y(-0.04)} ${X(mw)} ${Y(0.08)}`); break;
    case 'surprised': el('ellipse', { cx: X(0), cy: Y(0.06), rx: fmt(r * 0.09), ry: fmt(r * 0.13), fill: ink }, g); break;
    case 'sleepy': m(`M${X(-mw * 0.5)} ${Y(0.05)}L${X(mw * 0.5)} ${Y(0.05)}`); break;
    case 'cool': m(`M${X(-mw * 0.6)} ${Y(0.06)}Q${X(0.05)} ${Y(0.14)} ${X(mw)} ${Y(-0.02)}`); break;
    case 'shy':
      el('ellipse', { cx: fmt(-0.12 * r), cy: fmt(0.12 * r), rx: fmt(r * 0.13), ry: fmt(r * 0.07), fill: '#ff8fab', opacity: 0.7 }, g);
      el('ellipse', { cx: fmt(0.62 * r), cy: fmt(0.12 * r), rx: fmt(r * 0.13), ry: fmt(r * 0.07), fill: '#ff8fab', opacity: 0.7 }, g);
      m(`M${X(-mw * 0.4)} ${Y(0.03)}Q${X(0)} ${Y(0.12)} ${X(mw * 0.4)} ${Y(0.03)}`); break;
    default: m(`M${X(-mw)} ${Y(-0.04)}Q${X(0)} ${Y(0.2)} ${X(mw)} ${Y(-0.04)}`);
  }
}

function drawEars(g, r, kind, fill, line, front) {
  if (!kind || kind === 'none') return;
  const s = { fill, stroke: line, 'stroke-width': fmt(Math.max(1, r * 0.05)), 'stroke-linejoin': 'round' };
  const angs = [-118, -62].map((a) => (a * Math.PI) / 180);
  if (front) {
    if (kind === 'floppy') el('ellipse', { cx: fmt(-0.55 * r), cy: fmt(0.15 * r), rx: fmt(0.26 * r), ry: fmt(0.62 * r), transform: `rotate(18 ${fmt(-0.55 * r)} ${fmt(0.15 * r)})`, ...s, fill: shade(fill, -0.15) }, g);
    return;
  }
  for (const a of angs) {
    const c = Math.cos(a), sn = Math.sin(a);
    if (kind === 'pointy') {
      const b1 = a - 0.35, b2 = a + 0.35;
      el('path', { d: `M${fmt(Math.cos(b1) * 0.82 * r)} ${fmt(Math.sin(b1) * 0.82 * r)}L${fmt(c * 1.5 * r)} ${fmt(sn * 1.5 * r)}L${fmt(Math.cos(b2) * 0.82 * r)} ${fmt(Math.sin(b2) * 0.82 * r)}Z`, ...s }, g);
    } else if (kind === 'long') {
      el('ellipse', { cx: fmt(c * 1.35 * r), cy: fmt(sn * 1.35 * r), rx: fmt(0.2 * r), ry: fmt(0.62 * r), transform: `rotate(${fmt(deg(a) + 90)} ${fmt(c * 1.35 * r)} ${fmt(sn * 1.35 * r)})`, ...s }, g);
    } else if (kind === 'round' || kind === 'big') {
      el('circle', { cx: fmt(c * 0.88 * r), cy: fmt(sn * 0.88 * r), r: fmt((kind === 'big' ? 0.5 : 0.34) * r), ...s }, g);
      el('circle', { cx: fmt(c * 0.88 * r), cy: fmt(sn * 0.88 * r), r: fmt((kind === 'big' ? 0.3 : 0.18) * r), fill: shade(fill, 0.35) }, g);
    }
  }
}

function drawHorns(g, r, n, top = 1) {
  if (!n) return;
  const span = n === 1 ? [0] : Array.from({ length: n }, (_, i) => -0.55 + (1.1 * i) / (n - 1));
  for (const o of span) {
    const a = -Math.PI / 2 + o * 0.9 + 0.1;
    const b1 = a - 0.22, b2 = a + 0.22;
    const R0 = 0.85 * r * top, R1 = (n === 1 ? 1.75 : 1.55) * r * top;
    const tip = { x: Math.cos(a + 0.25) * R1, y: Math.sin(a + 0.25) * R1 };
    el('path', {
      d: `M${fmt(Math.cos(b1) * R0)} ${fmt(Math.sin(b1) * R0)}Q${fmt(Math.cos(a) * R1 * 0.75)} ${fmt(Math.sin(a) * R1 * 0.75 - 0.1 * r)} ${fmt(tip.x)} ${fmt(tip.y)}L${fmt(Math.cos(b2) * R0)} ${fmt(Math.sin(b2) * R0)}Z`,
      fill: '#f3e9d2', stroke: '#8a7a5c', 'stroke-width': fmt(Math.max(1, r * 0.04)), 'stroke-linejoin': 'round',
    }, g);
  }
}

function drawHat(g, r, hat, accent, topY = -r) {
  if (!hat || hat === 'none') return;
  const sw = fmt(Math.max(1, r * 0.04));
  const dark = shade(accent, -0.4);
  const t = topY;
  const P = (d, fill) => el('path', { d, fill, stroke: dark, 'stroke-width': sw, 'stroke-linejoin': 'round' }, g);
  const f = (v) => fmt(v * r);
  const ty = (v) => fmt(t + v * r);
  switch (hat) {
    case 'wizard':
    case 'witch': {
      const c = hat === 'witch' ? '#2b2d42' : accent;
      P(`M${f(-0.8)} ${ty(0.25)}Q${f(-0.2)} ${ty(-0.6)} ${f(-0.15)} ${ty(-1.55)}Q${f(0.35)} ${ty(-0.9)} ${f(0.8)} ${ty(0.25)}Z`, c);
      el('ellipse', { cx: '0', cy: ty(0.25), rx: f(hat === 'witch' ? 1.25 : 1.05), ry: f(0.2), fill: shade(c, -0.1), stroke: dark, 'stroke-width': sw }, g);
      if (hat === 'wizard') P(`M${f(0.05)} ${ty(-0.55)}l${f(0.08)} ${f(0.16)}l${f(0.17)} ${f(0.02)}l${f(-0.13)} ${f(0.11)}l${f(0.05)} ${f(0.17)}l${f(-0.17)} ${f(-0.09)}l${f(-0.15)} ${f(0.09)}l${f(0.04)} ${f(-0.17)}l${f(-0.13)} ${f(-0.12)}l${f(0.17)} ${f(-0.01)}Z`, '#ffd166');
      break;
    }
    case 'top':
      P(`M${f(-0.58)} ${ty(0.2)}L${f(-0.55)} ${ty(-0.95)}L${f(0.55)} ${ty(-0.95)}L${f(0.58)} ${ty(0.2)}Z`, '#2b2d42');
      el('rect', { x: f(-0.57), y: ty(-0.08), width: f(1.14), height: f(0.2), fill: accent }, g);
      el('ellipse', { cx: '0', cy: ty(0.2), rx: f(0.95), ry: f(0.16), fill: '#2b2d42', stroke: dark, 'stroke-width': sw }, g);
      break;
    case 'cowboy':
      P(`M${f(-0.55)} ${ty(0.2)}Q${f(-0.55)} ${ty(-0.75)} ${f(0)} ${ty(-0.65)}Q${f(0.55)} ${ty(-0.75)} ${f(0.55)} ${ty(0.2)}Z`, '#9c6644');
      P(`M${f(-1.2)} ${ty(0.05)}Q${f(0)} ${ty(0.5)} ${f(1.2)} ${ty(0.05)}Q${f(0)} ${ty(0.3)} ${f(-1.2)} ${ty(0.05)}Z`, '#7f5539');
      break;
    case 'cap':
      P(`M${f(-0.92)} ${ty(0.42)}A${f(0.92)} ${f(0.85)} 0 0 1 ${f(0.92)} ${ty(0.42)}Z`, accent);
      el('ellipse', { cx: f(0.95), cy: ty(0.4), rx: f(0.55), ry: f(0.13), fill: shade(accent, -0.15), stroke: dark, 'stroke-width': sw }, g);
      break;
    case 'crown':
      P(`M${f(-0.6)} ${ty(0.25)}L${f(-0.68)} ${ty(-0.45)}L${f(-0.32)} ${ty(-0.12)}L${f(0)} ${ty(-0.6)}L${f(0.32)} ${ty(-0.12)}L${f(0.68)} ${ty(-0.45)}L${f(0.6)} ${ty(0.25)}Z`, '#ffd166');
      el('circle', { cx: '0', cy: ty(0.02), r: f(0.1), fill: '#e63946' }, g);
      break;
    case 'helmet':
      P(`M${f(-1.08)} ${ty(1.05)}A${f(1.08)} ${f(1.08)} 0 0 1 ${f(1.08)} ${ty(1.05)}L${f(1.08)} ${ty(1.2)}L${f(-1.08)} ${ty(1.2)}Z`, '#ced4da');
      el('rect', { x: f(0.1), y: ty(0.75), width: f(0.95), height: f(0.16), rx: f(0.06), fill: '#495057' }, g);
      el('path', { d: `M0 ${ty(-0.05)}L0 ${ty(-0.4)}`, stroke: accent, 'stroke-width': f(0.18), 'stroke-linecap': 'round' }, g);
      break;
    case 'chef':
      el('rect', { x: f(-0.6), y: ty(-0.15), width: f(1.2), height: f(0.4), fill: '#ffffff', stroke: '#adb5bd', 'stroke-width': sw }, g);
      for (const [x, y, rr] of [[-0.45, -0.45, 0.4], [0.45, -0.45, 0.4], [0, -0.7, 0.48]]) el('circle', { cx: f(x), cy: ty(y), r: f(rr), fill: '#ffffff', stroke: '#adb5bd', 'stroke-width': sw }, g);
      break;
    case 'pirate':
      P(`M${f(-1.1)} ${ty(0.3)}Q${f(0)} ${ty(-1.1)} ${f(1.1)} ${ty(0.3)}Q${f(0)} ${ty(0.05)} ${f(-1.1)} ${ty(0.3)}Z`, '#2b2d42');
      el('circle', { cx: '0', cy: ty(-0.2), r: f(0.13), fill: '#f8f9fa' }, g);
      break;
    case 'party':
      P(`M${f(-0.45)} ${ty(0.25)}L${f(0.05)} ${ty(-1.1)}L${f(0.5)} ${ty(0.25)}Z`, accent);
      el('circle', { cx: f(0.05), cy: ty(-1.15), r: f(0.14), fill: '#ffd166' }, g);
      break;
    case 'headband':
      el('rect', { x: f(-1.0), y: ty(0.45), width: f(2.0), height: f(0.22), fill: accent }, g);
      el('path', { d: `M${f(-0.95)} ${ty(0.55)}l${f(-0.5)} ${f(0.15)}M${f(-0.95)} ${ty(0.55)}l${f(-0.45)} ${f(0.38)}`, stroke: accent, 'stroke-width': f(0.13), 'stroke-linecap': 'round' }, g);
      break;
  }
}

function buildHead(g, op) {
  const r = op.r;
  const sw = fmt(Math.max(1.2, r * 0.05));
  const line = op.line;
  if (op.mane) {
    const pts = [];
    for (let i = 0; i < 22; i++) { const a = (i / 22) * Math.PI * 2, rr = i % 2 ? 1.25 * r : 1.55 * r; pts.push({ x: Math.cos(a) * rr - 0.15 * r, y: Math.sin(a) * rr }); }
    el('path', { d: polyPath(pts, true), fill: op.accent, stroke: shade(op.accent, -0.4), 'stroke-width': sw, 'stroke-linejoin': 'round' }, g);
  }
  drawEars(g, r, op.ears, op.fill, line, false);
  drawHorns(g, r, op.horns);
  if (op.style === 'box') {
    el('rect', { x: fmt(-0.95 * r), y: fmt(-0.9 * r), width: fmt(1.9 * r), height: fmt(1.8 * r), rx: fmt(0.25 * r), fill: op.fill, stroke: line, 'stroke-width': sw }, g);
    el('rect', { x: fmt(-0.7 * r), y: fmt(-0.55 * r), width: fmt(1.6 * r), height: fmt(1.1 * r), rx: fmt(0.18 * r), fill: shade(op.fill, -0.18) }, g);
    for (const [x, y] of [[-0.78, -0.75], [0.78, -0.75], [-0.78, 0.75], [0.78, 0.75]]) el('circle', { cx: fmt(x * r), cy: fmt(y * r), r: fmt(0.06 * r), fill: line }, g);
  } else {
    el('circle', { cx: 0, cy: 0, r: fmt(r), fill: op.fill, stroke: line, 'stroke-width': sw }, g);
    el('ellipse', { cx: fmt(-0.35 * r), cy: fmt(-0.45 * r), rx: fmt(0.28 * r), ry: fmt(0.16 * r), fill: '#ffffff', opacity: 0.35, transform: `rotate(-30 ${fmt(-0.35 * r)} ${fmt(-0.45 * r)})` }, g);
  }
  if (op.style === 'animal' && op.snout !== false) {
    el('ellipse', { cx: fmt(0.72 * r), cy: fmt(0.3 * r), rx: fmt(0.5 * r), ry: fmt(0.36 * r), fill: shade(op.fill, 0.25), stroke: line, 'stroke-width': sw }, g);
    el('ellipse', { cx: fmt(1.08 * r), cy: fmt(0.18 * r), rx: fmt(0.13 * r), ry: fmt(0.1 * r), fill: '#2b2424' }, g);
  }
  const faceG = el('g', op.style === 'animal' ? { transform: `translate(${fmt(-0.05 * r)} ${fmt(-0.12 * r)}) scale(0.85)` } : {}, g);
  drawFace(faceG, r, op, op.fill);
  if (op.beak || op.style === 'bird') {
    el('path', { d: `M${fmt(0.82 * r)} ${fmt(-0.08 * r)}L${fmt(1.6 * r)} ${fmt(0.16 * r)}L${fmt(0.8 * r)} ${fmt(0.38 * r)}Z`, fill: op.accent, stroke: shade(op.accent, -0.4), 'stroke-width': sw, 'stroke-linejoin': 'round' }, g);
  }
  drawEars(g, r, op.ears, op.fill, line, true);
  drawHat(g, r, op.hat, op.accent);
  if (op.bubble) el('circle', { cx: fmt(0.1 * r), cy: 0, r: fmt(1.35 * r), fill: '#bde0fe', 'fill-opacity': 0.25, stroke: '#ffffff', 'stroke-width': fmt(r * 0.08) }, g);
}

// ------------------------------------------------------------ op factory

function makeOp(op, g, body) {
  switch (op.t) {
    case 'limb': {
      const under = op.line && !op.taper ? el('path', { fill: 'none', stroke: op.line, 'stroke-width': fmt(op.w + 4), 'stroke-linecap': op.square ? 'butt' : 'round', 'stroke-linejoin': 'round' }, g) : null;
      const path = op.taper
        ? el('path', { fill: op.color, stroke: shade(op.color, -0.35), 'stroke-width': 1.5 }, g)
        : el('path', { fill: 'none', stroke: op.color, 'stroke-width': fmt(op.w), 'stroke-linecap': op.square ? 'butt' : 'round', 'stroke-linejoin': 'round' }, g);
      const joints = op.joint ? op.ps.slice(1, -1).map(() => el('circle', { r: fmt(op.w * 0.62), fill: shade(op.color, -0.25) }, g)) : [];
      const shoe = op.foot ? el('ellipse', { rx: fmt(op.w * 0.78), ry: fmt(op.w * 0.48), fill: shade(op.color, -0.35) }, g) : null;
      return () => {
        const d = op.taper ? taperPath(op.ps, op.w, op.taper) : op.ps.length > 2 ? smoothPath(op.ps) : polyPath(op.ps);
        path.setAttribute('d', d);
        if (under) under.setAttribute('d', d);
        joints.forEach((j, i) => { j.setAttribute('cx', fmt(op.ps[i + 1].x)); j.setAttribute('cy', fmt(op.ps[i + 1].y)); });
        if (shoe) { const f = op.ps[op.ps.length - 1]; shoe.setAttribute('cx', fmt(f.x + body.facing * op.w * 0.35)); shoe.setAttribute('cy', fmt(f.y + op.w * 0.15)); }
      };
    }
    case 'torsoBox': {
      const L = Math.hypot(op.b.x - op.a.x, op.b.y - op.a.y) + op.extra;
      const gg = el('g', {}, g);
      el('rect', { x: fmt(-op.w / 2), y: fmt(-L / 2), width: fmt(op.w), height: fmt(L), rx: fmt(op.w * 0.18), fill: op.fill, stroke: op.line, 'stroke-width': 2.5 }, gg);
      el('rect', { x: fmt(-op.w * 0.28), y: fmt(-L * 0.3), width: fmt(op.w * 0.56), height: fmt(L * 0.28), rx: fmt(op.w * 0.06), fill: shade(op.fill, -0.2) }, gg);
      el('circle', { cx: 0, cy: fmt(-L * 0.16), r: fmt(op.w * 0.1), fill: op.accent }, gg);
      return () => {
        const mx = (op.a.x + op.b.x) / 2, my = (op.a.y + op.b.y) / 2;
        const ang = deg(Math.atan2(op.b.y - op.a.y, op.b.x - op.a.x)) + 90;
        gg.setAttribute('transform', `translate(${fmt(mx)} ${fmt(my)}) rotate(${fmt(ang)}) scale(${body.facing} 1)`);
      };
    }
    case 'head': {
      const gg = el('g', {}, g);
      buildHead(gg, op);
      return () => {
        const ang = Math.atan2(op.p.y - op.ref.y, op.p.x - op.ref.x);
        const base = body.facing > 0 ? op.base : Math.PI - op.base;
        const tilt = deg(ang - base);
        gg.setAttribute('transform', `translate(${fmt(op.p.x)} ${fmt(op.p.y)}) rotate(${fmt(tilt)}) scale(${body.facing} 1)`);
      };
    }
    case 'blob': {
      const path = el('path', { fill: op.fill, stroke: op.line, 'stroke-width': 2.5, 'stroke-linejoin': 'round', opacity: op.opacity ?? 1 }, g);
      const shine = op.shine ? el('ellipse', { fill: '#ffffff', opacity: 0.35 }, g) : null;
      let R0 = 0;
      { const c = centroidOf(op.ps); for (const p of op.ps) R0 += Math.hypot(p.x - c.x, p.y - c.y); R0 /= op.ps.length; }
      return () => {
        path.setAttribute('d', op.straight ? polyPath(op.ps, true) : smoothPath(op.ps, true));
        if (shine) {
          const c = centroidOf(op.ps);
          shine.setAttribute('cx', fmt(c.x - R0 * 0.38)); shine.setAttribute('cy', fmt(c.y - R0 * 0.45));
          shine.setAttribute('rx', fmt(R0 * 0.24)); shine.setAttribute('ry', fmt(R0 * 0.14));
          shine.setAttribute('transform', `rotate(-30 ${fmt(c.x - R0 * 0.38)} ${fmt(c.y - R0 * 0.45)})`);
        }
      };
    }
    case 'face': {
      const gg = el('g', {}, g);
      const faceG = el('g', { transform: `translate(0 ${fmt(-(op.rise || 0))})` }, gg);
      const c0 = centroidOf(op.ps);
      const base = Math.atan2(op.top.y - c0.y, op.top.x - c0.x);
      const R = op.R || op.r;
      drawEars(gg, R, op.ears, '#cccccc', '#555', false);
      drawHorns(gg, R * 0.95, op.horns);
      drawFace(faceG, op.r, { ...op, style: 'round' }, body.genome.colors.body);
      drawHat(gg, R * 0.7, op.hat, op.accent || '#9d4edd', -R * 0.92);
      return () => {
        const c = centroidOf(op.ps);
        const ang = Math.atan2(op.top.y - c.y, op.top.x - c.x);
        const tilt = deg(ang - base);
        gg.setAttribute('transform', `translate(${fmt(c.x)} ${fmt(c.y)}) rotate(${fmt(tilt)}) scale(${body.facing} 1)`);
      };
    }
    case 'circle': {
      const c = el('circle', { r: fmt(op.r), fill: op.fill }, g);
      return () => { c.setAttribute('cx', fmt(op.p.x)); c.setAttribute('cy', fmt(op.p.y)); };
    }
    case 'wing': {
      const gg = el('g', {}, g);
      const L = op.len0;
      el('path', { d: `M0 0Q${fmt(L * 0.45)} ${fmt(-L * 0.42)} ${fmt(L)} 0Q${fmt(L * 0.75)} ${fmt(L * 0.12)} ${fmt(L * 0.62)} ${fmt(L * 0.08)}Q${fmt(L * 0.5)} ${fmt(L * 0.3)} ${fmt(L * 0.32)} ${fmt(L * 0.14)}Q${fmt(L * 0.18)} ${fmt(L * 0.3)} 0 0Z`, fill: op.color, stroke: op.line, 'stroke-width': 2, 'stroke-linejoin': 'round' }, gg);
      return () => {
        const ang = deg(Math.atan2(op.b.y - op.a.y, op.b.x - op.a.x));
        const s = Math.hypot(op.b.x - op.a.x, op.b.y - op.a.y) / L;
        gg.setAttribute('transform', `translate(${fmt(op.a.x)} ${fmt(op.a.y)}) rotate(${fmt(ang)}) scale(${fmt(s)} ${-body.facing})`);
      };
    }
    case 'box': {
      const [c0, c1, , c3] = op.ps;
      const w = Math.hypot(c1.x - c0.x, c1.y - c0.y) + 2 * op.pad;
      const h = Math.hypot(c3.x - c0.x, c3.y - c0.y) + 2 * op.pad;
      const gg = el('g', {}, g);
      const fill = op.style === 'ice' ? '#cfeffd' : op.fill;
      el('rect', { x: fmt(-w / 2), y: fmt(-h / 2), width: fmt(w), height: fmt(h), rx: fmt(op.pad * 0.4), fill, stroke: op.line, 'stroke-width': 2.5, opacity: op.style === 'ice' ? 0.85 : 1 }, gg);
      const ln = shade(op.fill, -0.35);
      if (op.style === 'crate') {
        el('rect', { x: fmt(-w / 2 + 6), y: fmt(-h / 2 + 6), width: fmt(w - 12), height: fmt(h - 12), fill: 'none', stroke: ln, 'stroke-width': 3 }, gg);
        el('path', { d: `M${fmt(-w / 2 + 6)} ${fmt(h / 2 - 6)}L${fmt(w / 2 - 6)} ${fmt(-h / 2 + 6)}`, stroke: ln, 'stroke-width': 4 }, gg);
      } else if (op.style === 'metal') {
        for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) el('circle', { cx: fmt(x * (w / 2 - 8)), cy: fmt(y * (h / 2 - 8)), r: 3, fill: ln }, gg);
      } else if (op.style === 'stone') {
        el('path', { d: `M${fmt(-w * 0.3)} ${fmt(-h / 2)}l${fmt(w * 0.1)} ${fmt(h * 0.3)}l${fmt(-w * 0.08)} ${fmt(h * 0.2)}`, stroke: ln, fill: 'none', 'stroke-width': 2 }, gg);
      } else if (op.style === 'ice') {
        el('path', { d: `M${fmt(-w * 0.3)} ${fmt(-h * 0.3)}l${fmt(w * 0.25)} ${fmt(-h * 0.1)}`, stroke: '#ffffff', 'stroke-width': 4, 'stroke-linecap': 'round' }, gg);
      }
      return () => {
        const cx = (op.ps[0].x + op.ps[1].x + op.ps[2].x + op.ps[3].x) / 4;
        const cy = (op.ps[0].y + op.ps[1].y + op.ps[2].y + op.ps[3].y) / 4;
        const ang = deg(Math.atan2(op.ps[1].y - op.ps[0].y, op.ps[1].x - op.ps[0].x));
        gg.setAttribute('transform', `translate(${fmt(cx)} ${fmt(cy)}) rotate(${fmt(ang)})`);
      };
    }
    case 'spots': {
      const stripes = op.items === 'stripes';
      const nodes = stripes ? [el('path', { stroke: op.color, 'stroke-width': fmt(op.half * 0.22), 'stroke-linecap': 'round', fill: 'none' }, g)] : op.items.map((it) => el('circle', { r: fmt(it.r), fill: op.color }, g));
      return () => {
        const dx = op.b.x - op.a.x, dy = op.b.y - op.a.y, L = Math.hypot(dx, dy) || 1;
        const nx = -dy / L, ny = dx / L;
        if (stripes) {
          let d = '';
          for (const t of [0.15, 0.38, 0.62, 0.85]) {
            const cx = op.a.x + dx * t, cy = op.a.y + dy * t;
            d += `M${fmt(cx + nx * op.half * 0.75)} ${fmt(cy + ny * op.half * 0.75)}L${fmt(cx + nx * op.half * 0.1)} ${fmt(cy + ny * op.half * 0.1)}`;
          }
          nodes[0].setAttribute('d', d);
        } else {
          op.items.forEach((it, i) => {
            nodes[i].setAttribute('cx', fmt(op.a.x + dx * it.t + nx * it.o * op.half));
            nodes[i].setAttribute('cy', fmt(op.a.y + dy * it.t + ny * it.o * op.half));
          });
        }
      };
    }
    case 'ringSpots': {
      const nodes = op.items.map((it) => el('circle', { r: fmt(it.r), fill: op.color }, g));
      return () => {
        const c = centroidOf(op.ps);
        const a0 = Math.atan2(op.top.y - c.y, op.top.x - c.x);
        op.items.forEach((it, i) => {
          nodes[i].setAttribute('cx', fmt(c.x + Math.cos(a0 + it.ang) * it.rr * op.R));
          nodes[i].setAttribute('cy', fmt(c.y + Math.sin(a0 + it.ang) * it.rr * op.R));
        });
      };
    }
    case 'ballMark': {
      const path = el('path', { fill: 'none', stroke: op.color, 'stroke-width': fmt(op.R * 0.2), 'stroke-linecap': 'round', opacity: 0.9 }, g);
      const n = op.ps.length;
      return () => {
        const c = centroidOf(op.ps);
        const a = op.ps[0], b = op.ps[Math.floor(n / 2)], q = op.ps[Math.floor(n / 4)], r = op.ps[Math.floor((3 * n) / 4)];
        const k = 0.78;
        const P = (p) => `${fmt(c.x + (p.x - c.x) * k)} ${fmt(c.y + (p.y - c.y) * k)}`;
        path.setAttribute('d', `M${P(a)}L${P(b)}M${P(q)}L${P(r)}`);
      };
    }
    case 'segBands': {
      const nodes = op.ps.filter((_, i) => i % 2 === 1).map(() => el('circle', { r: fmt(op.w * 0.32), fill: op.color, opacity: 0.8 }, g));
      const pts = op.ps.filter((_, i) => i % 2 === 1);
      return () => nodes.forEach((n, i) => { n.setAttribute('cx', fmt(pts[i].x)); n.setAttribute('cy', fmt(pts[i].y)); });
    }
    case 'stroke': {
      const path = el('path', { fill: op.fill, stroke: op.stroke, 'stroke-width': fmt(op.w), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
      return () => path.setAttribute('d', op.ps.length >= 3 ? smoothPath(op.ps, op.closed) : polyPath(op.ps, op.closed));
    }
  }
  return () => {};
}

// ------------------------------------------------------------ renderer

export class SvgRenderer {
  constructor(layer, overlay, bubbleLayer) {
    this.layer = layer;
    this.overlay = overlay;
    this.bubbleLayer = bubbleLayer || overlay;
    this.items = new Map();
    this.debug = false;
    this.bubbles = [];
    this.debugPath = el('path', { fill: 'none', stroke: '#3a86ff', 'stroke-width': 1.2, opacity: 0.85 }, overlay);
    this.debugDots = el('path', { fill: 'rgba(255,140,0,.25)', stroke: '#fb8500', 'stroke-width': 1 }, overlay);
    this.debugVel = el('path', { fill: 'none', stroke: '#2a9d8f', 'stroke-width': 2.5, 'stroke-linecap': 'round' }, overlay);
    this.highlight = el('rect', { fill: 'none', stroke: '#3a86ff', 'stroke-width': 1.5, 'stroke-dasharray': '6 5', rx: 8, visibility: 'hidden' }, overlay);
    this.selected = null;
  }

  add(body) {
    const g = el('g', { class: 'body', 'data-body': body.id });
    const updaters = body.skin.map((op) => makeOp(op, g, body));
    const dizzy = el('g', { visibility: 'hidden' }, g);
    for (let i = 0; i < 3; i++) el('path', { d: 'M0 -6L1.8 -1.8L6 0L1.8 1.8L0 6L-1.8 1.8L-6 0L-1.8 -1.8Z', fill: '#ffd166', stroke: '#e09f3e', 'stroke-width': 1 }, dizzy);
    this.layer.appendChild(g);
    this.items.set(body, { g, updaters, dizzy });
    for (const u of updaters) u();
    return g;
  }

  refresh(body) { this.remove(body, true); this.add(body); }

  remove(body, keepBubbles) {
    const it = this.items.get(body);
    if (!it) return;
    it.g.remove();
    this.items.delete(body);
    if (!keepBubbles) this.bubbles = this.bubbles.filter((b) => { if (b.body === body) { b.g.remove(); return false; } return true; });
  }

  clear() { for (const b of [...this.items.keys()]) this.remove(b); }

  say(body, text, duration = 2.5) {
    const old = this.bubbles.find((b) => b.body === body);
    if (old) { old.g.remove(); this.bubbles = this.bubbles.filter((b) => b !== old); }
    const lines = wrap(String(text), 24);
    const g = el('g', { class: 'bubble' }, this.bubbleLayer);
    const w = Math.max(...lines.map((l) => l.length)) * 8.4 + 26, h = lines.length * 19 + 16;
    el('path', { d: `M${-w / 2} ${-h}h${w}v${h}h${-w / 2 + 18}l-10 12l-2 -12h${-w / 2 + 6}Z`, fill: '#ffffff', stroke: '#2b2d42', 'stroke-width': 2, 'stroke-linejoin': 'round', transform: 'translate(0 -14)' }, g);
    const t = el('text', { 'font-size': 15, 'font-family': 'ui-rounded, system-ui, sans-serif', fill: '#2b2d42', 'text-anchor': 'middle' }, g);
    lines.forEach((l, i) => { const s = el('tspan', { x: 0, y: -h - 14 + 22 + i * 19 }, t); s.textContent = l; });
    this.bubbles.push({ body, g, until: performance.now() + duration * 1000, h });
  }

  update() {
    const now = performance.now();
    for (const [body, it] of this.items) {
      for (const u of it.updaters) u();
      const stun = body.controller && body.controller.stun > 0;
      it.dizzy.setAttribute('visibility', stun ? 'visible' : 'hidden');
      if (stun) {
        const top = topOf(body);
        const t = now / 1000;
        [...it.dizzy.children].forEach((s, i) => {
          const a = t * 5 + (i * Math.PI * 2) / 3;
          s.setAttribute('transform', `translate(${fmt(top.x + Math.cos(a) * 22)} ${fmt(top.y - 14 + Math.sin(a) * 6)})`);
        });
      }
    }
    this.bubbles = this.bubbles.filter((b) => {
      if (now > b.until || !this.items.has(b.body)) { b.g.remove(); return false; }
      const top = topOf(b.body);
      b.g.setAttribute('transform', `translate(${fmt(top.x)} ${fmt(top.y - 6)})`);
      return true;
    });
    if (this.selected && this.items.has(this.selected)) {
      const bb = this.selected.aabb;
      this.highlight.setAttribute('visibility', 'visible');
      this.highlight.setAttribute('x', fmt(bb.x0 - 8)); this.highlight.setAttribute('y', fmt(bb.y0 - 8));
      this.highlight.setAttribute('width', fmt(bb.x1 - bb.x0 + 16)); this.highlight.setAttribute('height', fmt(bb.y1 - bb.y0 + 16));
    } else this.highlight.setAttribute('visibility', 'hidden');
    this.updateDebug();
  }

  updateDebug() {
    if (!this.debug) { this.debugPath.setAttribute('d', ''); this.debugDots.setAttribute('d', ''); this.debugVel.setAttribute('d', ''); return; }
    let d = '', dots = '', vel = '';
    for (const body of this.items.keys()) {
      for (const s of body.sticks) d += `M${fmt(s.a.x)} ${fmt(s.a.y)}L${fmt(s.b.x)} ${fmt(s.b.y)}`;
      for (const p of body.particles) dots += `M${fmt(p.x - p.r)} ${fmt(p.y)}a${fmt(p.r)} ${fmt(p.r)} 0 1 0 ${fmt(2 * p.r)} 0a${fmt(p.r)} ${fmt(p.r)} 0 1 0 ${fmt(-2 * p.r)} 0`;
      if (body.controller) {
        const c = body.centroid(), v = body.controller.lastVel;
        vel += `M${fmt(c.x)} ${fmt(c.y)}l${fmt(v.x * 0.15)} ${fmt(v.y * 0.15)}`;
      }
    }
    this.debugPath.setAttribute('d', d);
    this.debugDots.setAttribute('d', dots);
    this.debugVel.setAttribute('d', vel);
  }
}

function topOf(body) {
  const h = body.parts.head;
  if (h) return { x: h.x, y: Math.min(h.y - h.r, body.aabb.y0) };
  return { x: (body.aabb.x0 + body.aabb.x1) / 2, y: body.aabb.y0 };
}

export function wrap(text, n) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > n && cur) { lines.push(cur); cur = w; }
    else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

// Static SVG snapshot of a body (for thumbnails & export). Requires the DOM.
export function snapshotSvg(body, size = 160, pad = 14) {
  const tmp = el('svg', { xmlns: NS });
  const layer = el('g', {}, tmp);
  const r = new SvgRenderer(layer, el('g', {}, tmp));
  r.add(body);
  body.updateAabb();
  // include features drawn outside particles (hats, ears) with generous padding
  const bb = body.aabb;
  const extra = (bb.y1 - bb.y0) * 0.35;
  const x0 = bb.x0 - pad - extra * 0.5, y0 = bb.y0 - pad - extra, w = bb.x1 - bb.x0 + 2 * pad + extra, h = bb.y1 - bb.y0 + 2 * pad + extra;
  const s = Math.max(w, h);
  const vx = x0 - (s - w) / 2, vy = y0 - (s - h);
  return `<svg xmlns="${NS}" viewBox="${fmt(vx)} ${fmt(vy)} ${fmt(s)} ${fmt(s)}" width="${size}" height="${size}">${layer.innerHTML}</svg>`;
}

