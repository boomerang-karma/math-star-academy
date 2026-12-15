// controller.js — turns intent (move / jump / fly) into physically bounded action.
//
// Physics-first choices (and where we deliberately cheat, so you know):
//  • Walking speed follows Froude scaling: v = sqrt(Fr · g · legLength).
//    Fr ≈ 0.45 walking, ≈ 1.6 running — the same law that predicts real animals.
//  • Traction is a contact motor: feet ask for a tangential speed, the solver's
//    Coulomb friction caps it at μ·N. No ground contact → no traction.
//  • Jump: v = sqrt(2 · g · h), with h = jumpFactor × leg length. Only when grounded.
//  • Wings: each flap adds an upward impulse; spread wings add vertical drag.
//  • Hard impacts (> stunSpeed) switch the balance muscles off → ragdoll.
//  CHEATS (toggle with world.strict = true):
//  • Balance muscles act weakly while airborne (real bodies can't re-orient
//    without something to push on; games feel better if they can a little).
//  • Air control: a small horizontal accel while airborne.

import { PPM, clamp, makeRng } from './math.js';

export class Controller {
  constructor(body, world) {
    this.body = body;
    this.world = world;
    this.input = { move: 0, run: false, jump: false };
    this.prevJump = false;
    this.phase = 0;
    this.flap = 0;
    this.amp = 0;
    this.stun = 0;
    this.recover = 1;
    this.jumpCd = 0;
    this.flapCd = 0;
    this.goal = null;       // {type:'walkTo', x} | {type:'follow', target, dist} | {type:'wander'}
    this.grounded = false;
    this.airTime = 0;
    this.manual = false;
    this.wanderT = 0;
    this.lastVel = { x: 0, y: 0 };
    // seeded, so a scene replays identically (no Math.random anywhere in the sim)
    this.rng = makeRng(((body.genome && body.genome.seed) || 1) ^ 0x9e3779b9);
    this.t = this.rng.next() * 10;
    this.landSquash = 0;
    this.omega = 0;
  }

  speedTarget(run) {
    const b = this.body;
    const g = this.world.gravity;
    const Fr = run ? 1.6 : 0.45;
    const v = Math.sqrt(Fr * g * Math.max(0.1, b.legLen)) * (b.genome.traits.speed || 1);
    return v * PPM; // px/s
  }

  jumpSpeed() {
    const b = this.body;
    const h = (b.mat.jump || 1) * (b.genome.traits.jump || 1) * Math.max(0.15, b.legLen) * 0.9;
    return Math.sqrt(2 * this.world.gravity * h) * PPM;
  }

  update(dt) {
    const b = this.body, w = this.world;
    if (b.kind !== 'character' || !b.pose) return;
    this.t += dt;
    const h = w.h;
    const vel = b.velocity();
    this.lastVel = vel;
    const wasGrounded = this.grounded;
    this.grounded = b.contacts > 0;
    this.airTime = this.grounded ? 0 : this.airTime + dt;

    // --- AI goals produce the same inputs a player would.
    if (!this.manual && this.goal) this.think(dt);

    const inp = this.input;
    const move = clamp(inp.move, -1, 1);
    if (Math.abs(move) > 0.05) b.facing = move > 0 ? 1 : -1;

    // --- stun (ragdoll) on hard impacts
    if (b.maxImpact > (b.stunSpeed || 10 * PPM) && this.stun <= 0) this.stun = 1.4;
    if (this.stun > 0) { this.stun -= dt; this.recover = 0; }
    else this.recover = Math.min(1, this.recover + dt / 0.8);
    if (!wasGrounded && this.grounded) this.landSquash = 1;
    this.landSquash = Math.max(0, this.landSquash - dt * 4);

    // --- traction via contact motor
    const vT = this.speedTarget(inp.run);
    const drive = this.stun > 0 ? 0 : move * vT;
    for (const p of b.particles) p.drive = drive;

    // --- air control (cheat, disabled in strict mode)
    const airAccel = w.strict ? 0 : 2.5 * PPM;
    b.extAccel.x = !this.grounded && this.stun <= 0 ? move * airAccel * (Math.abs(vel.x) < vT ? 1 : 0) : 0;

    // --- jump / flap
    const jumpEdge = inp.jump && !this.prevJump;
    this.prevJump = inp.jump;
    this.jumpCd -= dt; this.flapCd -= dt;
    if (jumpEdge && this.stun <= 0) {
      if (this.grounded && this.jumpCd <= 0) {
        b.addVelocity(0, -this.jumpSpeed());
        this.jumpCd = 0.25;
      } else if (b.canFly && !this.grounded && this.flapCd <= 0) {
        const up = 3.6 * PPM;
        const target = Math.max(vel.y - up, -4.5 * PPM);
        b.addVelocity(0, target - vel.y);
        this.flapCd = 0.18;
        this.flap = 1;
      }
    }
    // gliding: spread wings → extra vertical drag while falling
    b.extDragY = b.canFly && !this.grounded && vel.y > 0 && this.stun <= 0 ? 2.2 : 0;

    // --- balance muscles
    const airFactor = w.strict ? 0 : 0.35;
    let alpha = (b.balanceBase || 0) * (this.grounded ? 1 : airFactor);
    if (this.stun > 0) alpha = 0;
    else alpha *= this.recover;            // muscles ramp back over 0.8 s after a stun
    b.pose.alpha = alpha;

    // --- gait: phase advances with real ground speed (no moonwalking)
    const speedFrac = clamp(Math.abs(vel.x) / Math.max(1, this.speedTarget(false)), 0, 1.4);
    const targetAmp = this.grounded ? speedFrac : 0.3;
    this.amp += (targetAmp - this.amp) * Math.min(1, dt * 8);
    const stride = b.stride || 20;
    this.omega = (Math.abs(vel.x) / (2 * stride)) * Math.PI; // gait phase rate, rad/s
    this.phase += this.omega * dt;
    if (!this.grounded && b.canFly) this.flap = Math.max(this.flap, 0.35);
    this.flap = Math.max(0, this.flap - dt * 2.5);
    this.applyGait();

    // A planted foot moves backward relative to the hips during stance. Ask the
    // ground for (target − that sweep), so the BODY ends up at the target speed
    // instead of target + sweep.
    if (this.grounded && this.stun <= 0) {
      const f = b.facing, A = (b.stride || 20) * this.amp;
      for (const gi of b.gait) {
        if (gi.role !== 'foot') continue;
        const ph = this.phase + gi.side * Math.PI;
        gi.p.drive = drive + f * A * Math.cos(ph) * this.omega;
      }
    }
  }

  applyGait() {
    const b = this.body, pose = b.pose;
    const f = b.facing;
    const A = (b.stride || 20) * this.amp;
    const lift = (b.stride || 20) * 0.55 * Math.min(1, this.amp);
    const breathe = Math.sin(this.t * 2.2) * (b.stride || 20) * 0.04;
    for (let i = 0; i < pose.base.length; i++) {
      const bs = pose.base[i];
      const o = pose.off[i];
      o.x = pose.mirror[i] ? f * bs.x : bs.x;
      o.y = bs.y;
    }
    const sq = this.landSquash;
    for (const gi of b.gait) {
      const bs = pose.base[gi.i], o = pose.off[gi.i];
      const ph = this.phase + gi.side * Math.PI;
      const mx = (dx) => f * dx; // local forward → world
      switch (gi.role) {
        case 'foot':
          o.x += mx(A * Math.sin(ph));
          o.y -= lift * Math.max(0, Math.cos(ph));
          break;
        case 'knee':
          o.x += mx(0.5 * A * Math.sin(ph) + (b.stride || 20) * 0.25);
          o.y -= 0.5 * lift * Math.max(0, Math.cos(ph));
          break;
        case 'hand':
          o.x += mx(-0.7 * A * Math.sin(ph));
          break;
        case 'elbow':
          o.x += mx(-0.35 * A * Math.sin(ph));
          break;
        case 'wing': {
          const ri = gi.ri;
          if (ri === undefined) break;
          const root = pose.off[ri];
          const rx = o.x - root.x, ry = o.y - root.y;
          const ang = f * (Math.sin(this.t * 22) * 0.9 * this.flap + (gi.side ? 0.1 : 0));
          const c = Math.cos(ang), s = Math.sin(ang);
          o.x = root.x + c * rx - s * ry;
          o.y = root.y + s * rx + c * ry;
          break;
        }
        case 'squish': {
          // blobs: lean into motion and squash on landing
          o.x += mx(bs.y * -0.12 * this.amp);
          o.y *= 1 - 0.18 * sq;
          o.x *= 1 + 0.12 * sq;
          break;
        }
        case 'seg': {
          o.y -= (b.stride || 20) * 0.35 * this.amp * Math.max(0, Math.sin(this.phase * 1.5 - gi.side * 0.9));
          break;
        }
      }
    }
    // idle breathing on the upper body (first pose entries are head/chest for bipeds)
    if (b.parts.chest && b.poseIndex) {
      const hi = b.poseIndex.get(b.parts.head), ci = b.poseIndex.get(b.parts.chest);
      if (hi !== undefined) pose.off[hi].y += breathe;
      if (ci !== undefined) pose.off[ci].y += breathe * 0.6;
    }
  }

  think(dt) {
    const b = this.body;
    const c = b.centroid();
    const g = this.goal;
    const inp = this.input;
    inp.run = !!g.run;
    if (g.type === 'walkTo') {
      const dx = g.x - c.x;
      inp.move = Math.abs(dx) < 12 ? 0 : Math.sign(dx);
      if (inp.move === 0) { this.goal = null; inp.run = false; }
    } else if (g.type === 'follow' && g.target) {
      const t = g.target.centroid();
      const dx = t.x - c.x;
      const dist = g.dist ?? 90;
      inp.move = Math.abs(dx) > dist ? Math.sign(dx) : 0;
      inp.run = Math.abs(dx) > dist * 4;
      inp.jump = t.y < c.y - 120 && Math.abs(dx) < 220 && this.grounded ? !inp.jump : false;
    } else if (g.type === 'flee' && g.target) {
      const t = g.target.centroid();
      const dx = c.x - t.x;
      inp.move = Math.abs(dx) < (g.dist ?? 300) ? Math.sign(dx) || 1 : 0;
      inp.run = true;
    } else if (g.type === 'wander') {
      this.wanderT -= dt;
      if (this.wanderT <= 0) {
        this.wanderT = 1 + this.rng.next() * 2.5;
        inp.move = [-1, 0, 0, 1][Math.floor(this.rng.next() * 4)];
      }
      if (c.x < 80) inp.move = 1;
      if (c.x > this.world.width - 80) inp.move = -1;
    } else if (g.type === 'patrol') {
      if (g.dir === undefined) g.dir = 1;
      if (c.x > g.x1) g.dir = -1;
      if (c.x < g.x0) g.dir = 1;
      inp.move = g.dir;
    }
  }

  // Diagnostics: the numbers behind the motion.
  stats() {
    const b = this.body, w = this.world;
    const v = this.lastVel;
    return {
      mass: b.mass,
      speed: Math.hypot(v.x, v.y) / PPM,
      vx: v.x / PPM, vy: v.y / PPM,
      grounded: this.grounded,
      contacts: b.contacts,
      stunned: this.stun > 0,
      walkSpeed: this.speedTarget(false) / PPM,
      runSpeed: this.speedTarget(true) / PPM,
      jumpHeight: Math.pow(this.jumpSpeed() / PPM, 2) / (2 * w.gravity),
      maxTraction: Math.sqrt(b.mat.friction * w.groundFriction) * w.gravity,
      ke: b.kineticEnergy(),
      legLen: b.legLen,
    };
  }
}
