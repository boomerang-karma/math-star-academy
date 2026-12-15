// builders.js — genome (tiny JSON) → physical Body + SVG skin description.
//
// A genome is the whole character: ~1 KB of JSON. Building is deterministic
// (seeded RNG), so a saved genome always rebuilds the identical character.

import { PPM, clamp, makeRng, shade, simplifyStroke, strokeLength, signedArea, pointInPolygon } from './math.js';
import { Body } from './physics.js';
import { resolveMaterial } from './materials.js';

export const PLANS = ['biped', 'robot', 'quadruped', 'bird', 'blob', 'worm', 'ball', 'box', 'balloon', 'rock', 'plank', 'sketch'];
export const PROP_PLANS = ['ball', 'box', 'balloon', 'rock', 'plank'];

export const DEFAULT_FEATURES = {
  eyes: 2, horns: 0, ears: 'none', antenna: false, hat: 'none', tail: false, wings: false,
  cape: false, spots: false, stripes: false, mane: false, beak: false, snout: false, bubble: false,
  legLength: 1, neck: 1, headSize: 1, bodyWidth: 1, canFly: false,
};

export function normalizeGenome(g = {}) {
  const out = {
    v: 1, kind: 'character', name: 'Unnamed', prompt: '', seed: 1, plan: 'biped', scale: 1,
    material: 'flesh', mood: 'happy', ...g,
  };
  out.colors = { body: '#f4a261', accent: '#2a9d8f', eye: '#1d1d1f', ...(g.colors || {}) };
  out.features = { ...DEFAULT_FEATURES, ...(g.features || {}) };
  out.traits = { speed: 1, jump: 1, balance: 1, ...(g.traits || {}) };
  out.physics = { ...(g.physics || {}) };
  out.scale = clamp(Number(out.scale) || 1, 0.3, 3);
  if (!PLANS.includes(out.plan)) out.plan = 'biped';
  out.kind = PROP_PLANS.includes(out.plan) ? 'prop' : 'character';
  return out;
}

let bodyCounter = 0;

export function buildBody(genomeIn, x, y) {
  const g = normalizeGenome(genomeIn);
  const mat = resolveMaterial(g);
  const rng = makeRng(g.seed >>> 0 || 1);
  const body = new Body('b' + ++bodyCounter);
  body.genome = g;
  body.plan = g.plan;
  body.kind = g.kind;
  body.mat = mat;
  body.damping = mat.damping ?? 0.3;
  body.legLen = 0.5;            // metres, used for Froude-scaled walking speed
  body.canFly = false;
  body.gait = [];
  body.balanceBase = 0;         // per-frame balance stiffness when grounded
  const ctx = { g, mat, rng, body, poseList: [] };

  switch (g.plan) {
    case 'biped': buildBiped(ctx, false); break;
    case 'robot': buildBiped(ctx, true); break;
    case 'quadruped': buildQuadruped(ctx); break;
    case 'bird': buildBird(ctx); break;
    case 'blob': buildBlob(ctx); break;
    case 'worm': buildWorm(ctx); break;
    case 'ball': buildBall(ctx, false); break;
    case 'balloon': buildBall(ctx, true); break;
    case 'rock': buildRock(ctx); break;
    case 'box': buildBox(ctx); break;
    case 'plank': buildPlank(ctx); break;
    case 'sketch': buildSketch(ctx); break;
  }

  if (ctx.poseList.length) {
    const pose = body.setPose(ctx.poseList.map((e) => e.p), ctx.poseList.map((e) => e.w), ctx.poseList.map((e) => !!e.mirror));
    body.poseIndex = new Map(ctx.poseList.map((e, i) => [e.p, i]));
    body.gait = body.gait.map((gi) => ({ ...gi, i: body.poseIndex.get(gi.p), ri: gi.root ? body.poseIndex.get(gi.root) : undefined })).filter((gi) => gi.i !== undefined);
    pose.alpha = body.balanceBase;
  }

  // Place: centred on x, bottom resting at y.
  let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of body.particles) { x0 = Math.min(x0, p.x - p.r); x1 = Math.max(x1, p.x + p.r); y1 = Math.max(y1, p.y + p.r); }
  body.translate(x - (x0 + x1) / 2, y - y1);
  return body;
}

// ---------------------------------------------------------------- helpers

function colorsOf(g) {
  const body = g.colors.body, accent = g.colors.accent;
  return {
    body, accent, eye: g.colors.eye,
    limb: shade(body, -0.1), far: shade(body, -0.3), line: shade(body, -0.5),
  };
}

function headOp(g, p, ref, r, style, C, extra = {}) {
  const F = g.features;
  return {
    t: 'head', p, ref, r, style, base: Math.atan2(p.y - ref.y, p.x - ref.x),
    fill: C.body, line: C.line, accent: C.accent, eye: C.eye,
    eyes: F.eyes, mood: g.mood, horns: F.horns, ears: F.ears, hat: F.hat,
    mane: F.mane, beak: F.beak, snout: F.snout, bubble: F.bubble, ...extra,
  };
}

function attachTail(ctx, anchor, dirX, u, M, length = 1, poseW = 0.25) {
  const { body, mat } = ctx;
  const n = 4;
  const ps = [];
  let prev = anchor;
  for (let i = 1; i <= n; i++) {
    const p = body.add(anchor.x + dirX * i * 0.38 * u * length, anchor.y - Math.sin(i * 0.5) * 0.25 * u * length, M * 0.008, 0.11 * u, mat);
    body.stick(prev, p, mat.compliance + 1e-7);
    if (i >= 2) body.stick(ps[i - 3] || anchor, p, 6e-5); // springy bend
    ps.push(p);
    prev = p;
  }
  ctx.poseList.push({ p: ps[0], w: poseW, mirror: true });
  ctx.poseList.push({ p: ps[1], w: poseW * 0.5, mirror: true });
  body.parts.tail = ps;
  return ps;
}

function attachAntenna(ctx, head, brace, u, M) {
  const { body, mat } = ctx;
  const r = head.r;
  const a1 = body.add(head.x + 0.1 * u, head.y - r - 0.35 * u, M * 0.004, 0.08 * u, mat, { nc: true });
  const a2 = body.add(head.x + 0.18 * u, head.y - r - 0.8 * u, M * 0.004, 0.14 * u, mat);
  body.stick(head, a1, 0);
  body.stick(a1, a2, 0);
  body.stick(brace, a1, 2e-6);
  body.stick(head, a2, 4e-5); // springy: wobbles after every bump
  body.parts.antenna = [a1, a2];
  return [a1, a2];
}

function attachCape(ctx, anchor, u, M) {
  const { body, mat } = ctx;
  const ps = [];
  let prev = anchor;
  for (let i = 1; i <= 4; i++) {
    const p = body.add(anchor.x - 0.25 * u * i, anchor.y + 0.35 * u * i, M * 0.004, 0.12 * u, mat, { nc: true });
    body.stick(prev, p, 1e-6);
    ps.push(p);
    prev = p;
  }
  body.parts.cape = ps;
  return ps;
}

function attachWings(ctx, root, u, M, size = 1) {
  const { body, mat } = ctx;
  const far = body.add(root.x - 0.7 * u * size, root.y - 1.0 * u * size, M * 0.01, 0.1 * u, mat, { nc: true });
  const near = body.add(root.x - 0.95 * u * size, root.y - 0.8 * u * size, M * 0.01, 0.1 * u, mat, { nc: true });
  body.stick(root, far, 0);
  body.stick(root, near, 0);
  ctx.poseList.push({ p: far, w: 0.6, mirror: true });
  ctx.poseList.push({ p: near, w: 0.6, mirror: true });
  body.gait.push({ p: far, root, role: 'wing', side: 1 });
  body.gait.push({ p: near, root, role: 'wing', side: 0 });
  body.canFly = true;
  body.parts.wings = [far, near];
  return { far, near, len: Math.hypot(near.x - root.x, near.y - root.y), lenFar: Math.hypot(far.x - root.x, far.y - root.y) };
}

function spotsFor(rng, n, radius) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ t: rng.range(0.15, 0.85), o: rng.range(-0.6, 0.6), r: radius * rng.range(0.6, 1.1) });
  return out;
}

// ---------------------------------------------------------------- bipeds

function buildBiped(ctx, robot) {
  const { g, mat, rng, body } = ctx;
  const F = g.features, s = g.scale, u = 40 * s;
  const M = 30 * mat.density * s * s;
  const C = colorsOf(g);
  const legL = F.legLength * rng.range(0.94, 1.06), headS = F.headSize, bw = F.bodyWidth;
  const add = (name, x, y, frac, r, opts) => { const p = body.add(x, y, M * frac, r, mat, opts); body.parts[name] = p; return p; };

  const pelvis = add('pelvis', 0, 0, 0.2, 0.42 * u * bw);
  const chest = add('chest', 0, -1.25 * u, 0.26, 0.48 * u * bw);
  const headR = 0.72 * u * headS * (robot ? 0.95 : 1);
  const head = add('head', 0, chest.y - 0.36 * u - headR, 0.14, headR);
  const kneeL = add('kneeL', -0.26 * u, 0.9 * u * legL, 0.045, 0.19 * u);
  const footL = add('footL', -0.3 * u, 1.8 * u * legL, 0.055, 0.23 * u);
  const kneeR = add('kneeR', 0.26 * u, 0.9 * u * legL, 0.045, 0.19 * u);
  const footR = add('footR', 0.3 * u, 1.8 * u * legL, 0.055, 0.23 * u);
  const elbowL = add('elbowL', -0.62 * u * bw, -0.78 * u, 0.03, 0.15 * u);
  const handL = add('handL', -0.72 * u * bw, 0.02 * u, 0.03, 0.17 * u);
  const elbowR = add('elbowR', 0.62 * u * bw, -0.78 * u, 0.03, 0.15 * u);
  const handR = add('handR', 0.72 * u * bw, 0.02 * u, 0.03, 0.17 * u);

  const c = mat.compliance;
  // head–pelvis brace is a SPRING: head, chest, pelvis are collinear, and a
  // rigid collinear triangle is a degenerate constraint that injects energy
  body.stick(head, chest, c); body.stick(chest, pelvis, c); body.stick(head, pelvis, 2e-5);
  body.stick(pelvis, kneeL, c); body.stick(kneeL, footL, c);
  body.stick(pelvis, kneeR, c); body.stick(kneeR, footR, c);
  body.stick(chest, elbowL, c); body.stick(elbowL, handL, c);
  body.stick(chest, elbowR, c); body.stick(elbowR, handR, c);

  const P = ctx.poseList;
  P.push({ p: head, w: 1 }, { p: chest, w: 1 }, { p: pelvis, w: 1 });
  P.push({ p: kneeL, w: 0.7 }, { p: footL, w: 0.8 }, { p: kneeR, w: 0.7 }, { p: footR, w: 0.8 });
  P.push({ p: elbowL, w: 0.35 }, { p: handL, w: 0.3 }, { p: elbowR, w: 0.35 }, { p: handR, w: 0.3 });

  body.gait.push(
    { p: footL, role: 'foot', side: 0 }, { p: footR, role: 'foot', side: 1 },
    { p: kneeL, role: 'knee', side: 0 }, { p: kneeR, role: 'knee', side: 1 },
    { p: handL, role: 'hand', side: 0 }, { p: handR, role: 'hand', side: 1 },
    { p: elbowL, role: 'elbow', side: 0 }, { p: elbowR, role: 'elbow', side: 1 },
  );
  body.feet = [footL, footR];
  body.legLen = (1.8 * u * legL + 0.23 * u) / PPM;
  body.stride = 0.42 * u * legL;
  body.balanceBase = 0.32 * g.traits.balance;
  body.stunSpeed = 9.5 * PPM;

  // optional physical features
  let tail, antenna, cape, wings;
  if (F.tail) tail = attachTail(ctx, pelvis, -1, u, M, 1);
  if (F.antenna || (robot && F.antenna !== false && F.hat === 'none')) antenna = attachAntenna(ctx, head, chest, u, M);
  if (F.cape) cape = attachCape(ctx, chest, u, M);
  if (F.wings) wings = attachWings(ctx, chest, u, M, 1.1);

  // ---- skin (draw order back → front)
  const S = body.skin;
  const limbW = (robot ? 0.24 : 0.3) * u;
  if (cape) S.push({ t: 'limb', ps: [chest, ...cape], w: 0.75 * u, color: C.accent, taper: 0.6 });
  if (wings) S.push({ t: 'wing', a: chest, b: wings.far, len0: wings.lenFar, color: shade(C.accent, -0.15), line: C.line });
  S.push({ t: 'limb', ps: [chest, elbowL, handL], w: limbW, color: C.far, joint: robot });
  S.push({ t: 'limb', ps: [pelvis, kneeL, footL], w: limbW * 1.1, color: C.far, joint: robot, foot: 'L' });
  if (tail) S.push({ t: 'limb', ps: [pelvis, ...tail], w: 0.26 * u, color: C.limb, taper: 0.35 });
  if (robot) S.push({ t: 'torsoBox', a: pelvis, b: chest, w: 1.15 * u * bw, extra: 0.5 * u, fill: C.body, line: C.line, accent: C.accent });
  else S.push({ t: 'limb', ps: [pelvis, chest], w: 1.0 * u * bw, color: C.body, line: C.line });
  if (F.spots || F.stripes) S.push({ t: 'spots', a: pelvis, b: chest, half: 0.4 * u * bw, items: F.stripes ? 'stripes' : spotsFor(rng, 4, 0.13 * u), color: shade(C.body, -0.25) });
  S.push({ t: 'limb', ps: [pelvis, kneeR, footR], w: limbW * 1.1, color: C.limb, joint: robot, foot: 'R' });
  if (antenna) { S.push({ t: 'limb', ps: [head, ...antenna], w: 0.07 * u, color: C.line }); S.push({ t: 'circle', p: antenna[1], r: 0.14 * u, fill: C.accent }); }
  S.push(headOp(g, head, chest, headR, robot ? 'box' : 'round', C));
  S.push({ t: 'limb', ps: [chest, elbowR, handR], w: limbW, color: C.limb, joint: robot });
  if (wings) S.push({ t: 'wing', a: chest, b: wings.near, len0: wings.len, color: C.accent, line: C.line });
}

function buildBird(ctx) {
  const { g, mat, rng, body } = ctx;
  const F = g.features, s = g.scale, u = 40 * s;
  const M = 22 * mat.density * s * s;
  const C = colorsOf(g);
  const legL = F.legLength * rng.range(0.92, 1.08);
  const add = (name, x, y, frac, r, opts) => { const p = body.add(x, y, M * frac, r, mat, opts); body.parts[name] = p; return p; };
  const pelvis = add('pelvis', 0, 0, 0.28, 0.6 * u);
  const chest = add('chest', 0.15 * u, -0.6 * u, 0.3, 0.62 * u);
  const headR = 0.5 * u * F.headSize;
  const head = add('head', 0.35 * u, -1.25 * u - headR * 0.6, 0.12, headR);
  const kneeL = add('kneeL', -0.15 * u, 0.75 * u * legL, 0.03, 0.1 * u);
  const footL = add('footL', -0.2 * u, 1.3 * u * legL, 0.04, 0.17 * u);
  const kneeR = add('kneeR', 0.2 * u, 0.75 * u * legL, 0.03, 0.1 * u);
  const footR = add('footR', 0.25 * u, 1.3 * u * legL, 0.04, 0.17 * u);
  const c = mat.compliance;
  body.stick(head, chest, c); body.stick(chest, pelvis, c); body.stick(head, pelvis, c);
  body.stick(pelvis, kneeL, c); body.stick(kneeL, footL, c); body.stick(pelvis, kneeR, c); body.stick(kneeR, footR, c);
  const P = ctx.poseList;
  P.push({ p: head, w: 1, mirror: true }, { p: chest, w: 1, mirror: true }, { p: pelvis, w: 1 });
  P.push({ p: kneeL, w: 0.7 }, { p: footL, w: 0.8 }, { p: kneeR, w: 0.7 }, { p: footR, w: 0.8 });
  body.gait.push({ p: footL, role: 'foot', side: 0 }, { p: footR, role: 'foot', side: 1 }, { p: kneeL, role: 'knee', side: 0 }, { p: kneeR, role: 'knee', side: 1 });
  body.feet = [footL, footR];
  body.legLen = (1.3 * u * legL) / PPM;
  body.stride = 0.3 * u * legL;
  body.balanceBase = 0.3 * g.traits.balance;
  body.stunSpeed = 9 * PPM;
  const wings = F.wings !== false ? attachWings(ctx, chest, u, M, 1.0) : null;
  if (wings && F.canFly === false) body.canFly = false;
  const tail = F.tail ? attachTail(ctx, pelvis, -1, u * 0.8, M, 0.8) : null;
  const legColor = shade(C.accent, -0.05);
  const S = body.skin;
  if (wings) S.push({ t: 'wing', a: chest, b: wings.far, len0: wings.lenFar, color: shade(C.body, -0.3), line: C.line });
  S.push({ t: 'limb', ps: [pelvis, kneeL, footL], w: 0.12 * u, color: shade(legColor, -0.2) });
  if (tail) S.push({ t: 'limb', ps: [pelvis, ...tail], w: 0.35 * u, color: C.limb, taper: 0.2 });
  S.push({ t: 'limb', ps: [pelvis, chest], w: 1.25 * u, color: C.body, line: C.line });
  if (F.spots || F.stripes) S.push({ t: 'spots', a: pelvis, b: chest, half: 0.45 * u, items: F.stripes ? 'stripes' : spotsFor(rng, 3, 0.12 * u), color: shade(C.body, -0.2) });
  S.push({ t: 'limb', ps: [pelvis, kneeR, footR], w: 0.12 * u, color: legColor });
  S.push(headOp(g, head, chest, headR, 'bird', C, { beak: true }));
  if (wings) S.push({ t: 'wing', a: chest, b: wings.near, len0: wings.len, color: shade(C.body, -0.1), line: C.line });
}

// ---------------------------------------------------------------- quadruped

function buildQuadruped(ctx) {
  const { g, mat, rng, body } = ctx;
  const F = g.features, s = g.scale, u = 40 * s;
  const M = 40 * mat.density * s * s;
  const C = colorsOf(g);
  const legL = F.legLength * rng.range(0.94, 1.06), neck = F.neck, bw = F.bodyWidth;
  const add = (name, x, y, frac, r, opts) => { const p = body.add(x, y, M * frac, r, mat, opts); body.parts[name] = p; return p; };
  const hip = add('hip', -1.0 * u, 0, 0.18, 0.45 * u * bw);
  const belly = add('belly', 0, 0.08 * u, 0.2, 0.5 * u * bw);
  const shoulder = add('shoulder', 1.0 * u, 0, 0.18, 0.45 * u * bw);
  const headR = 0.55 * u * F.headSize;
  const head = add('head', 1.0 * u + 0.5 * u * neck, -0.85 * u * neck - 0.2 * u, 0.1, headR);
  const leg = (name, x, frac) => {
    const k = add(name + 'K', x, 0.75 * u * legL, frac, 0.16 * u);
    const f = add(name + 'F', x, 1.5 * u * legL, frac, 0.2 * u);
    return [k, f];
  };
  const [fnK, fnF] = leg('fn', 1.05 * u, 0.03);
  const [ffK, ffF] = leg('ff', 0.8 * u, 0.03);
  const [bnK, bnF] = leg('bn', -0.95 * u, 0.03);
  const [bfK, bfF] = leg('bf', -1.2 * u, 0.03);
  const c = mat.compliance;
  body.stick(hip, belly, c); body.stick(belly, shoulder, c); body.stick(hip, shoulder, 1e-5); // near-collinear → spring
  body.stick(shoulder, head, c); body.stick(belly, head, c * 3 + 1e-7);
  for (const [top, k, f] of [[shoulder, fnK, fnF], [shoulder, ffK, ffF], [hip, bnK, bnF], [hip, bfK, bfF]]) { body.stick(top, k, c); body.stick(k, f, c); }
  const P = ctx.poseList;
  for (const p of [hip, belly, shoulder]) P.push({ p, w: 1, mirror: true });
  P.push({ p: head, w: 0.85, mirror: true });
  for (const p of [fnK, ffK, bnK, bfK]) P.push({ p, w: 0.55, mirror: true });
  for (const p of [fnF, ffF, bnF, bfF]) P.push({ p, w: 0.75, mirror: true });
  // diagonal gait: front-near with back-far, front-far with back-near
  body.gait.push(
    { p: fnF, role: 'foot', side: 0 }, { p: bfF, role: 'foot', side: 0 }, { p: ffF, role: 'foot', side: 1 }, { p: bnF, role: 'foot', side: 1 },
    { p: fnK, role: 'knee', side: 0 }, { p: bfK, role: 'knee', side: 0 }, { p: ffK, role: 'knee', side: 1 }, { p: bnK, role: 'knee', side: 1 },
  );
  body.feet = [fnF, ffF, bnF, bfF];
  body.legLen = (1.5 * u * legL + 0.2 * u) / PPM;
  body.stride = 0.38 * u * legL;
  body.balanceBase = 0.35 * g.traits.balance;
  body.stunSpeed = 10 * PPM;
  const tail = F.tail ? attachTail(ctx, hip, -1, u, M, 1.1) : null;
  const wings = F.wings ? attachWings(ctx, shoulder, u, M, 1.4) : null;
  const S = body.skin;
  const legW = 0.3 * u;
  if (wings) S.push({ t: 'wing', a: shoulder, b: wings.far, len0: wings.lenFar, color: shade(C.accent, -0.2), line: C.line });
  S.push({ t: 'limb', ps: [shoulder, ffK, ffF], w: legW, color: C.far });
  S.push({ t: 'limb', ps: [hip, bfK, bfF], w: legW, color: C.far });
  if (tail) S.push({ t: 'limb', ps: [hip, ...tail], w: 0.24 * u, color: C.limb, taper: 0.3 });
  S.push({ t: 'limb', ps: [hip, belly, shoulder], w: 1.0 * u * bw, color: C.body, line: C.line });
  if (F.spots || F.stripes) S.push({ t: 'spots', a: hip, b: shoulder, half: 0.42 * u * bw, items: F.stripes ? 'stripes' : spotsFor(rng, 5, 0.15 * u), color: shade(C.body, -0.3), axisX: true });
  S.push({ t: 'limb', ps: [shoulder, head], w: 0.42 * u * Math.min(1.2, F.headSize), color: C.body });
  S.push({ t: 'limb', ps: [shoulder, fnK, fnF], w: legW, color: C.limb });
  S.push({ t: 'limb', ps: [hip, bnK, bnF], w: legW, color: C.limb });
  S.push(headOp(g, head, shoulder, headR, 'animal', C, { snout: F.snout !== false }));
  if (wings) S.push({ t: 'wing', a: shoulder, b: wings.near, len0: wings.len, color: C.accent, line: C.line });
}

// ---------------------------------------------------------------- soft bodies

function ring(ctx, n, R, cy, massTotal, rFn, opts = {}) {
  const { body, mat } = ctx;
  const ps = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    const rr = rFn ? R * rFn(i) : R;
    ps.push(body.add(Math.cos(a) * rr, cy + Math.sin(a) * rr, massTotal / n, opts.pr || Math.max(4, (Math.PI * R) / n * 0.95), mat));
  }
  for (let i = 0; i < n; i++) body.stick(ps[i], ps[(i + 1) % n], mat.compliance);
  return ps;
}

function buildBlob(ctx) {
  const { g, mat, rng, body } = ctx;
  const F = g.features, s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const R = 1.0 * u * F.bodyWidth;
  const M = 25 * mat.density * s * s;
  const n = 14;
  const ps = ring(ctx, n, R, -R, M, (i) => 1 + (i === 0 ? 0.05 : 0) + rng.range(-0.02, 0.02));
  body.area(ps, mat.pressure ? 2e-7 : 0, 1);
  body.shape(ps, Math.max(0.04, mat.shape * 0.6), false);
  for (const p of ps) ctx.poseList.push({ p, w: 1 });
  body.parts.ring = ps;
  body.parts.head = ps[0];
  body.feet = ps;
  body.legLen = (R * 1.2) / PPM;
  body.stride = R * 0.5;
  body.balanceBase = 0.08 * g.traits.balance;
  body.stunSpeed = 14 * PPM;
  body.gait.push(...ps.map((p, i) => ({ p, role: 'squish', side: i })));
  let antenna = null;
  if (F.antenna) {
    const top = ps[0];
    const a1 = body.add(top.x + 0.1 * u, top.y - 0.4 * u, M * 0.005, 0.08 * u, mat, { nc: true });
    const a2 = body.add(top.x + 0.15 * u, top.y - 0.85 * u, M * 0.005, 0.13 * u, mat);
    body.stick(top, a1, 0); body.stick(a1, a2, 0); body.stick(ps[1], a1, 2e-6); body.stick(ps[n - 1], a1, 2e-6); body.stick(top, a2, 4e-5);
    antenna = [a1, a2];
  }
  const S = body.skin;
  if (antenna) { S.push({ t: 'limb', ps: [ps[0], ...antenna], w: 0.07 * u, color: C.line }); S.push({ t: 'circle', p: antenna[1], r: 0.13 * u, fill: C.accent }); }
  S.push({ t: 'blob', ps, fill: C.body, line: C.line, opacity: g.material === 'jelly' || g.material === 'ghost' ? 0.88 : 1, shine: true });
  if (F.spots) S.push({ t: 'ringSpots', ps, top: ps[0], items: spotsFor(rng, 4, 0.14 * u).map((it) => ({ ang: it.o * 2.4, rr: it.t * 0.75, r: it.r })), R, color: shade(C.body, -0.2) });
  S.push({
    t: 'face', ps, top: ps[0], r: R * 0.62, rise: 0.15 * R, fill: 'none', eye: C.eye, accent: C.accent, line: C.line,
    eyes: F.eyes, mood: g.mood, horns: F.horns, ears: F.ears, hat: F.hat, R,
  });
}

function buildWorm(ctx) {
  const { g, mat, body } = ctx;
  const F = g.features, s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const M = 15 * mat.density * s * s;
  const n = Math.round(clamp(8 * F.legLength, 5, 14));
  const ps = [];
  for (let i = 0; i < n; i++) {
    const r = (i === 0 ? 0.42 : 0.34 - 0.12 * (i / n)) * u * F.bodyWidth;
    ps.push(body.add((n - 1 - i) * 0.45 * u, -0.34 * u, M / n, r, mat));
  }
  for (let i = 0; i < n - 1; i++) body.stick(ps[i], ps[i + 1], mat.compliance);
  for (let i = 0; i < n - 2; i++) body.stick(ps[i], ps[i + 2], 2e-5);
  for (const p of ps) ctx.poseList.push({ p, w: 1, mirror: true });
  body.gait.push(...ps.map((p, i) => ({ p, role: 'seg', side: i })));
  body.parts.head = ps[0];
  body.feet = ps;
  body.legLen = 0.35 * u / PPM * 3;
  body.stride = 0.6 * u;
  body.balanceBase = 0.12 * g.traits.balance;
  body.stunSpeed = 14 * PPM;
  const S = body.skin;
  S.push({ t: 'limb', ps: ps.slice().reverse(), w: 0.68 * u * F.bodyWidth, color: C.body, line: C.line, taper: 0.55 });
  if (F.stripes || F.spots) S.push({ t: 'segBands', ps, color: shade(C.body, -0.22), w: 0.6 * u * F.bodyWidth });
  S.push(headOp(g, ps[0], ps[1], 0.48 * u, 'round', C, { horizontal: true }));
}

function buildBall(ctx, balloon) {
  const { g, mat, body } = ctx;
  const s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const R = (balloon ? 0.75 : 0.7) * u;
  const M = (balloon ? 3 : 12) * mat.density * s * s;
  const ps = ring(ctx, 12, R, -R - (balloon ? 1.6 * u : 0), M, balloon ? (i) => 1 + (i === 6 ? 0.08 : 0) : null);
  body.area(ps, mat.pressure ? 5e-7 : 0, 1);
  body.shape(ps, Math.max(0.12, mat.shape), false);
  body.parts.ring = ps;
  body.balanceBase = 0;
  const S = body.skin;
  if (balloon) {
    const bottom = ps[6];
    const str = [];
    let prev = bottom;
    for (let i = 1; i <= 4; i++) {
      const p = body.add(bottom.x, bottom.y + i * 0.4 * u, M * 0.01, 3, { ...mat, buoyancy: 0 }, { nc: false });
      p.buoy = 0;
      body.stick(prev, p, 1e-6);
      str.push(p);
      prev = p;
    }
    S.push({ t: 'limb', ps: [bottom, ...str], w: 1.5, color: '#555' });
  }
  S.push({ t: 'blob', ps, fill: C.body, line: C.line, shine: true });
  if (!balloon) S.push({ t: 'ballMark', ps, top: ps[0], color: C.accent, R });
  if (g.prompt && /face|eyes/.test(g.prompt)) S.push({ t: 'face', ps, top: ps[0], r: R * 0.6, rise: 0, eye: C.eye, accent: C.accent, line: C.line, eyes: g.features.eyes, mood: g.mood, R, spin: true });
}

function buildRock(ctx) {
  const { g, mat, rng, body } = ctx;
  const s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const R = 0.8 * u;
  const M = 15 * mat.density * s * s;
  const ps = ring(ctx, 9, R, -R, M, () => rng.range(0.78, 1.1));
  // cross bracing makes it a rigid-ish solid
  for (let i = 0; i < 9; i++) body.stick(ps[i], ps[(i + 4) % 9], mat.compliance);
  body.shape(ps, Math.max(0.5, mat.shape), false);
  body.balanceBase = 0;
  body.skin.push({ t: 'blob', ps, fill: C.body, line: C.line, straight: true });
}

function buildBox(ctx) {
  const { g, mat, body } = ctx;
  const s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const w = 1.5 * u * g.features.bodyWidth, h = 1.5 * u;
  const M = 20 * mat.density * s * s;
  const r = Math.min(w, h) * 0.18;
  const c = [[-w / 2 + r, -h + r], [w / 2 - r, -h + r], [w / 2 - r, -r], [-w / 2 + r, -r]].map(([x, y]) => body.add(x, y, M / 4, r, mat));
  // edge midpoints so edges collide
  const mids = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i], b = c[(i + 1) % 4];
    mids.push(body.add((a.x + b.x) / 2, (a.y + b.y) / 2, M / 16, r, mat));
  }
  const all = [c[0], mids[0], c[1], mids[1], c[2], mids[2], c[3], mids[3]];
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) body.stick(all[i], all[j], mat.compliance);
  body.shape(all, Math.max(0.3, mat.shape), false);
  body.balanceBase = 0;
  body.skin.push({ t: 'box', ps: c, pad: r, fill: C.body, line: C.line, style: g.material === 'metal' ? 'metal' : g.material === 'stone' ? 'stone' : g.material === 'ice' ? 'ice' : 'crate' });
}

function buildPlank(ctx) {
  const { g, mat, body } = ctx;
  const s = g.scale, u = 40 * s;
  const C = colorsOf(g);
  const n = 7, L = 5 * u * g.features.legLength, th = 0.35 * u;
  const M = 20 * mat.density * s * s;
  const top = [], bot = [];
  for (let i = 0; i < n; i++) {
    const x = -L / 2 + (i / (n - 1)) * L;
    top.push(body.add(x, -th, M / (2 * n), th * 0.5, mat));
    bot.push(body.add(x, 0, M / (2 * n), th * 0.5, mat));
  }
  for (let i = 0; i < n; i++) {
    body.stick(top[i], bot[i], mat.compliance);
    if (i < n - 1) {
      body.stick(top[i], top[i + 1], mat.compliance); body.stick(bot[i], bot[i + 1], mat.compliance);
      body.stick(top[i], bot[i + 1], mat.compliance); body.stick(bot[i], top[i + 1], mat.compliance);
    }
  }
  body.shape([...top, ...bot], Math.max(0.2, mat.shape * 0.8), false);
  body.balanceBase = 0;
  body.skin.push({ t: 'limb', ps: top.map((p, i) => ({ get x() { return (p.x + bot[i].x) / 2; }, get y() { return (p.y + bot[i].y) / 2; } })), w: th * 1.6, color: C.body, line: C.line, square: true });
}

// ---------------------------------------------------------------- sketches
//
// Strokes → particles. Closed strokes become pressurised soft bodies, open
// strokes become limbs. Stroke endpoints that touch another stroke are welded
// into one particle (a pin joint), so a drawn stick-figure becomes a ragdoll.
// Each stroke remembers its drawn shape (shape matching); a global cluster
// with stiffness = rigidity ties the whole drawing together.

function buildSketch(ctx) {
  const { g, mat, body } = ctx;
  const sk = g.sketch || { strokes: [] };
  const rigidity = clamp(sk.rigidity ?? 0.35, 0, 1);
  const strokes = (sk.strokes || []).filter((s) => s.pts && s.pts.length);
  const scale = g.scale;
  const weld = 16 * scale;
  const density = mat.density;
  const groups = [];

  // 1) resample every stroke into candidate particles
  for (const s of strokes) {
    const raw = s.pts.map(([x, y]) => ({ x: x * scale, y: y * scale }));
    const width = Math.max(2, (s.width || 6) * scale);
    const L = strokeLength(raw);
    const isDot = L < 10;
    const closedHint = s.closed ?? (L > 70 && Math.hypot(raw[0].x - raw[raw.length - 1].x, raw[0].y - raw[raw.length - 1].y) < Math.max(28, L * 0.12));
    const spacing = clamp(L / 24, 9, 22) * (closedHint ? 1 : 0.9);
    let pts = isDot ? [raw[0]] : simplifyStroke(raw, spacing);
    if (closedHint && pts.length > 3 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < spacing * 0.9) pts.pop();
    const closed = closedHint && pts.length >= 4;
    groups.push({ s, pts, width, closed, isDot, idx: [] });
  }
  if (!groups.length) {
    groups.push({ s: { color: '#444' }, pts: [{ x: 0, y: 0 }], width: 10, closed: false, isDot: true, idx: [] });
  }

  // 2) union nearby endpoints across strokes (welds)
  const nodes = [];
  for (const gr of groups) for (const p of gr.pts) { gr.idx.push(nodes.length); nodes.push({ x: p.x, y: p.y, parent: nodes.length, gr }); }
  const find = (i) => { while (nodes[i].parent !== i) { nodes[i].parent = nodes[nodes[i].parent].parent; i = nodes[i].parent; } return i; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) nodes[b].parent = a; };
  for (let gi = 0; gi < groups.length; gi++) {
    const A = groups[gi];
    const ends = A.closed ? [] : A.isDot ? [] : [A.idx[0], A.idx[A.idx.length - 1]];
    for (const e of ends) {
      let best = -1, bd = weld;
      for (let gj = 0; gj < groups.length; gj++) {
        if (gj === gi || groups[gj].isDot) continue;
        for (const k of groups[gj].idx) {
          const d = Math.hypot(nodes[k].x - nodes[e].x, nodes[k].y - nodes[e].y);
          if (d < bd) { bd = d; best = k; }
        }
      }
      if (best >= 0) unite(best, e);
    }
  }
  // crossings: strokes that pass through each other (an arm drawn across a
  // body) are joined at their closest pair of samples
  for (let gi = 0; gi < groups.length; gi++) {
    for (let gj = gi + 1; gj < groups.length; gj++) {
      const A = groups[gi], B = groups[gj];
      if (A.isDot || B.isDot) continue;
      let bi = -1, bj = -1, bd = weld * 0.65;
      for (const i of A.idx) for (const j of B.idx) {
        const d = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y);
        if (d < bd) { bd = d; bi = i; bj = j; }
      }
      if (bi >= 0 && find(bi) !== find(bj)) unite(bi, bj);
    }
  }

  // 3) materialise particles (one per union root)
  const rootToP = new Map();
  const massPerPx = 0.02 * density;
  const pOf = (i, gr) => {
    const r = find(i);
    if (!rootToP.has(r)) {
      const n = nodes[r];
      const rad = Math.max(4, gr.width / 2 + 2);
      rootToP.set(r, body.add(n.x, n.y, Math.max(0.05, massPerPx * gr.width * 14), rad, mat));
    }
    return rootToP.get(r);
  };
  for (const gr of groups) gr.ps = gr.idx.map((i) => pOf(i, gr));

  // 4) constraints per stroke
  const all = new Set();
  const loops = [];
  for (const gr of groups) {
    const ps = gr.ps;
    ps.forEach((p) => all.add(p));
    if (gr.isDot) { ps[0].nc = true; continue; }
    for (let i = 0; i < ps.length - 1; i++) if (ps[i] !== ps[i + 1]) body.stick(ps[i], ps[i + 1], mat.compliance);
    if (gr.closed) {
      body.stick(ps[ps.length - 1], ps[0], mat.compliance);
      const A = Math.abs(signedArea(ps));
      // closed loops carry their enclosed mass, spread around the rim
      const extra = (A * 0.0009 * density) / ps.length;
      for (const p of ps) { p.m += extra; p.im = 1 / p.m; }
      body.area(ps, mat.pressure ? 1e-6 : 1e-7, 1);
      loops.push(gr);
    }
    if (ps.length >= 3) body.shape(Array.from(new Set(ps)), Math.max(0.08, rigidity * 0.9 + mat.shape * 0.3), false);
  }
  const allPs = Array.from(all);

  // particles drawn inside a closed loop (eyes, buttons...) don't collide
  for (const lp of loops) {
    const poly = lp.ps.map((p) => ({ x: p.x, y: p.y }));
    for (const gr of groups) {
      if (gr === lp) continue;
      if (gr.ps.every((p) => pointInPolygon(p.x, p.y, poly))) gr.ps.forEach((p) => { p.nc = true; });
    }
  }

  // global shape memory: ties strokes together; floor keeps loose dots attached
  if (allPs.length >= 2) body.shape(allPs, Math.max(0.06, rigidity * rigidity), false);

  // 5) feet + balance (characters only)
  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
  for (const p of allPs) { minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); }
  const height = Math.max(20, maxY - minY);
  const cx = (minX + maxX) / 2;
  const feet = allPs.filter((p) => !p.nc && p.y > maxY - height * 0.1);
  body.feet = feet.length ? feet : allPs;
  body.legLen = height * 0.45 / PPM;
  body.stride = Math.max(10, height * 0.12);
  body.stunSpeed = 13 * PPM;
  if (sk.upright !== false) {
    for (const p of allPs) ctx.poseList.push({ p, w: feet.includes(p) ? 0.9 : 0.6 });
    const sorted = [...feet].sort((a, b) => a.x - b.x);
    sorted.forEach((p) => body.gait.push({ p, role: 'foot', side: p.x < cx ? 0 : 1 }));
    body.balanceBase = 0.12 + 0.2 * rigidity;
  }

  // 6) skin
  const S = body.skin;
  for (const gr of groups) {
    const color = gr.s.color || '#333';
    if (gr.isDot) S.push({ t: 'circle', p: gr.ps[0], r: gr.width / 2 + 1, fill: color });
    else S.push({ t: 'stroke', ps: gr.ps, closed: gr.closed, stroke: color, fill: gr.closed ? (gr.s.fill || 'none') : 'none', w: gr.width });
  }
  if (sk.autoFace !== false && loops.length) {
    // face goes on the highest of the larger loops
    const sizes = loops.map((l) => Math.abs(signedArea(l.ps)));
    const maxA = Math.max(...sizes);
    const cand = loops.filter((_, i) => sizes[i] > maxA * 0.25);
    cand.sort((a, b) => Math.min(...a.ps.map((p) => p.y)) - Math.min(...b.ps.map((p) => p.y)));
    const lp = cand[0];
    const R = Math.sqrt(Math.abs(signedArea(lp.ps)) / Math.PI);
    let top = lp.ps[0];
    for (const p of lp.ps) if (p.y < top.y) top = p;
    S.push({ t: 'face', ps: lp.ps, top, r: R * 0.7, rise: R * 0.05, eye: g.colors.eye, accent: g.colors.accent, line: '#333', eyes: g.features.eyes, mood: g.mood, horns: 0, ears: 'none', hat: g.features.hat, R });
  }
}
