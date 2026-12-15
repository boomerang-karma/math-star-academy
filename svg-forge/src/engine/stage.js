// stage.js — the runtime: world + renderer + controllers + camera + game rules
// + story host. The editor uses it, and exported games embed exactly this file,
// so what you test in the studio is what ships.

import { PPM, clamp, fmt, uid } from './math.js';
import { World, makeSegment } from './physics.js';
import { SURFACES } from './materials.js';
import { buildBody, normalizeGenome } from './builders.js';
import { parsePrompt } from './prompt.js';
import { Controller } from './controller.js';
import { SvgRenderer, el } from './render.js';
import { parseStory, StoryRunner } from './story.js';

export const VIEW_W = 1600, VIEW_H = 900;

export function emptyScene() {
  return {
    v: 1, name: 'Untitled scene',
    world: { width: 3200, gravity: 9.81, groundFriction: 0.8, strict: false },
    platforms: [], items: [], actors: [], story: '',
  };
}

export class Stage {
  constructor(svg, opts = {}) {
    this.svg = svg;
    this.opts = opts;
    this.mode = opts.mode || 'edit';
    this.resolveCharacter = opts.resolveCharacter || (() => null);
    this.onEvent = opts.onEvent || (() => {});
    this.onFrame = opts.onFrame || null;
    svg.setAttribute('viewBox', `0 0 ${VIEW_W} ${VIEW_H}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.innerHTML = '';
    this.buildLayers();
    this.actors = [];
    this.storyIds = new Map();
    this.benched = []; // scene actors a story's cast temporarily replaces
    this.camX = 0;
    this.follow = null;          // actor or null
    this.paused = false;
    this.timeScale = 1;
    this.keys = new Set();
    this.inputEnabled = this.mode === 'play';
    this.game = { stars: 0, total: 0, won: false, time: 0, deaths: 0 };
    this.caption = null;
    this.message = null;
    this.story = null;
    this.acc = 0;
    this.last = 0;
    this.load(opts.scene || emptyScene());
    this.bindKeys();
    if (opts.touchControls) this.buildTouchControls();
  }

  // ------------------------------------------------------------ layers
  buildLayers() {
    const svg = this.svg;
    const defs = el('defs', {}, svg);
    const sky = el('linearGradient', { id: 'sf-sky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el('stop', { offset: '0', 'stop-color': '#dbeafe' }, sky);
    el('stop', { offset: '1', 'stop-color': '#fdf8ef' }, sky);
    el('rect', { x: 0, y: 0, width: VIEW_W, height: VIEW_H, fill: 'url(#sf-sky)' }, svg);
    el('circle', { cx: 1380, cy: 130, r: 60, fill: '#ffe8a3' }, svg);
    this.parallax = el('g', {}, svg);
    this.worldG = el('g', {}, svg);
    this.groundG = el('g', {}, this.worldG);
    this.platformG = el('g', {}, this.worldG);
    this.itemG = el('g', {}, this.worldG);
    this.bodyG = el('g', {}, this.worldG);
    this.editorLayer = el('g', {}, this.worldG);
    this.overlayG = el('g', {}, this.worldG);
    this.bubbleG = el('g', {}, this.worldG);
    this.hud = el('g', { 'font-family': 'ui-rounded, system-ui, sans-serif' }, svg);
    this.renderer = new SvgRenderer(this.bodyG, this.overlayG, this.bubbleG);
  }

  drawBackdrop() {
    const W = this.world.width, gY = this.world.groundY;
    this.parallax.innerHTML = '';
    // distant hills (parallax 0.3)
    let d = `M0 ${gY}`;
    for (let x = 0; x <= W * 0.5 + VIEW_W; x += 200) d += `Q${x + 100} ${gY - 140 - ((x * 7) % 90)} ${x + 200} ${gY}`;
    el('path', { d: d + 'Z', fill: '#cfe3c4' }, this.parallax);
    for (let i = 0; i < 9; i++) {
      const cx = 120 + i * 420, cy = 120 + ((i * 53) % 110);
      const c = el('g', { opacity: 0.9 }, this.parallax);
      for (const [dx, dy, r] of [[0, 0, 34], [36, -12, 42], [78, 0, 32]]) el('circle', { cx: cx + dx, cy: cy + dy, r, fill: '#ffffff' }, c);
    }
    this.groundG.innerHTML = '';
    el('rect', { x: -400, y: gY, width: W + 800, height: VIEW_H - gY + 200, fill: '#e3efd4' }, this.groundG);
    el('rect', { x: -400, y: gY, width: W + 800, height: 8, fill: '#8bb174' }, this.groundG);
    // metre ruler: physics is in SI units, so show the scale
    let ticks = '';
    for (let x = 0; x <= W; x += PPM) ticks += `M${x} ${gY + 8}v${x % (5 * PPM) === 0 ? 16 : 7}`;
    el('path', { d: ticks, stroke: '#9bb08a', 'stroke-width': 1.5 }, this.groundG);
    for (let x = 0; x <= W; x += 5 * PPM) {
      const t = el('text', { x: x + 3, y: gY + 38, 'font-size': 13, fill: '#7d9070', 'font-family': 'ui-monospace, monospace' }, this.groundG);
      t.textContent = `${x / PPM} m`;
    }
    // world edges
    el('rect', { x: -400, y: 0, width: 400, height: VIEW_H, fill: '#e9ecef' }, this.groundG);
    el('rect', { x: W, y: 0, width: 400, height: VIEW_H, fill: '#e9ecef' }, this.groundG);
  }

  // ------------------------------------------------------------ scene
  load(scene) {
    this.stopStory();
    this.scene = JSON.parse(JSON.stringify({ ...emptyScene(), ...scene, world: { ...emptyScene().world, ...(scene.world || {}) } }));
    for (const a of this.actors) this.renderer.remove(a.body);
    this.actors = [];
    this.storyIds.clear();
    const sw = this.scene.world;
    this.world = new World({ width: sw.width, gravity: sw.gravity, groundFriction: sw.groundFriction, groundY: 800 });
    this.world.strict = !!sw.strict;
    this.drawBackdrop();
    this.platformG.innerHTML = '';
    for (const pl of this.scene.platforms) this.realizePlatform(pl);
    this.itemG.innerHTML = '';
    this.items = [];
    for (const it of this.scene.items) this.realizeItem(it);
    for (const a of this.scene.actors) this.spawnActor(a);
    this.relinkAi();
    this.game = { stars: 0, total: this.items.filter((i) => i.type === 'star').length, won: false, time: 0, deaths: 0 };
    this.follow = this.player() || null;
    this.renderHud();
  }

  // follow / flee goals point at the player's *body*, which changes on rebuild.
  relinkAi() {
    const pl = this.player();
    for (const a of this.actors) {
      const g = a.ctrl.goal;
      if (g && (g.type === 'follow' || g.type === 'flee') && (!g.target || !this.world.bodies.includes(g.target))) {
        if (pl && pl !== a) g.target = pl.body; else a.ctrl.goal = null;
      }
    }
  }

  serialize() {
    const s = JSON.parse(JSON.stringify(this.scene));
    s.world.gravity = this.world.gravity;
    s.world.strict = !!this.world.strict;
    s.actors = [...this.actors, ...this.benched].filter((a) => !a.fromStory).map((a) => ({ id: a.id, name: a.name, genome: a.genome, x: a.spawn.x, y: a.spawn.y, role: a.role, ai: a.ai ? { ...a.ai, target: undefined } : null }));
    return s;
  }

  reset() { this.load(this.serialize()); }

  player() { return this.actors.find((a) => a.role === 'player') || null; }

  // ------------------------------------------------------------ actors
  spawnActor(spec) {
    const genome = normalizeGenome(spec.genome);
    const body = buildBody(genome, spec.x, spec.y ?? this.world.groundY);
    this.world.addBody(body);
    const ctrl = new Controller(body, this.world);
    body.controller = ctrl;
    const a = {
      id: spec.id || uid('actor'), name: spec.name || genome.name, genome, role: spec.role || (genome.kind === 'prop' ? 'prop' : 'npc'),
      spawn: { x: spec.x, y: spec.y ?? this.world.groundY }, body, ctrl, ai: spec.ai || null, fromStory: !!spec.fromStory,
    };
    if (a.ai) ctrl.goal = { ...a.ai };
    this.renderer.add(body);
    this.actors.push(a);
    return a;
  }

  addActor(genome, x, y, role) {
    const a = this.spawnActor({ genome, x, y, role });
    this.scene.actors = this.serialize().actors;
    return a;
  }

  removeActor(a) {
    this.world.removeBody(a.body);
    this.renderer.remove(a.body);
    this.actors = this.actors.filter((x) => x !== a);
    for (const [k, v] of this.storyIds) if (v === a) this.storyIds.delete(k);
    if (this.follow === a) this.follow = this.player();
    if (this.renderer.selected === a.body) this.renderer.selected = null;
  }

  setRole(a, role) {
    if (role === 'player') for (const o of this.actors) if (o.role === 'player') o.role = o.genome.kind === 'prop' ? 'prop' : 'npc';
    a.role = role;
    if (role === 'player') this.follow = a;
    this.relinkAi();
  }

  setSpawnHere(a) {
    const c = a.body.centroid();
    a.spawn = { x: c.x, y: a.body.bottom() };
  }

  actorAt(x, y) {
    let best = null, bd = 50;
    for (const a of this.actors) {
      const bb = a.body.aabb;
      if (x >= bb.x0 - 6 && x <= bb.x1 + 6 && y >= bb.y0 - 6 && y <= bb.y1 + 6) {
        const c = a.body.centroid();
        const d = Math.hypot(c.x - x, c.y - y) * 0.2;
        if (d < bd) { bd = d; best = a; }
      }
    }
    if (best) return best;
    const p = this.world.nearestParticle(x, y, 40);
    return p ? this.actors.find((a) => a.body === p.body) : null;
  }

  rebuildActor(a, genome) {
    const c = a.body.centroid();
    const bottom = a.body.bottom();
    const role = a.role;
    this.removeActor(a);
    const n = this.spawnActor({ id: a.id, name: genome.name, genome, x: c.x, y: bottom, role, ai: a.ai });
    n.spawn = a.spawn;
    this.relinkAi();
    return n;
  }

  // ------------------------------------------------------------ platforms & items
  realizePlatform(pl) {
    const surf = { ...(SURFACES[pl.kind] || SURFACES.ground), kind: pl.kind || 'ground' };
    // cache fields are non-enumerable so JSON serialisation never sees the cycle
    Object.defineProperty(pl, '_segs', { value: [], enumerable: false, writable: true, configurable: true });
    for (let i = 0; i < pl.pts.length - 1; i++) {
      const [ax, ay] = pl.pts[i], [bx, by] = pl.pts[i + 1];
      const s = makeSegment(ax, ay, bx, by, surf);
      s.platform = pl;
      this.world.segments.push(s);
      pl._segs.push(s);
    }
    const d = pl.pts.map((p, i) => (i ? 'L' : 'M') + fmt(p[0]) + ' ' + fmt(p[1])).join('');
    const g = el('g', { class: 'platform' }, this.platformG);
    el('path', { d, stroke: '#5c677d', 'stroke-width': 11, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none', opacity: 0.35, transform: 'translate(0 4)' }, g);
    el('path', { d, stroke: surf.color, 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }, g);
    if (pl.kind === 'bouncy') el('path', { d, stroke: '#ffffff', 'stroke-width': 2, 'stroke-dasharray': '6 8', fill: 'none' }, g);
    Object.defineProperty(pl, '_g', { value: g, enumerable: false, writable: true, configurable: true });
  }

  addPlatform(pts, kind = 'ground') {
    if (pts.length < 2) return null;
    const pl = { pts: pts.map((p) => [Math.round(p.x ?? p[0]), Math.round(p.y ?? p[1])]), kind };
    this.scene.platforms.push(pl);
    this.realizePlatform(pl);
    return pl;
  }

  removePlatform(pl) {
    this.world.segments = this.world.segments.filter((s) => s.platform !== pl);
    pl._g?.remove();
    this.scene.platforms = this.scene.platforms.filter((p) => p !== pl);
  }

  realizeItem(it) {
    const g = el('g', { class: 'item', transform: `translate(${fmt(it.x)} ${fmt(it.y)})` }, this.itemG);
    if (it.type === 'star') {
      el('path', { d: starPath(18, 8), fill: '#ffd166', stroke: '#e09f3e', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, g);
    } else if (it.type === 'goal') {
      el('path', { d: 'M0 0V-120', stroke: '#495057', 'stroke-width': 5, 'stroke-linecap': 'round' }, g);
      el('path', { d: 'M2 -120L62 -100L2 -80Z', fill: '#e63946', stroke: '#9d0208', 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
      el('circle', { cx: 0, cy: -122, r: 6, fill: '#ffd166' }, g);
    } else if (it.type === 'hazard') {
      const w = it.w || 160;
      let d = `M${-w / 2} 0`;
      for (let x = -w / 2; x < w / 2; x += 20) d += `L${x + 10} -22L${x + 20} 0`;
      el('path', { d: d + 'Z', fill: '#adb5bd', stroke: '#495057', 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
    }
    const item = { ...it, g, taken: false, src: it };
    this.items.push(item);
    return item;
  }

  addItem(type, x, y, extra = {}) {
    const it = { type, x: Math.round(x), y: Math.round(y), ...extra };
    this.scene.items.push(it);
    const r = this.realizeItem(it);
    if (type === 'star') this.game.total++;
    return r;
  }

  removeNear(x, y) {
    // items first, then platforms, then actors
    for (const it of this.items) {
      if (Math.hypot(it.x - x, (it.y - (it.type === 'goal' ? 60 : 10)) - y) < (it.type === 'hazard' ? (it.w || 160) / 2 : 50)) {
        it.g.remove();
        this.items = this.items.filter((i) => i !== it);
        this.scene.items = this.scene.items.filter((i) => i !== it.src);
        return 'item';
      }
    }
    for (const pl of this.scene.platforms) {
      for (const s of pl._segs || []) {
        const t = clamp(((x - s.ax) * s.dx + (y - s.ay) * s.dy) / (s.len * s.len), 0, 1);
        if (Math.hypot(s.ax + s.dx * t - x, s.ay + s.dy * t - y) < 18) { this.removePlatform(pl); return 'platform'; }
      }
    }
    const a = this.actorAt(x, y);
    if (a) { this.removeActor(a); return 'actor'; }
    return null;
  }

  // ------------------------------------------------------------ loop
  start() {
    if (this.running) return;
    this.running = true;
    const frame = (t) => {
      if (!this.running) return;
      const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 1 / 60;
      this.last = t;
      if (!this.paused) {
        this.acc += dt * this.timeScale;
        let n = 0;
        while (this.acc >= this.world.dt && n < 4) { this.tick(this.world.dt); this.acc -= this.world.dt; n++; }
        if (n === 4) this.acc = 0;
      }
      this.draw(dt);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  stop() { this.running = false; }

  tick(dt) {
    const pl = this.player();
    if (pl && this.inputEnabled) {
      const k = this.keys;
      const L = k.has('ArrowLeft') || k.has('a') || k.has('A') || k.has('tl');
      const R = k.has('ArrowRight') || k.has('d') || k.has('D') || k.has('tr');
      pl.ctrl.manual = true;
      pl.ctrl.goal = null;
      pl.ctrl.input.move = (R ? 1 : 0) - (L ? 1 : 0);
      pl.ctrl.input.run = k.has('Shift');
      pl.ctrl.input.jump = k.has(' ') || k.has('ArrowUp') || k.has('w') || k.has('W') || k.has('tj');
    }
    for (const a of this.actors) a.ctrl.update(dt);
    this.world.step(dt);
    if (this.story) {
      this.story.tick(dt);
      if (this.story.done) { this.story = null; this.onEvent('storyEnd', {}); }
    }
    this.gameRules(dt);
  }

  gameRules(dt) {
    const pl = this.player();
    if (!pl || this.game.won) return;
    this.game.time += dt;
    const ps = pl.body.particles;
    for (const it of this.items) {
      if (it.taken) continue;
      if (it.type === 'star') {
        if (ps.some((p) => Math.hypot(p.x - it.x, p.y - it.y) < p.r + 20)) {
          it.taken = true;
          it.g.setAttribute('visibility', 'hidden');
          this.game.stars++;
          this.onEvent('collect', { stars: this.game.stars, total: this.game.total });
        }
      } else if (it.type === 'goal') {
        if (ps.some((p) => Math.abs(p.x - it.x) < 30 && p.y > it.y - 125 && p.y < it.y + 5)) {
          if (this.game.stars >= this.game.total) {
            this.game.won = true;
            this.flash(`🏁 You win!  ${this.game.time.toFixed(1)} s`, 4);
            this.onEvent('win', { ...this.game });
          } else this.flash(`Collect all stars first (${this.game.stars}/${this.game.total})`, 1.2);
        }
      } else if (it.type === 'hazard') {
        const w = it.w || 160;
        if (ps.some((p) => p.x > it.x - w / 2 && p.x < it.x + w / 2 && p.y + p.r > it.y - 22 && p.y - p.r < it.y + 4)) {
          this.game.deaths++;
          this.flash('Ouch! Back to the start.', 1.4);
          this.onEvent('hazard', {});
          const n = this.rebuildActor(pl, pl.genome);
          n.body.translate(n.spawn.x - n.body.centroid().x, n.spawn.y - n.body.bottom());
          n.body.stop();
          this.follow = n;
          return;
        }
      }
    }
  }

  draw(dt) {
    this.renderer.update();
    // camera
    if (this.follow && this.actors.includes(this.follow)) {
      const c = this.follow.body.centroid();
      const target = clamp(c.x - VIEW_W / 2, -100, this.world.width - VIEW_W + 100);
      this.camX += (target - this.camX) * Math.min(1, dt * 4);
    }
    this.camX = clamp(this.camX, -200, Math.max(0, this.world.width - VIEW_W + 200));
    this.worldG.setAttribute('transform', `translate(${fmt(-this.camX)} 0)`);
    this.parallax.setAttribute('transform', `translate(${fmt(-this.camX * 0.3)} 0)`);
    if (this.caption && performance.now() > this.caption.until) { this.caption = null; this.renderHud(); }
    if (this.message && performance.now() > this.message.until) { this.message = null; this.renderHud(); }
    if (this.hudDirty || this.player()) this.renderHud();
    if (this.onFrame) this.onFrame(dt);
  }

  // ------------------------------------------------------------ HUD
  flash(text, secs = 2) { this.message = { text, until: performance.now() + secs * 1000 }; this.hudDirty = true; }

  renderHud() {
    this.hudDirty = false;
    const h = this.hud;
    h.innerHTML = '';
    const pl = this.player();
    if (pl && this.game.total) {
      const g = el('g', { transform: 'translate(24 24)' }, h);
      el('rect', { width: 170, height: 46, rx: 12, fill: '#ffffff', opacity: 0.85, stroke: '#ced4da' }, g);
      el('path', { d: starPath(14, 6), transform: 'translate(28 23)', fill: '#ffd166', stroke: '#e09f3e', 'stroke-width': 2 }, g);
      const t = el('text', { x: 52, y: 30, 'font-size': 20, fill: '#2b2d42', 'font-weight': 700 }, g);
      t.textContent = `${this.game.stars} / ${this.game.total}`;
      const tt = el('text', { x: 118, y: 30, 'font-size': 15, fill: '#6c757d', 'font-family': 'ui-monospace, monospace' }, g);
      tt.textContent = `${this.game.time.toFixed(0)}s`;
    }
    if (this.caption) {
      const w = Math.min(1300, this.caption.text.length * 12 + 60);
      const g = el('g', { transform: `translate(${VIEW_W / 2} ${VIEW_H - 50})` }, h);
      el('rect', { x: -w / 2, y: -30, width: w, height: 48, rx: 14, fill: '#2b2d42', opacity: 0.85 }, g);
      const t = el('text', { x: 0, y: 2, 'font-size': 21, fill: '#ffffff', 'text-anchor': 'middle', 'font-style': 'italic' }, g);
      t.textContent = this.caption.text;
    }
    if (this.message) {
      const g = el('g', { transform: `translate(${VIEW_W / 2} 90)` }, h);
      const w = this.message.text.length * 14 + 60;
      el('rect', { x: -w / 2, y: -34, width: w, height: 52, rx: 16, fill: '#ffffff', stroke: '#2b2d42', 'stroke-width': 2.5 }, g);
      const t = el('text', { x: 0, y: 0, 'font-size': 24, fill: '#2b2d42', 'text-anchor': 'middle', 'font-weight': 700 }, g);
      t.textContent = this.message.text;
    }
  }

  buildTouchControls() {
    const h = el('g', {}, this.svg);
    const btn = (x, label, key) => {
      const g = el('g', { transform: `translate(${x} ${VIEW_H - 90})`, style: 'cursor:pointer;touch-action:none' }, h);
      el('circle', { r: 46, fill: '#ffffff', opacity: 0.7, stroke: '#adb5bd', 'stroke-width': 2 }, g);
      const t = el('text', { y: 12, 'font-size': 34, 'text-anchor': 'middle', fill: '#495057' }, g);
      t.textContent = label;
      const on = (e) => { e.preventDefault(); this.keys.add(key); };
      const off = (e) => { e.preventDefault(); this.keys.delete(key); };
      g.addEventListener('pointerdown', on); g.addEventListener('pointerup', off); g.addEventListener('pointerleave', off); g.addEventListener('pointercancel', off);
    };
    btn(80, '◀', 'tl'); btn(200, '▶', 'tr'); btn(VIEW_W - 90, '⤒', 'tj');
  }

  // ------------------------------------------------------------ input
  bindKeys() {
    const isTyping = () => { const t = document.activeElement; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable); };
    this._kd = (e) => {
      if (!this.inputEnabled || isTyping()) return;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) e.preventDefault();
      this.keys.add(e.key);
    };
    this._ku = (e) => { this.keys.delete(e.key); if (e.key === 'Shift') this.keys.delete('Shift'); };
    window.addEventListener('keydown', this._kd);
    window.addEventListener('keyup', this._ku);
    window.addEventListener('blur', () => this.keys.clear());
  }

  toWorld(evt) {
    const pt = this.svg.createSVGPoint();
    pt.x = evt.clientX; pt.y = evt.clientY;
    const m = this.worldG.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  beginDrag(x, y) {
    const p = this.world.nearestParticle(x, y, 45);
    if (!p) return null;
    this.world.drag = { p, x, y };
    return p;
  }
  moveDrag(x, y) { if (this.world.drag) { this.world.drag.x = x; this.world.drag.y = y; } }
  endDrag() { this.world.drag = null; }

  // ------------------------------------------------------------ story host
  runStory(text) {
    const prog = parseStory(text);
    if (prog.errors.length) return { errors: prog.errors };
    // remove actors created by a previous story run
    for (const a of [...this.actors]) if (a.fromStory) this.removeActor(a);
    this.storyIds.clear();
    this.unbench();
    this.story = new StoryRunner(this, prog);
    return { errors: [], title: prog.title };
  }

  stopStory() {
    this.story = null;
    this.caption = null;
    this.unbench();
  }

  // A story `actor NAME = ...` whose name matches a scene actor takes its place
  // for the run; the scene actor is set aside (still saved) and comes back on
  // Stop, Reset or the next run. Use `actor NAME` with no description to direct
  // the scene's own character instead.
  bench(a) {
    this.removeActor(a);
    this.benched.push(a);
  }

  unbench() {
    if (!this.benched) return;
    for (const a of this.benched) {
      this.world.addBody(a.body);
      this.renderer.add(a.body);
      this.actors.push(a);
    }
    this.benched = [];
    if (!this.follow) this.follow = this.player();
    this.relinkAi();
  }

  getActor(id) {
    if (!id) return null;
    if (this.storyIds.has(id)) return this.storyIds.get(id);
    const low = id.toLowerCase();
    return this.actors.find((a) => a.id === id || (a.name || '').toLowerCase() === low) || null;
  }

  ensureActor(id, spec, line) {
    const existing = this.getActor(id);
    if (existing && !spec) return existing;
    if (existing && existing.fromStory) this.removeActor(existing);
    else if (existing) { this.bench(existing); this.log(`line ${line}: "${id}" replaces the scene's ${existing.name} during this story`); }
    if (!spec) { this.log(`line ${line}: the scene has no character named "${id}" — give one: actor ${id} = description`); spec = id; }
    let genome;
    if (spec.startsWith('@')) {
      genome = this.resolveCharacter(spec.slice(1).trim());
      if (!genome) { this.log(`line ${line}: no saved character named "${spec.slice(1).trim()}" — building from text instead`); genome = parsePrompt(spec.slice(1)).genome; }
    } else genome = parsePrompt(spec).genome;
    genome = { ...genome, name: genome.name && genome.name !== 'Unnamed' ? genome.name : id };
    const k = this.storyIds.size;
    const x = this.camX + 300 + k * 220;
    const a = this.spawnActor({ genome, x, y: this.world.groundY, role: genome.kind === 'prop' ? 'prop' : 'npc', fromStory: true });
    a.name = id;
    this.storyIds.set(id, a);
    return a;
  }

  place(a, x, y) {
    const c = a.body.centroid();
    const bottom = a.body.bottom();
    a.body.translate(x - c.x, (y ?? this.world.groundY) - bottom);
    a.body.stop();
  }

  say(a, text, dur) { this.renderer.say(a.body, text, dur); }
  narrate(text, dur) { this.caption = { text, until: performance.now() + dur * 1000 }; this.renderHud(); }
  setCamera(target) {
    if (!target || target === 'free') { this.follow = null; return; }
    const n = parseFloat(target);
    if (!Number.isNaN(n) && /^-?\d/.test(target)) { this.follow = null; this.camX = (/m$/.test(target) ? n * PPM : n) - VIEW_W / 2; return; }
    const a = this.getActor(target);
    if (a) this.follow = a;
  }
  setMood(a, mood) {
    a.genome.mood = mood;
    for (const op of a.body.skin) if (op.t === 'head' || op.t === 'face') op.mood = mood;
    this.renderer.refresh(a.body);
  }
  removeActorById(id) { const a = this.getActor(id); if (a) this.removeActor(a); }
  log(msg) { this.onEvent('log', { msg }); }
}

export function starPath(R, r) {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r : R;
    d += (i ? 'L' : 'M') + fmt(Math.cos(a) * rr) + ' ' + fmt(Math.sin(a) * rr);
  }
  return d + 'Z';
}
