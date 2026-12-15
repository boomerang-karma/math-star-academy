// physics.js — a small, deterministic 2D soft-body solver.
//
// Model: every body is a set of point masses (particles) held together by
//   • distance constraints   (bones / edges)            — XPBD, compliance-based
//   • area constraints       (closed soft bodies)       — XPBD, keeps volume (jelly)
//   • shape-matching clusters (shape memory)           — Müller et al. 2005
//   • a balance pose          (muscles that keep a character upright)
//
// Integration is position-Verlet with substeps ("small steps" XPBD): many short
// substeps with one solver pass each. That makes stiffness independent of the
// iteration count and keeps everything stable at a fixed 60 Hz frame.
//
// Contacts implement Coulomb friction (tangential impulse ≤ μ · normal impulse)
// and restitution. "Walking" is a contact motor: a foot asks the surface for a
// tangential velocity, and friction alone decides how much traction it gets.
// So traction can never exceed μ·g — on ice a character really does slip.
//
// Units: metres via PPM (100 px = 1 m), seconds, masses in kg-ish units.

import { PPM, clamp } from './math.js';

let particleUid = 0;

export function makeParticle(x, y, mass, r, mat) {
  return {
    uid: ++particleUid,
    x, y, px: x, py: y,
    vx: 0, vy: 0,   // velocity, px/s
    sx: 0, sy: 0,   // velocity before this substep's solve (for restitution)
    m: mass, im: mass > 0 ? 1 / mass : 0,
    r,
    fr: mat.friction, bo: mat.bounce, buoy: mat.buoyancy || 0,
    drive: 0,       // requested tangential speed at contacts (px/s, +x = right)
    nc: false,      // no-collision (decorative particles like wing tips)
    body: null,
  };
}

export class Body {
  constructor(id) {
    this.id = id;
    this.particles = [];
    this.sticks = [];
    this.areas = [];
    this.shapes = [];
    this.pose = null;
    this.skin = [];
    this.parts = {};
    this.facing = 1;
    this.contacts = 0;       // contacts in the last frame (any surface below)
    this.maxImpact = 0;      // fastest normal impact in the last frame, px/s
    this.extAccel = { x: 0, y: 0 }; // external accel applied to every particle (px/s²)
    this.extDragY = 0;       // extra vertical drag (1/s) e.g. gliding wings
    this.aabb = { x0: 0, y0: 0, x1: 0, y1: 0 };
    this.collide = true;
    this.damping = 0;        // internal damping per frame (set from material)
  }

  add(x, y, mass, r, mat, opts = {}) {
    const p = makeParticle(x, y, mass, r, mat);
    p.body = this;
    if (opts.nc) p.nc = true;
    if (opts.fr !== undefined) p.fr = opts.fr;
    this.particles.push(p);
    return p;
  }

  stick(a, b, compliance = 0) {
    const rest = Math.hypot(b.x - a.x, b.y - a.y);
    const s = { a, b, rest, c: compliance, l: 0 };
    this.sticks.push(s);
    return s;
  }

  area(ps, compliance = 0, pressure = 1) {
    let A = 0;
    for (let i = 0, n = ps.length; i < n; i++) {
      const p = ps[i], q = ps[(i + 1) % n];
      A += p.x * q.y - q.x * p.y;
    }
    const a = { ps, rest: (A / 2) * pressure, c: compliance, l: 0 };
    this.areas.push(a);
    return a;
  }

  // Shape-matching cluster. `alpha` is per-frame stiffness (0..1).
  shape(ps, alpha, upright = false) {
    let M = 0, cx = 0, cy = 0;
    for (const p of ps) { M += p.m; cx += p.m * p.x; cy += p.m * p.y; }
    cx /= M; cy /= M;
    const q = ps.map((p) => ({ x: p.x - cx, y: p.y - cy }));
    const s = { ps, q, alpha, upright };
    this.shapes.push(s);
    return s;
  }

  // Balance pose: offsets in a "facing right" frame. `w` per particle weight,
  // `mirror` per particle flag (offset.x flips with facing).
  setPose(ps, w, mirror) {
    let M = 0, cx = 0, cy = 0;
    for (const p of ps) { M += p.m; cx += p.m * p.x; cy += p.m * p.y; }
    cx /= M; cy /= M;
    const base = ps.map((p) => ({ x: p.x - cx, y: p.y - cy }));
    this.pose = {
      ps, base, w,
      mirror: mirror || ps.map(() => false),
      off: base.map((b) => ({ x: b.x, y: b.y })),
      alpha: 0,
    };
    return this.pose;
  }

  get mass() { let M = 0; for (const p of this.particles) M += p.m; return M; }

  centroid() {
    let M = 0, x = 0, y = 0;
    for (const p of this.particles) { M += p.m; x += p.m * p.x; y += p.m * p.y; }
    return { x: x / M, y: y / M };
  }

  // Mass-weighted velocity in px/s.
  velocity() {
    let M = 0, vx = 0, vy = 0;
    for (const p of this.particles) { M += p.m; vx += p.m * p.vx; vy += p.m * p.vy; }
    return { x: vx / M, y: vy / M };
  }

  momentum() {
    let x = 0, y = 0;
    for (const p of this.particles) { x += p.m * p.vx; y += p.m * p.vy; }
    return { x, y };
  }

  kineticEnergy() {
    // Joules if mass is kg (velocities converted to m/s).
    let E = 0;
    for (const p of this.particles) {
      const vx = p.vx / PPM, vy = p.vy / PPM;
      E += 0.5 * p.m * (vx * vx + vy * vy);
    }
    return E;
  }

  addVelocity(vx, vy) {
    for (const p of this.particles) { if (p.im) { p.vx += vx; p.vy += vy; } }
  }

  translate(dx, dy) {
    for (const p of this.particles) { p.x += dx; p.y += dy; p.px += dx; p.py += dy; }
  }

  stop() { for (const p of this.particles) { p.vx = 0; p.vy = 0; p.px = p.x; p.py = p.y; } }

  bottom() { let b = -Infinity; for (const p of this.particles) b = Math.max(b, p.y + p.r); return b; }

  updateAabb() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.particles) {
      if (p.x - p.r < x0) x0 = p.x - p.r;
      if (p.y - p.r < y0) y0 = p.y - p.r;
      if (p.x + p.r > x1) x1 = p.x + p.r;
      if (p.y + p.r > y1) y1 = p.y + p.r;
    }
    this.aabb.x0 = x0; this.aabb.y0 = y0; this.aabb.x1 = x1; this.aabb.y1 = y1;
  }
}

export function makeSegment(ax, ay, bx, by, surface) {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  return {
    ax, ay, bx, by, dx, dy, len,
    nx: -dy / len, ny: dx / len,           // unit normal
    fr: surface.friction, bo: surface.bounce,
    kind: surface.kind || 'ground',
    half: 3,                                // half-thickness (px)
  };
}

export class World {
  constructor(opts = {}) {
    this.width = opts.width ?? 3200;
    this.height = opts.height ?? 900;
    this.groundY = opts.groundY ?? 800;
    this.gravity = opts.gravity ?? 9.81;    // m/s²
    this.airDrag = opts.airDrag ?? 0.08;    // linear drag, 1/s
    this.groundFriction = opts.groundFriction ?? 0.8;
    this.substeps = opts.substeps ?? 10;
    this.dt = 1 / 60;
    this.h = this.dt / this.substeps;
    this.time = 0;
    this.bodies = [];
    this.segments = [];
    this.drag = null;                       // {p, x, y} mouse grab
    this.bounceThreshold = 0.35 * PPM;      // below this impact speed, no bounce (kills jitter)
    this.muscleSpeed = opts.muscleSpeed ?? 2.5 * PPM; // px/s: cap on balance-muscle correction speed
    this.iterations = opts.iterations ?? 2; // solver passes per substep (contacts included)
    this.staticC = new Map();               // particle → static contact record (this substep)
    this.pairC = new Map();                 // "uidA:uidB" → pair contact record
  }

  addBody(b) { this.bodies.push(b); return b; }
  removeBody(b) { this.bodies = this.bodies.filter((x) => x !== b); if (this.drag && this.drag.p.body === b) this.drag = null; }

  step(dt = this.dt) {
    const S = this.substeps;
    const h = dt / S;
    this.h = h;
    for (const b of this.bodies) { b.contacts = 0; b.maxImpact = 0; }
    const I = this.iterations;
    for (let s = 0; s < S; s++) {
      this.integrate(h);
      for (const b of this.bodies) { b._pre = b.velocity(); b._floor = false; b._wallL = false; b._wallR = false; b._e = 0; }
      this.staticC.clear();
      this.pairC.clear();
      for (const b of this.bodies) { for (const st of b.sticks) st.l = 0; for (const ar of b.areas) ar.l = 0; }
      for (let it = 0; it < I; it++) {
        for (const b of this.bodies) this.solveBody(b, h, S * I, I);
        if (this.drag) this.solveDrag(I);
        this.collideBodies();
        this.collideStatic();
      }
      // velocities from positions, then velocity-level contact response
      const ih = 1 / h;
      for (const b of this.bodies) for (const p of b.particles) {
        if (!p.im) continue;
        p.vx = (p.x - p.px) * ih; p.vy = (p.y - p.py) * ih;
      }
      this.velocityPass(h);
      for (const b of this.bodies) if (b.damping > 0) this.dampBody(b, 1 - Math.pow(1 - Math.min(0.999, b.damping), 1 / S));
      for (const b of this.bodies) if (b.pose && b.pose.alpha > 0) this.balanceDamping(b, h);
      for (const b of this.bodies) this.restitutionBound(b, h);
    }
    this.time += dt;
  }

  integrate(h) {
    const g = this.gravity * PPM;
    const damp = Math.max(0, 1 - this.airDrag * h);
    for (const b of this.bodies) {
      const ex = b.extAccel.x, ey = b.extAccel.y;
      const dampY = Math.max(0, damp - b.extDragY * h);
      for (const p of b.particles) {
        if (!p.im) continue;
        p.vx = (p.vx + ex * h) * damp;
        p.vy = (p.vy + (g * (1 - p.buoy) + ey) * h) * dampY;
        p.sx = p.vx; p.sy = p.vy;
        p.px = p.x; p.py = p.y;
        p.x += p.vx * h;
        p.y += p.vy * h;
      }
    }
  }

  solveBody(b, h, S, passes = 1) {
    const ih2 = 1 / (h * h);
    // Distance constraints (XPBD).
    for (const s of b.sticks) {
      const a = s.a, c = s.b;
      const w = a.im + c.im;
      if (!w) continue;
      let dx = c.x - a.x, dy = c.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-9) continue;
      const C = d - s.rest;
      const at = s.c * ih2;
      const dlam = (-C - at * s.l) / (w + at);   // XPBD: λ accumulates across iterations
      s.l += dlam;
      dx /= d; dy /= d;
      a.x -= a.im * dlam * dx; a.y -= a.im * dlam * dy;
      c.x += c.im * dlam * dx; c.y += c.im * dlam * dy;
    }
    // Area (volume) constraints (XPBD).
    for (const ar of b.areas) {
      const ps = ar.ps, n = ps.length;
      let A = 0;
      for (let i = 0; i < n; i++) { const p = ps[i], q = ps[(i + 1) % n]; A += p.x * q.y - q.x * p.y; }
      A /= 2;
      const C = A - ar.rest;
      const at = ar.c * ih2;
      let denom = at;
      const gx = new Array(n), gy = new Array(n);
      for (let i = 0; i < n; i++) {
        const prev = ps[(i - 1 + n) % n], next = ps[(i + 1) % n];
        gx[i] = 0.5 * (next.y - prev.y);
        gy[i] = 0.5 * (prev.x - next.x);
        denom += ps[i].im * (gx[i] * gx[i] + gy[i] * gy[i]);
      }
      if (denom < 1e-12) continue;
      const dl = (-C - at * ar.l) / denom;
      ar.l += dl;
      for (let i = 0; i < n; i++) { const p = ps[i]; p.x += p.im * gx[i] * dl; p.y += p.im * gy[i] * dl; }
    }
    // Shape-matching clusters (momentum-conserving: goals share the mass centroid).
    for (const sh of b.shapes) {
      const a = 1 - Math.pow(1 - clamp(sh.alpha, 0, 0.999), 1 / S);
      if (a <= 0) continue;
      const ps = sh.ps;
      let M = 0, cx = 0, cy = 0;
      for (const p of ps) { M += p.m; cx += p.m * p.x; cy += p.m * p.y; }
      cx /= M; cy /= M;
      let cos = 1, sin = 0;
      if (!sh.upright) {
        let A = 0, B = 0;
        for (let i = 0; i < ps.length; i++) {
          const p = ps[i], q = sh.q[i], rx = p.x - cx, ry = p.y - cy;
          A += p.m * (q.x * rx + q.y * ry);
          B += p.m * (q.x * ry - q.y * rx);
        }
        const L = Math.hypot(A, B) || 1;
        cos = A / L; sin = B / L;
      }
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        if (!p.im) continue;
        const q = sh.q[i];
        const gx = cx + cos * q.x - sin * q.y;
        const gy = cy + sin * q.x + cos * q.y;
        p.x += (gx - p.x) * a; p.y += (gy - p.y) * a;
      }
    }
    // Balance pose: upright target, weighted, momentum-conserving.
    const pose = b.pose;
    if (pose && pose.alpha > 0) {
      const a = 1 - Math.pow(1 - clamp(pose.alpha, 0, 0.999), 1 / S);
      const ps = pose.ps;
      let W = 0, cx = 0, cy = 0, ox = 0, oy = 0;
      for (let i = 0; i < ps.length; i++) {
        const mw = ps[i].m * pose.w[i];
        W += mw; cx += mw * ps[i].x; cy += mw * ps[i].y; ox += mw * pose.off[i].x; oy += mw * pose.off[i].y;
      }
      if (W > 0) {
        cx /= W; cy /= W; ox /= W; oy /= W;
        // Muscles have a maximum contraction speed. Scale the WHOLE correction
        // uniformly (keeps Σ m·Δx = 0, i.e. momentum) so no particle is moved
        // faster than muscleSpeed. Without this, getting up from lying flat
        // is a stiff spring that launches the body.
        let maxD = 0;
        for (let i = 0; i < ps.length; i++) {
          const k = a * pose.w[i];
          const dx = (cx + pose.off[i].x - ox - ps[i].x) * k, dy = (cy + pose.off[i].y - oy - ps[i].y) * k;
          const d = dx * dx + dy * dy;
          if (d > maxD) maxD = d;
        }
        const lim = (this.muscleSpeed * h) / passes;
        const scale = maxD > lim * lim ? lim / Math.sqrt(maxD) : 1;
        for (let i = 0; i < ps.length; i++) {
          const p = ps[i];
          if (!p.im) continue;
          const k = a * pose.w[i] * scale;
          p.x += (cx + pose.off[i].x - ox - p.x) * k;
          p.y += (cy + pose.off[i].y - oy - p.y) * k;
        }
      }
    }
  }

  solveDrag(I = 1) {
    const { p, x, y } = this.drag;
    if (!p.im) return;
    const k = 1 - Math.pow(0.8, 1 / I);
    p.x += (x - p.x) * k;
    p.y += (y - p.y) * k;
  }

  // Position-level contact against an infinitely massive surface: push out
  // and remember it; restitution & friction happen in velocityPass.
  contactStatic(p, nx, ny, d, sfr, sbo) {
    p.x += nx * d; p.y += ny * d;
    let c = this.staticC.get(p);
    if (!c) { c = { p, nx, ny, d: 0, fr: sfr, bo: sbo }; this.staticC.set(p, c); }
    c.nx = nx; c.ny = ny; c.d += d; c.fr = sfr; c.bo = sbo;
  }

  collideStatic() {
    const gY = this.groundY, W = this.width, gfr = this.groundFriction;
    for (const b of this.bodies) {
      for (const p of b.particles) {
        if (!p.im) continue;
        // ground
        if (p.y + p.r > gY) this.contactStatic(p, 0, -1, p.y + p.r - gY, gfr, 0);
        // ceiling and walls
        if (p.y - p.r < 0) this.contactStatic(p, 0, 1, p.r - p.y, 0.5, 0);
        if (p.x - p.r < 0) this.contactStatic(p, 1, 0, p.r - p.x, 0.5, 0.2);
        if (p.x + p.r > W) this.contactStatic(p, -1, 0, p.x + p.r - W, 0.5, 0.2);
        if (p.nc) continue;
        // platforms
        for (const s of this.segments) {
          const R = p.r + s.half;
          // quick reject
          const minx = Math.min(s.ax, s.bx) - R, maxx = Math.max(s.ax, s.bx) + R;
          if (p.x < minx || p.x > maxx) continue;
          const miny = Math.min(s.ay, s.by) - R, maxy = Math.max(s.ay, s.by) + R;
          if (p.y < miny || p.y > maxy) continue;
          const t = ((p.x - s.ax) * s.dx + (p.y - s.ay) * s.dy) / (s.len * s.len);
          if (t > 0 && t < 1) {
            // Interior: use the side the particle came from, so fast particles
            // can't tunnel through a thin platform.
            const sCur = (p.x - s.ax) * s.nx + (p.y - s.ay) * s.ny;
            const sPrev = (p.px - s.ax) * s.nx + (p.py - s.ay) * s.ny;
            const side = Math.abs(sPrev) > 1e-6 ? Math.sign(sPrev) : Math.sign(sCur) || -1;
            const dist = sCur * side;
            if (dist < R) this.contactStatic(p, s.nx * side, s.ny * side, R - dist, s.fr, s.bo);
          } else {
            const ex = t <= 0 ? s.ax : s.bx, ey = t <= 0 ? s.ay : s.by;
            const dx = p.x - ex, dy = p.y - ey;
            const dist = Math.hypot(dx, dy);
            if (dist < R && dist > 1e-6) this.contactStatic(p, dx / dist, dy / dist, R - dist, s.fr, s.bo);
          }
        }
      }
    }
  }

  collideBodies() {
    const bodies = this.bodies;
    for (const b of bodies) b.updateAabb();
    for (let i = 0; i < bodies.length; i++) {
      const A = bodies[i];
      if (!A.collide) continue;
      for (let j = i + 1; j < bodies.length; j++) {
        const B = bodies[j];
        if (!B.collide) continue;
        if (A.aabb.x1 < B.aabb.x0 || B.aabb.x1 < A.aabb.x0 || A.aabb.y1 < B.aabb.y0 || B.aabb.y1 < A.aabb.y0) continue;
        for (const a of A.particles) {
          if (a.nc) continue;
          for (const c of B.particles) {
            if (c.nc) continue;
            const R = a.r + c.r;
            let dx = a.x - c.x;
            if (dx > R || dx < -R) continue;
            let dy = a.y - c.y;
            if (dy > R || dy < -R) continue;
            const d2 = dx * dx + dy * dy;
            if (d2 >= R * R || d2 < 1e-12) continue;
            const d = Math.sqrt(d2);
            this.contactPair(a, c, dx / d, dy / d, R - d);
          }
        }
      }
    }
  }

  // n points from c toward a. Position-level push-out, mass weighted.
  contactPair(a, c, nx, ny, d) {
    const wa = a.im, wc = c.im, w = wa + wc;
    if (!w) return;
    a.x += nx * d * (wa / w); a.y += ny * d * (wa / w);
    c.x -= nx * d * (wc / w); c.y -= ny * d * (wc / w);
    const key = a.uid < c.uid ? a.uid * 1048576 + c.uid : c.uid * 1048576 + a.uid;
    let r = this.pairC.get(key);
    if (!r) { r = { a, c, nx, ny, d: 0 }; this.pairC.set(key, r); }
    if (r.a === a) { r.nx = nx; r.ny = ny; } else { r.nx = -nx; r.ny = -ny; }
    r.d += d;
  }

  // Internal damping (Müller et al. 2007, §3.5): pull each particle's velocity
  // toward the body's rigid motion. Linear AND angular momentum are conserved;
  // only deformation (vibration / squash-and-restore) energy is removed.
  dampBody(b, k) {
    const ps = b.particles;
    let M = 0, cx = 0, cy = 0, vx = 0, vy = 0;
    for (const p of ps) { if (!p.im) return; M += p.m; cx += p.m * p.x; cy += p.m * p.y; vx += p.m * p.vx; vy += p.m * p.vy; }
    cx /= M; cy /= M; vx /= M; vy /= M;
    let L = 0, I = 0;
    for (const p of ps) {
      const rx = p.x - cx, ry = p.y - cy;
      L += p.m * (rx * p.vy - ry * p.vx);
      I += p.m * (rx * rx + ry * ry);
    }
    const w = I > 1e-9 ? L / I : 0;
    for (const p of ps) {
      const rx = p.x - cx, ry = p.y - cy;
      p.vx += k * (vx - w * ry - p.vx);
      p.vy += k * (vy + w * rx - p.vy);
    }
  }

  // Balance is a damped controller, not a spring: while the muscles are on,
  // the body's spin about its centroid is damped and capped (|ω| ≤ 5 rad/s),
  // otherwise an upright-seeking pose whips the body (and its head) around.
  // Linear momentum is unchanged.
  balanceDamping(b, h) {
    const ps = b.particles;
    let M = 0, cx = 0, cy = 0;
    for (const p of ps) { M += p.m; cx += p.m * p.x; cy += p.m * p.y; }
    cx /= M; cy /= M;
    let L = 0, I = 0;
    for (const p of ps) { const rx = p.x - cx, ry = p.y - cy; L += p.m * (rx * p.vy - ry * p.vx); I += p.m * (rx * rx + ry * ry); }
    if (I < 1e-9) return;
    const w = L / I;
    const k = Math.min(1, 6 * h);                  // ~6 /s angular damping
    const wMax = 5;
    let w2 = w * (1 - k);
    if (w2 > wMax) w2 = wMax; else if (w2 < -wMax) w2 = -wMax;
    const dw = w2 - w;
    if (!dw) return;
    for (const p of ps) { if (!p.im) continue; p.vx += -dw * (p.y - cy); p.vy += dw * (p.x - cx); }
  }

  // Body-level restitution bound (per impact episode). Position projection (shape matching, area,
  // stiff bones) turns floor push-out into rigid upward motion, i.e. it can
  // bounce a stone ball. Physically, a static contact can send a body back
  // at most e × its approach speed, so during a real impact (approach faster
  // than the bounce threshold) we remove any excess, uniformly (internal
  // motion untouched). Slow contacts (standing, standing up) are unaffected.
  restitutionBound(b, h) {
    const pre = b._pre, thr = this.bounceThreshold;
    const ep = b._ep || (b._ep = { ty: 0, vy: 0, ey: 0, tx: 0, vx: 0, ex: 0 });
    // open / extend an impact episode (lasts 150 ms after the last real impact)
    if (b._floor && pre.y > thr) { if (ep.ty <= 0) ep.done = false; ep.vy = ep.ty > 0 ? Math.max(ep.vy, pre.y) : pre.y; ep.ty = 0.15; }
    if ((b._wallL && pre.x < -thr) || (b._wallR && pre.x > thr)) { ep.vx = ep.tx > 0 ? Math.max(ep.vx, Math.abs(pre.x)) : Math.abs(pre.x); ep.tx = 0.15; }
    if (b._floor || b._wallL || b._wallR) ep.ey = ep.ex = Math.max(b._e, ep.ty > 0 || ep.tx > 0 ? ep.ey : 0);
    let dx = 0, dy = 0;
    // Outside impacts: the floor's reaction force is bounded by what the body
    // can actually push with. Props only need to hold their weight; characters
    // get (1 + pushOff)·m·g. Without this, a position-target muscle (e.g.
    // standing up from lying flat) is force-unlimited and launches the body.
    if (ep.ty <= 0 && b._floor) {
      const g = this.gravity * PPM * (1 - (b.particles[0]?.buoy || 0));
      const k = b.kind === 'character' ? (b.pushOff ?? 0.5) : 0.05;
      const allowed = pre.y - (1 + k) * Math.max(0, g) * h;
      const post = b.velocity();
      if (post.y < allowed) dy = allowed - post.y;
    }
    if (ep.ty > 0) {
      ep.ty -= h;
      if (b._floor) {
        const post = b.velocity();
        const target = -ep.ey * ep.vy;
        const allowed = Math.min(pre.y, target);
        if (post.y < allowed) dy = allowed - post.y;
        // Newton's law of restitution at body level: when the approach ends,
        // leave at e × impact speed (exact for rigid props, mild for characters)
        else if (!ep.done && post.y <= 0 && post.y > target && b.kind === 'prop') { dy = target - post.y; ep.done = true; }
      }
    }
    if (ep.tx > 0) {
      ep.tx -= h;
      const post = b.velocity();
      if (b._wallL) { const allowed = Math.max(pre.x, ep.ex * ep.vx); if (post.x > allowed) dx = allowed - post.x; }
      if (b._wallR) { const allowed = Math.min(pre.x, -ep.ex * ep.vx); if (post.x < allowed) dx = allowed - post.x; }
    }
    if (dx || dy) for (const p of b.particles) if (p.im) { p.vx += dx; p.vy += dy; }
  }

  // Velocity-level contact response (Macklin et al., "Small Steps in Physics
  // Simulation", 2019): restitution replaces the normal velocity using the
  // pre-solve approach speed, so push-outs never inject energy; Coulomb
  // friction is capped by μ times the normal impulse (≈ depth / h).
  velocityPass(h) {
    const thr = this.bounceThreshold;
    for (const c of this.staticC.values()) {
      const p = c.p, nx = c.nx, ny = c.ny;
      let tx = -ny, ty = nx;
      if (tx < 0 || (tx === 0 && ty < 0)) { tx = -tx; ty = -ty; }
      const vnPre = p.sx * nx + p.sy * ny;
      const vt = p.vx * tx + p.vy * ty;
      const e = Math.max(p.bo, c.bo);
      const vn2 = vnPre < -thr ? -e * vnPre : 0;
      const floor = ny < -0.5;
      const target = floor ? p.drive : 0;
      const maxF = Math.sqrt(p.fr * c.fr) * (c.d / h);
      const vt2 = vt - clamp(vt - target, -maxF, maxF);
      p.vx = vt2 * tx + vn2 * nx;
      p.vy = vt2 * ty + vn2 * ny;
      const B = p.body;
      if (floor) { B.contacts++; B._floor = true; }
      if (nx > 0.5) B._wallL = true;
      if (nx < -0.5) B._wallR = true;
      if (e > B._e) B._e = e;
      if (-vnPre > B.maxImpact) B.maxImpact = -vnPre;
    }
    for (const r of this.pairC.values()) {
      const a = r.a, c = r.c, nx = r.nx, ny = r.ny;
      const wa = a.im, wc = c.im, w = wa + wc;
      if (!w) continue;
      let tx = -ny, ty = nx;
      if (tx < 0 || (tx === 0 && ty < 0)) { tx = -tx; ty = -ty; }
      const vnPre = (a.sx - c.sx) * nx + (a.sy - c.sy) * ny;
      const rx = a.vx - c.vx, ry = a.vy - c.vy;
      const vn = rx * nx + ry * ny, vt = rx * tx + ry * ty;
      const e = Math.max(a.bo, c.bo);
      const dvn = (vnPre < -thr ? -e * vnPre : Math.max(0, Math.min(vn, 0))) - vn;
      const aTop = ny < -0.5, cTop = ny > 0.5;
      const target = (aTop ? a.drive : 0) - (cTop ? c.drive : 0);
      const maxF = Math.sqrt(a.fr * c.fr) * (r.d / h);
      const dvt = -clamp(vt - target, -maxF, maxF);
      const Jx = nx * dvn + tx * dvt, Jy = ny * dvn + ty * dvt;
      a.vx += Jx * (wa / w); a.vy += Jy * (wa / w);
      c.vx -= Jx * (wc / w); c.vy -= Jy * (wc / w);
      if (aTop) a.body.contacts++;
      if (cTop) c.body.contacts++;
      const impact = Math.max(0, -vnPre);
      if (impact > a.body.maxImpact) a.body.maxImpact = impact;
      if (impact > c.body.maxImpact) c.body.maxImpact = impact;
    }
  }

  nearestParticle(x, y, maxDist = 40) {
    let best = null, bd = maxDist;
    for (const b of this.bodies) {
      for (const p of b.particles) {
        const d = Math.hypot(p.x - x, p.y - y) - p.r * 0.6;
        if (d < bd) { bd = d; best = p; }
      }
    }
    return best;
  }
}
