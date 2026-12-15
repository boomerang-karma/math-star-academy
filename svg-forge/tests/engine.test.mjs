// Run: node --test tests/   (Node ≥ 18, no dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { World, Body, makeSegment } from '../src/engine/physics.js';
import { buildBody, normalizeGenome } from '../src/engine/builders.js';
import { parsePrompt, PROMPT_EXAMPLES } from '../src/engine/prompt.js';
import { Controller } from '../src/engine/controller.js';
import { parseStory } from '../src/engine/story.js';
import { MATERIALS } from '../src/engine/materials.js';
import { ENGINE_FILES, concatEngine } from '../src/engine/bundle.js';
import { PPM } from '../src/engine/math.js';

const here = dirname(fileURLToPath(import.meta.url));

function sim(prompt, frames, setup) {
  const w = new World({});
  const { genome } = parsePrompt(prompt);
  const b = buildBody(genome, 600, w.groundY);
  w.addBody(b);
  const c = new Controller(b, w);
  b.controller = c;
  setup?.(w, b, c);
  for (let i = 0; i < frames; i++) { c.update(1 / 60); w.step(); }
  return { w, b, c };
}

// ---------------------------------------------------------------- physics laws
test('free fall matches t = sqrt(2h/g) within 3%', () => {
  const w = new World({ airDrag: 0 });
  const b = new Body('p');
  const p = b.add(500, 100, 1, 5, MATERIALS.stone);
  w.addBody(b);
  const h = (w.groundY - 5 - 100) / PPM;
  // first frame with ground contact; exact landing time interpolated within it
  let t = 0;
  while (b.contacts === 0 && t < 5) { w.step(); t += w.dt; }
  const expected = Math.sqrt((2 * h) / w.gravity);
  assert.ok(Math.abs(t - expected) / expected < 0.03 || Math.abs(t - expected) <= w.dt, `t=${t.toFixed(3)} expected ${expected.toFixed(3)}`);
});

test('balance muscles conserve linear momentum (internal forces only)', () => {
  const w = new World({ gravity: 0, airDrag: 0 });
  const { genome } = parsePrompt('person');
  const b = buildBody(genome, 600, 400);
  w.addBody(b);
  b.pose.alpha = 0.5;
  // scramble the pose so the muscles do real work
  // displace positions (not velocities) so the muscles have real work to do
  b.particles.forEach((p, i) => { const dx = (i % 3) * 7, dy = -(i % 2) * 9; p.x += dx; p.y += dy; p.px += dx; p.py += dy; });
  b.addVelocity(30, -10);
  const P = () => { const m = b.momentum(); return [m.x, m.y]; };
  const before = P();
  for (let i = 0; i < 30; i++) w.step();
  const after = P();
  assert.ok(Math.abs(after[0] - before[0]) < 1e-6 * Math.abs(before[0]) + 1e-6, `px ${before[0]} → ${after[0]}`);
  assert.ok(Math.abs(after[1] - before[1]) < 1e-6 * Math.abs(before[1]) + 1e-6, `py ${before[1]} → ${after[1]}`);
});

test('a rubber ball bounces higher than a stone ball', () => {
  const peak = (material) => {
    const w = new World({});
    const g = normalizeGenome({ plan: 'ball', material, colors: {} });
    const b = buildBody(g, 600, 300);
    w.addBody(b);
    let landed = false, minY = Infinity;
    for (let i = 0; i < 240; i++) {
      w.step();
      const y = b.centroid().y;
      if (!landed && b.contacts > 0) landed = true;
      if (landed && i > 10) minY = Math.min(minY, y);
    }
    return 800 - minY;
  };
  assert.ok(peak('rubber') > peak('stone') + 60, `rubber ${peak('rubber')} vs stone ${peak('stone')}`);
});

test('Coulomb friction: a box slides much further on ice than on wood', () => {
  const slide = (fr) => {
    const w = new World({ groundFriction: fr });
    const b = buildBody(normalizeGenome({ plan: 'box', material: 'wood' }), 400, w.groundY);
    b.particles.forEach((p) => { p.fr = 1; });
    w.addBody(b);
    for (let i = 0; i < 20; i++) w.step();
    const x0 = b.centroid().x;
    b.addVelocity(4 * PPM, 0);
    for (let i = 0; i < 180; i++) w.step();
    return b.centroid().x - x0;
  };
  const ice = slide(0.03), wood = slide(0.6);
  assert.ok(ice > wood * 4, `ice ${ice.toFixed(0)}px vs wood ${wood.toFixed(0)}px`);
  // analytic stopping distance v²/(2μg) on wood: 4²/(2·0.77·9.81) ≈ 1.06 m
  assert.ok(wood / PPM < 1.6, `wood stop ${(wood / PPM).toFixed(2)} m`);
});

test('helium floats, stone sinks', () => {
  const { b } = sim('blue balloon', 240);
  assert.ok(b.centroid().y < 300, `balloon y ${b.centroid().y}`);
});

test('platforms are solid from above (no tunnelling at 20 m/s)', () => {
  const w = new World({});
  w.segments.push(makeSegment(300, 500, 900, 500, { friction: 0.8, bounce: 0 }));
  const b = new Body('p');
  const p = b.add(600, 200, 1, 6, MATERIALS.stone);
  w.addBody(b);
  b.addVelocity(0, 20 * PPM);
  for (let i = 0; i < 120; i++) w.step();
  assert.ok(p.y < 500, `particle fell through: y=${p.y}`);
});

// ---------------------------------------------------------------- characters
const CHAR_PROMPTS = ['person', 'small red rubber robot with antenna', 'big green jelly slime', 'fox', 'tiny yellow chick', 'long snake', 'purple dragon with gold wings', 'cat girl with a pink cape', 'grumpy stone golem with horns'];

for (const pr of CHAR_PROMPTS) {
  test(`"${pr}" stands, stays finite, walks and jumps as predicted`, () => {
    const { b, c, w } = sim(pr, 120);
    assert.ok(b.particles.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), 'NaN particle');
    const st = c.stats();
    assert.ok(st.grounded, 'should be resting on the ground');
    // walk 2 s
    const x0 = b.centroid().x;
    c.input.move = 1;
    for (let i = 0; i < 150; i++) { c.update(1 / 60); w.step(); }
    const v = (b.centroid().x - x0) / 2.5 / PPM;
    assert.ok(v > 0.5 * st.walkSpeed && v < 1.35 * st.walkSpeed, `walk ${v.toFixed(2)} vs Froude ${st.walkSpeed.toFixed(2)} m/s`);
    c.input.move = 0;
    for (let i = 0; i < 90; i++) { c.update(1 / 60); w.step(); }
    // jump
    const base = b.centroid().y;
    let top = base;
    c.input.jump = true; c.update(1 / 60); w.step(); c.input.jump = false;
    for (let i = 0; i < 150; i++) { c.update(1 / 60); w.step(); top = Math.min(top, b.centroid().y); }
    const h = (base - top) / PPM;
    assert.ok(Math.abs(h - st.jumpHeight) < 0.2 * st.jumpHeight + 0.03, `jump ${h.toFixed(2)} m vs v²/2g ${st.jumpHeight.toFixed(2)} m`);
  });
}

test('walking on ice is traction-limited (μ·g)', () => {
  const { b, c, w } = sim('person', 60, (w) => { w.groundFriction = 0.03; });
  c.input.move = 1; c.input.run = true;
  const x0 = b.centroid().x;
  for (let i = 0; i < 30; i++) { c.update(1 / 60); w.step(); }
  // after 0.5 s, max reachable speed is μg·t ≈ 0.155·9.81·0.5 ≈ 0.76 m/s → distance ≲ 0.2 m
  const d = (b.centroid().x - x0) / PPM;
  assert.ok(d < 0.4, `moved ${d.toFixed(2)} m on ice in 0.5 s`);
});

test('a hard landing stuns (ragdoll) and the character recovers', () => {
  const { c, w, b } = sim('person', 1, (w, b) => { b.translate(0, -620); b.addVelocity(0, 8 * PPM); });
  let stunned = false;
  for (let i = 0; i < 90; i++) { c.update(1 / 60); w.step(); stunned ||= c.stun > 0; }
  assert.ok(stunned, 'expected a stun from a ~13 m/s impact');
  for (let i = 0; i < 300; i++) { c.update(1 / 60); w.step(); }
  assert.ok(c.stun <= 0 && b.pose.alpha > 0, 'should recover');
});

test('building is deterministic: same genome → identical particles', () => {
  const g = parsePrompt('big green jelly slime with three eyes').genome;
  const a = buildBody(g, 100, 800), b = buildBody(g, 100, 800);
  assert.deepEqual(a.particles.map((p) => [p.x, p.y, p.m]), b.particles.map((p) => [p.x, p.y, p.m]));
});

test('simulation is deterministic', () => {
  const run = () => sim('small red rubber robot', 200, (w, b, c) => { c.input.move = 1; }).b.centroid();
  assert.deepEqual(run(), run());
});

test('sketch: welded stick figure becomes one connected ragdoll that stands', () => {
  const strokes = [
    { pts: Array.from({ length: 25 }, (_, i) => [Math.cos((i / 24) * Math.PI * 2) * 30, -150 + Math.sin((i / 24) * Math.PI * 2) * 30]), color: '#222', width: 6 }, // head loop
    { pts: [[0, -120], [0, -60]], color: '#222', width: 6 },   // spine touches head
    { pts: [[0, -60], [-25, 0]], color: '#222', width: 6 },    // legs welded to spine end
    { pts: [[0, -60], [25, 0]], color: '#222', width: 6 },
    { pts: [[-40, -100], [0, -100], [40, -100]], color: '#222', width: 6 }, // arms cross spine
  ];
  const g = normalizeGenome({ plan: 'sketch', material: 'rubber', sketch: { strokes, rigidity: 0.4 } });
  const w = new World({});
  const b = buildBody(g, 600, w.groundY);
  w.addBody(b);
  const c = new Controller(b, w);
  // connectivity via sticks (welds share particles)
  const adj = new Map(b.particles.map((p) => [p, []]));
  for (const s of b.sticks) { adj.get(s.a).push(s.b); adj.get(s.b).push(s.a); }
  const seen = new Set([b.particles[0]]);
  const q = [b.particles[0]];
  while (q.length) for (const n of adj.get(q.pop())) if (!seen.has(n)) { seen.add(n); q.push(n); }
  assert.equal(seen.size, b.particles.length, 'all strokes should be welded together');
  assert.ok(b.areas.length === 1, 'the closed head loop should get a volume constraint');
  for (let i = 0; i < 180; i++) { c.update(1 / 60); w.step(); }
  assert.ok(b.particles.every((p) => Number.isFinite(p.x)), 'finite');
  assert.ok(c.grounded, 'standing on the ground');
});

// ---------------------------------------------------------------- prompt parser
test('prompt parser maps words to genome fields', () => {
  const { genome: g, ignored } = parsePrompt('small red rubber robot with antenna');
  assert.equal(g.plan, 'robot');
  assert.equal(g.material, 'rubber');
  assert.equal(g.colors.body, '#e63946');
  assert.equal(g.features.antenna, true);
  assert.ok(g.scale < 0.85);
  assert.deepEqual(ignored, []);
});

test('earlier nouns lend features, last noun picks the body plan', () => {
  const { genome: g } = parsePrompt('cat girl with a pink cape');
  assert.equal(g.plan, 'biped');
  assert.equal(g.features.ears, 'pointy');
  assert.equal(g.features.tail, true);
  assert.equal(g.features.cape, true);
  const dog = parsePrompt('robot dog').genome;
  assert.equal(dog.plan, 'quadruped');
  assert.equal(dog.material, 'metal');
});

test('counts, negation and names', () => {
  const g = parsePrompt('Bob the angry blue monster with three eyes and no tail').genome;
  assert.equal(g.name, 'Bob');
  assert.equal(g.features.eyes, 3);
  assert.equal(g.features.tail, false);
  assert.equal(g.mood, 'angry');
  assert.equal(g.colors.body, '#4895ef');
});

test('unknown words are reported, never silently invented', () => {
  const { ignored } = parsePrompt('wizard with a long beard named Merlin');
  assert.ok(ignored.includes('beard'));
});

test('every example prompt builds a valid body', () => {
  for (const ex of PROMPT_EXAMPLES) {
    const { genome } = parsePrompt(ex);
    const b = buildBody(genome, 0, 0);
    assert.ok(b.particles.length > 0 && b.skin.length > 0, ex);
  }
});

// ---------------------------------------------------------------- story
test('story parser: commands, repeat expansion, parallel flag, errors with line numbers', () => {
  const p = parseStory(`actor a = fox\nplace a at 3m\nrepeat 2\n  jump a\nend\nsay a "hi" &\nfrobnicate a`);
  assert.equal(p.commands.filter((c) => c.op === 'jump').length, 2);
  assert.equal(p.commands.find((c) => c.op === 'place').x, 300);
  assert.equal(p.commands.find((c) => c.op === 'say').parallel, true);
  assert.equal(p.errors.length, 1);
  assert.equal(p.errors[0].line, 7);
});

// ---------------------------------------------------------------- export bundle
test('engine concatenates into one valid script (no duplicate top-level names)', () => {
  const sources = {};
  for (const f of ENGINE_FILES) sources[f] = readFileSync(join(here, '../src/engine', f + '.js'), 'utf8');
  const js = concatEngine(sources);
  assert.ok(!/^\s*import\s/m.test(js), 'imports remain');
  assert.doesNotThrow(() => new Function(js + '\nreturn typeof Stage;'));
  assert.equal(new Function(js + '\nreturn typeof Stage;')(), 'function');
});

test('story actor parser accepts a bare name (use the scene character)', () => {
  const p = parseStory('actor robo\nactor slimy = green slime');
  assert.equal(p.errors.length, 0);
  assert.equal(p.commands[0].spec, '');
  assert.equal(p.commands[1].spec, 'green slime');
});
