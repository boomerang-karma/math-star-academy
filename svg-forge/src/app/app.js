// app.js — the studio UI. Everything here is plain DOM; the engine does the work.

import { Stage, VIEW_W, emptyScene } from '../engine/stage.js';
import { parsePrompt, PROMPT_EXAMPLES } from '../engine/prompt.js';
import { buildBody, normalizeGenome } from '../engine/builders.js';
import { MATERIALS, SURFACES, resolveMaterial } from '../engine/materials.js';
import { snapshotSvg, el } from '../engine/render.js';
import { STORY_EXAMPLE } from '../engine/story.js';
import { ENGINE_FILES, concatEngine, gameHtml } from '../engine/bundle.js';
import { PPM, hashString, smoothPath, polyPath, mixColor } from '../engine/math.js';
import { Store, slugId, download } from './store.js';

const $ = (id) => document.getElementById(id);
const store = new Store();
let library = [];
let scenes = [];
const MOODS = ['happy', 'sad', 'angry', 'sleepy', 'surprised', 'cool', 'shy'];
const SWATCHES = ['#2b2d42', '#e63946', '#f4a261', '#ffd166', '#57cc99', '#4895ef', '#9d4edd', '#ff8fab', '#9c6644', '#ffffff'];

const state = {
  mode: 'create', tool: 'select', sketching: false, strokes: [], skColor: '#2b2d42',
  selected: null, seedBump: 0, sceneId: null, drawing: null, dragging: false, panning: null, frame: 0, fpsT: 0, fpsN: 0,
};

// ------------------------------------------------------------ stage
const svg = $('stage');
const stage = new Stage(svg, {
  mode: 'edit',
  resolveCharacter: (name) => {
    const n = name.toLowerCase();
    const hit = library.find((l) => (l.doc.name || '').toLowerCase() === n || l.id === name);
    return hit ? hit.doc : null;
  },
  onEvent,
  onFrame,
});
stage.start();

function onEvent(type, data) {
  if (type === 'log') storyLog(data.msg, 'info');
  if (type === 'storyEnd') storyLog('Story finished.', 'ok');
  if (type === 'collect' && state.mode === 'play') updatePlayStatus();
  if (type === 'win') updatePlayStatus();
}

function onFrame(dt) {
  state.frame++;
  state.fpsN++; state.fpsT += dt;
  if (state.fpsT > 0.5) { $('fps').textContent = `${Math.round(state.fpsN / state.fpsT)} fps · ${countParticles()} particles`; state.fpsN = 0; state.fpsT = 0; }
  if (document.activeElement !== $('pan')) $('pan').value = Math.round(stage.camX);
  if (state.frame % 6 === 0) { updateStats(); if (state.mode === 'play') updatePlayStatus(); }
  if (state.selected && !stage.actors.includes(state.selected)) select(null);
}
const countParticles = () => stage.actors.reduce((n, a) => n + a.body.particles.length, 0);

function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

// ------------------------------------------------------------ modes & tools
function setMode(m) {
  state.mode = m;
  document.querySelectorAll('.modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== m; });
  stage.inputEnabled = m === 'play';
  if (m !== 'create' && state.sketching) toggleSketch(false);
  if (m === 'play') {
    setTool('select');
    const pl = stage.player();
    if (pl) stage.follow = pl; else toast('No player yet: select a character and set its Role to Player.', 3500);
    svg.focus();
    updatePlayStatus();
  }
  if (m === 'scene') setTool(state.tool === 'sketch' ? 'select' : state.tool);
  updateToolHint();
}

function setTool(t) {
  state.tool = t;
  document.querySelectorAll('#scene-tools button').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  svg.className.baseVal = 'tool-' + t;
  updateToolHint();
}

function currentTool() { return state.sketching ? 'sketch' : state.tool; }

function updateToolHint() {
  const hints = {
    select: 'Click a character to inspect it · drag a body part to throw it · drag empty space to pan',
    sketch: 'Drawing: loops become soft bodies, strokes become limbs, touching ends become joints',
    platform: 'Drag to draw a platform',
    star: 'Click to place a star', goal: 'Click to place the goal flag', hazard: 'Click to place spikes',
    erase: 'Click an item, platform or actor to delete it',
  };
  $('tool-hint').textContent = state.mode === 'play' ? 'Playing: arrows / WASD, space to jump, shift to run' : hints[currentTool()] || '';
}

document.querySelectorAll('.modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
document.querySelectorAll('#scene-tools button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

// ------------------------------------------------------------ pointer on stage
function scaleFactor() { const r = svg.getBoundingClientRect(); return Math.max(VIEW_W / r.width, 900 / r.height); }

function snapY(x, y) {
  let best = stage.world.groundY;
  for (const s of stage.world.segments) {
    const x0 = Math.min(s.ax, s.bx), x1 = Math.max(s.ax, s.bx);
    if (x < x0 || x > x1 || x1 - x0 < 1) continue;
    const t = (x - s.ax) / (s.bx - s.ax);
    const sy = s.ay + (s.by - s.ay) * t - 4;
    if (sy >= y - 30 && sy < best) best = sy;
  }
  return best;
}

svg.addEventListener('pointerdown', (e) => {
  if (e.button === 1 || e.button === 2) return;
  const p = stage.toWorld(e);
  const tool = currentTool();
  if (tool === 'sketch') {
    const s = { pts: [p], color: state.skColor, width: +$('sk-width').value, fill: $('sk-fill').checked };
    s.path = el('path', { fill: 'none', stroke: s.color, 'stroke-width': s.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, stage.editorLayer);
    state.drawing = s;
    svg.setPointerCapture(e.pointerId);
    return;
  }
  if (tool === 'platform') {
    const s = { pts: [p] };
    s.path = el('path', { fill: 'none', stroke: SURFACES[$('surface').value].color, 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-dasharray': '4 6' }, stage.editorLayer);
    state.drawing = s;
    svg.setPointerCapture(e.pointerId);
    return;
  }
  if (tool === 'star') { stage.addItem('star', p.x, p.y); return; }
  if (tool === 'goal' || tool === 'hazard') { stage.addItem(tool, p.x, snapY(p.x, p.y)); return; }
  if (tool === 'erase') { const r = stage.removeNear(p.x, p.y); if (r) toast(`Removed ${r}`); return; }
  const a = stage.actorAt(p.x, p.y);
  if (a) {
    select(a);
    stage.beginDrag(p.x, p.y);
    state.dragging = true;
    svg.setPointerCapture(e.pointerId);
  } else {
    state.panning = { x: e.clientX, cam: stage.camX };
    svg.setPointerCapture(e.pointerId);
  }
});

svg.addEventListener('pointermove', (e) => {
  const p = stage.toWorld(e);
  const d = state.drawing;
  if (d) {
    const last = d.pts[d.pts.length - 1];
    const minStep = currentTool() === 'platform' ? 24 : 3;
    if (Math.hypot(p.x - last.x, p.y - last.y) >= minStep) d.pts.push(p);
    d.path.setAttribute('d', polyPath(d.pts));
    return;
  }
  if (state.dragging) { stage.moveDrag(p.x, p.y); return; }
  if (state.panning) {
    stage.follow = null;
    stage.camX = state.panning.cam - (e.clientX - state.panning.x) * scaleFactor();
  }
});

function endPointer(e) {
  const d = state.drawing;
  if (d) {
    state.drawing = null;
    if (currentTool() === 'platform') {
      d.path.remove();
      const pts = d.pts.length >= 2 ? d.pts : null;
      if (pts) stage.addPlatform(pts, $('surface').value);
    } else {
      finishStroke(d);
    }
  }
  if (state.dragging) { stage.endDrag(); state.dragging = false; }
  state.panning = null;
}
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('wheel', (e) => { e.preventDefault(); stage.follow = null; stage.camX += (e.deltaX || e.deltaY) * scaleFactor(); }, { passive: false });
svg.addEventListener('contextmenu', (e) => e.preventDefault());

$('pan').max = stage.world.width - VIEW_W + 200;
$('pan').addEventListener('input', () => { stage.follow = null; stage.camX = +$('pan').value; });
$('pan-left').onclick = () => { stage.follow = null; stage.camX -= 400; };
$('pan-right').onclick = () => { stage.follow = null; stage.camX += 400; };

// ------------------------------------------------------------ create: prompt
const exBox = $('examples');
for (const ex of PROMPT_EXAMPLES) {
  const b = document.createElement('button');
  b.className = 'chip'; b.textContent = ex;
  b.onclick = () => { $('prompt-input').value = ex; buildFromPrompt(); };
  exBox.appendChild(b);
}

function spawnPoint() { return { x: stage.camX + VIEW_W / 2 + (Math.random() - 0.5) * 200, y: stage.world.groundY - 150 }; }

function buildFromPrompt(reroll = false) {
  const text = $('prompt-input').value.trim();
  if (!text) { toast('Type a description first'); return; }
  state.seedBump = reroll ? state.seedBump + 1 : 0;
  const seed = (hashString(text.toLowerCase()) + state.seedBump * 7919) >>> 0;
  const t0 = performance.now();
  const { genome, trace, ignored } = parsePrompt(text, seed);
  const sp = spawnPoint();
  const a = stage.addActor(genome, sp.x, sp.y);
  const ms = performance.now() - t0;
  showTrace(trace, ignored, ms, a);
  select(a);
}

function showTrace(trace, ignored, ms, a) {
  const box = $('trace');
  box.innerHTML = '';
  for (const t of trace) {
    const s = document.createElement('span');
    s.innerHTML = `<b></b> → `;
    s.firstChild.textContent = t.word;
    s.appendChild(document.createTextNode(t.meaning));
    box.appendChild(s);
  }
  for (const w of ignored) {
    const s = document.createElement('span');
    s.className = 'ign'; s.title = 'Not in the vocabulary, so ignored';
    s.textContent = w;
    box.appendChild(s);
  }
  const info = document.createElement('div');
  info.className = 'muted';
  info.style.width = '100%';
  info.textContent = `Built in ${ms.toFixed(1)} ms · ${a.body.particles.length} particles · ${a.body.sticks.length} constraints · 0 tokens`;
  box.appendChild(info);
}

$('build-btn').onclick = () => buildFromPrompt(false);
$('reroll-btn').onclick = () => buildFromPrompt(true);
$('prompt-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); buildFromPrompt(); } });

// ------------------------------------------------------------ create: sketch
for (const c of SWATCHES) {
  const b = document.createElement('button');
  b.style.background = c;
  b.title = c;
  if (c === state.skColor) b.classList.add('sel');
  b.onclick = () => { state.skColor = c; document.querySelectorAll('#swatches button').forEach((x) => x.classList.toggle('sel', x === b)); };
  $('swatches').appendChild(b);
}
for (const [k, m] of Object.entries(MATERIALS)) {
  for (const sel of [$('sk-material'), $('insp-material')]) {
    const o = document.createElement('option'); o.value = k; o.textContent = m.label; sel.appendChild(o);
  }
}
$('sk-material').value = 'rubber';
for (const [k, s] of Object.entries(SURFACES)) { const o = document.createElement('option'); o.value = k; o.textContent = `${s.label} (μ ${s.friction}, e ${s.bounce})`; $('surface').appendChild(o); }
for (const m of MOODS) { const o = document.createElement('option'); o.value = m; o.textContent = m; $('insp-mood').appendChild(o); }

function toggleSketch(on = !state.sketching) {
  state.sketching = on;
  $('sketch-toggle').textContent = on ? '■ Stop sketching' : '✏️ Start sketching';
  $('sketch-toggle').classList.toggle('on', on);
  if (on) { stage.paused = false; }
  svg.className.baseVal = 'tool-' + currentTool();
  updateToolHint();
}
$('sketch-toggle').onclick = () => toggleSketch();

function finishStroke(s) {
  const L = s.pts.reduce((acc, p, i) => (i ? acc + Math.hypot(p.x - s.pts[i - 1].x, p.y - s.pts[i - 1].y) : 0), 0);
  const closed = L > 70 && Math.hypot(s.pts[0].x - s.pts[s.pts.length - 1].x, s.pts[0].y - s.pts[s.pts.length - 1].y) < Math.max(28, L * 0.12);
  s.closed = closed;
  if (L < 10) {
    s.path.remove();
    s.path = el('circle', { cx: s.pts[0].x, cy: s.pts[0].y, r: s.width / 2 + 1, fill: s.color }, stage.editorLayer);
  } else {
    s.path.setAttribute('d', smoothPath(s.pts, closed));
    if (closed && s.fill) s.path.setAttribute('fill', fillFor(s.color));
  }
  state.strokes.push(s);
}
const fillFor = (c) => (c === '#ffffff' ? '#f1f3f5' : mixColor(c, '#ffffff', 0.62));

$('sketch-undo').onclick = () => { const s = state.strokes.pop(); if (s) s.path.remove(); };
$('sketch-clear').onclick = clearStrokes;
function clearStrokes() { for (const s of state.strokes) s.path.remove(); state.strokes = []; }

$('sketch-make').onclick = () => {
  if (!state.strokes.length) { toast('Draw something on the stage first (press "Start sketching")'); return; }
  let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of state.strokes) for (const p of s.pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const cx = (x0 + x1) / 2;
  const firstFill = state.strokes.find((s) => s.closed);
  const genome = normalizeGenome({
    plan: 'sketch', name: $('sk-name').value.trim() || 'Doodle', material: $('sk-material').value, scale: 1,
    seed: Date.now() >>> 0, mood: 'happy',
    colors: { body: firstFill ? fillFor(firstFill.color) : '#f1f3f5', accent: '#9d4edd', eye: '#1d1d1f' },
    sketch: {
      rigidity: +$('sk-rigid').value / 100, upright: $('sk-upright').checked, autoFace: $('sk-face').checked,
      strokes: state.strokes.map((s) => ({
        pts: s.pts.map((p) => [Math.round((p.x - cx) * 10) / 10, Math.round((p.y - y1) * 10) / 10]),
        color: s.color, width: s.width, closed: s.closed, fill: s.closed && s.fill ? fillFor(s.color) : 'none',
      })),
    },
  });
  const maxW = Math.max(...state.strokes.map((s) => s.width));
  const a = stage.addActor(genome, cx, y1 + maxW / 2 + 2);
  clearStrokes();
  select(a);
  toast(`"${genome.name}" is alive: ${a.body.particles.length} particles, ${a.body.sticks.length} constraints`);
};

// ------------------------------------------------------------ library
async function refreshLibrary() {
  try { library = await store.list('characters'); } catch (e) { library = []; toast('Library load failed: ' + e.message); }
  const box = $('library');
  box.innerHTML = '';
  $('lib-count').textContent = library.length ? `(${library.length})` : '';
  if (!library.length) { box.innerHTML = '<div class="hint" style="grid-column:1/-1">Nothing saved yet. Select a character and press 💾 Save in the Inspector.</div>'; return; }
  for (const item of library) {
    const card = document.createElement('div');
    card.className = 'card';
    const th = document.createElement('div');
    th.className = 'thumb';
    th.title = 'Add to stage';
    try { th.innerHTML = snapshotSvg(buildBody(item.doc, 0, 0), 92); } catch { th.textContent = '?'; }
    th.onclick = () => addFromLibrary(item);
    const nm = document.createElement('div');
    nm.className = 'nm'; nm.textContent = item.doc.name || item.id;
    const acts = document.createElement('div');
    acts.className = 'acts';
    const b = (label, title, fn) => { const x = document.createElement('button'); x.textContent = label; x.title = title; x.onclick = fn; acts.appendChild(x); };
    b('＋', 'Add to stage', () => addFromLibrary(item));
    b('⬇', 'Download JSON', () => download(`${item.id}.json`, JSON.stringify(item.doc, null, 1)));
    b('🗑', 'Delete', async () => { if (!confirm(`Delete "${item.doc.name}" from the library?`)) return; await store.del('characters', item.id); refreshLibrary(); });
    card.append(th, nm, acts);
    box.appendChild(card);
  }
}

function addFromLibrary(item) {
  const sp = spawnPoint();
  const a = stage.addActor(item.doc, sp.x, sp.y);
  select(a);
}

$('import-btn').onclick = () => $('import-file').click();
$('import-file').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const doc = JSON.parse(await f.text());
    if (doc.actors && doc.world) { stage.load(doc); syncSceneUi(); toast('Scene imported'); }
    else {
      const g = normalizeGenome(doc);
      g.libId = g.libId || slugId(g.name);
      await store.put('characters', g.libId, g);
      await refreshLibrary();
      toast(`Imported "${g.name}"`);
    }
  } catch (err) { toast('Import failed: ' + err.message); }
  e.target.value = '';
};

// ------------------------------------------------------------ inspector
const SLIDERS = ['scale', 'speed', 'jump', 'balance', 'bounce', 'friction', 'density'];

function select(a) {
  state.selected = a;
  stage.renderer.selected = a ? a.body : null;
  $('inspector').hidden = !a;
  $('inspector-empty').hidden = !!a;
  if (!a) return;
  const g = a.genome;
  const mat = resolveMaterial(g);
  $('insp-name').value = a.name;
  $('insp-plan').textContent = `${g.plan} · ${MATERIALS[g.material]?.label || g.material}${g.prompt ? ` · "${g.prompt}"` : ''}`;
  $('insp-role').value = a.role;
  $('insp-ai').value = a.ai?.type === 'follow' ? 'follow' : a.ai?.type || '';
  $('insp-material').value = g.material;
  $('insp-mood').value = g.mood;
  $('insp-color').value = toHex6(g.colors.body);
  $('insp-accent').value = toHex6(g.colors.accent);
  const vals = { scale: g.scale, speed: g.traits.speed, jump: g.traits.jump, balance: g.traits.balance, bounce: mat.bounce, friction: mat.friction, density: g.physics.densityScale ?? 1 };
  for (const k of SLIDERS) { $('t-' + k).value = vals[k]; $('o-' + k).textContent = (+vals[k]).toFixed(2); }
  const isChar = g.kind === 'character';
  for (const id of ['insp-ai', 'insp-mood', 't-speed', 't-jump', 't-balance']) $(id).disabled = !isChar;
  try { $('insp-thumb').innerHTML = snapshotSvg(buildBody(g, 0, 0), 68); } catch { $('insp-thumb').textContent = ''; }
  updateStats();
}

const toHex6 = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#888888');

function updateStats() {
  const a = state.selected;
  if (!a) return;
  const s = a.ctrl.stats();
  const rows = [
    ['Mass', `${s.mass.toFixed(1)} kg`],
    ['Speed', `${s.speed.toFixed(2)} m/s`],
    ['Velocity (x, y)', `${s.vx.toFixed(2)}, ${s.vy.toFixed(2)}`],
    ['Kinetic energy', `${s.ke.toFixed(1)} J`],
    ['Grounded', s.grounded ? `yes (${s.contacts} contacts)` : 'no'],
  ];
  if (a.genome.kind === 'character') {
    rows.push(
      ['Leg length', `${s.legLen.toFixed(2)} m`],
      ['Walk / run (Froude)', `${s.walkSpeed.toFixed(2)} / ${s.runSpeed.toFixed(2)} m/s`],
      ['Jump apex √(2gh)', `${s.jumpHeight.toFixed(2)} m`],
      ['Traction limit μg', `${s.maxTraction.toFixed(2)} m/s²`],
      ['State', s.stunned ? 'STUNNED (ragdoll)' : a.body.pose ? `balance α=${a.body.pose.alpha.toFixed(2)}` : '—'],
    );
  }
  $('insp-stats').innerHTML = rows.map(([k, v]) => `<tr class="${v.startsWith('STUN') ? 'warn' : ''}"><td>${k}</td><td>${v}</td></tr>`).join('');
}

function editGenome(mut) {
  const a = state.selected;
  if (!a) return;
  const g = JSON.parse(JSON.stringify(a.genome));
  mut(g);
  const n = stage.rebuildActor(a, normalizeGenome(g));
  stage.scene.actors = stage.serialize().actors;
  select(n);
}

$('insp-name').addEventListener('change', () => { const a = state.selected; if (!a) return; a.name = a.genome.name = $('insp-name').value.trim() || a.name; });
$('insp-role').addEventListener('change', () => { const a = state.selected; if (a) { stage.setRole(a, $('insp-role').value); toast(a.role === 'player' ? 'Player set: switch to ④ Play to control it' : `Role: ${a.role}`); } });
$('insp-ai').addEventListener('change', () => {
  const a = state.selected; if (!a) return;
  const v = $('insp-ai').value;
  const pl = stage.player();
  const c = a.body.centroid();
  if ((v === 'follow' || v === 'flee') && (!pl || pl === a)) { toast('Set a different character as Player first'); $('insp-ai').value = ''; return; }
  a.ai = v === 'follow' ? { type: 'follow', dist: 110 } : v === 'flee' ? { type: 'flee' } : v === 'patrol' ? { type: 'patrol', x0: c.x - 3 * PPM, x1: c.x + 3 * PPM } : v === 'wander' ? { type: 'wander' } : null;
  a.ctrl.manual = false;
  a.ctrl.input.move = 0;
  a.ctrl.goal = a.ai ? { ...a.ai, target: pl?.body } : null;
});
$('insp-material').addEventListener('change', () => editGenome((g) => { g.material = $('insp-material').value; delete g.physics.bounce; delete g.physics.friction; }));
$('insp-mood').addEventListener('change', () => { const a = state.selected; if (a) stage.setMood(a, $('insp-mood').value); });
$('insp-color').addEventListener('change', () => editGenome((g) => { g.colors.body = $('insp-color').value; }));
$('insp-accent').addEventListener('change', () => editGenome((g) => { g.colors.accent = $('insp-accent').value; }));
for (const k of SLIDERS) {
  $('t-' + k).addEventListener('input', () => { $('o-' + k).textContent = (+$('t-' + k).value).toFixed(2); });
  $('t-' + k).addEventListener('change', () => editGenome((g) => {
    const v = +$('t-' + k).value;
    if (k === 'scale') g.scale = v;
    else if (k === 'density') g.physics.densityScale = v;
    else if (k === 'bounce' || k === 'friction') g.physics[k] = v;
    else g.traits[k] = v;
  }));
}

$('insp-save').onclick = async () => {
  const a = state.selected; if (!a) return;
  const g = JSON.parse(JSON.stringify(a.genome));
  g.name = a.name;
  g.libId = g.libId || slugId(g.name);
  a.genome.libId = g.libId;
  try { await store.put('characters', g.libId, g); await refreshLibrary(); toast(`Saved "${g.name}" (${store.mode === 'server' ? 'server' : 'this browser'})`); }
  catch (e) { toast('Save failed: ' + e.message); }
};
$('insp-spawn').onclick = () => { const a = state.selected; if (a) { stage.setSpawnHere(a); toast('Spawn point set'); } };
$('insp-dup').onclick = () => {
  const a = state.selected; if (!a) return;
  const c = a.body.centroid();
  const g = JSON.parse(JSON.stringify(a.genome)); delete g.libId;
  select(stage.addActor(g, c.x + 140, stage.world.groundY - 100));
};
$('insp-svg').onclick = () => { const a = state.selected; if (a) download(`${slug(a.name)}.svg`, snapshotSvg(buildBody(a.genome, 0, 0), 512), 'image/svg+xml'); };
$('insp-json').onclick = () => { const a = state.selected; if (a) download(`${slug(a.name)}.json`, JSON.stringify({ ...a.genome, name: a.name }, null, 1)); };
$('insp-del').onclick = () => { const a = state.selected; if (a) { stage.removeActor(a); stage.scene.actors = stage.serialize().actors; select(null); } };
const slug = (s) => String(s || 'character').toLowerCase().replace(/[^a-z0-9]+/g, '-');

// ------------------------------------------------------------ top bar
$('debug-toggle').addEventListener('change', (e) => { stage.renderer.debug = e.target.checked; });
function togglePause() { stage.paused = !stage.paused; $('pause-btn').textContent = stage.paused ? '▶ Resume' : '⏸ Pause'; }
$('pause-btn').onclick = togglePause;
function stepOnce() { if (!stage.paused) togglePause(); stage.tick(stage.world.dt); stage.draw(1 / 60); }
$('step-btn').onclick = stepOnce;
function doReset() { stage.reset(); select(null); toast('Reset to spawn points'); }
$('reset-btn').onclick = doReset;

window.addEventListener('keydown', (e) => {
  const t = document.activeElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  if (e.key === 'p' || e.key === 'P') togglePause();
  else if (e.key === 'r' || e.key === 'R') doReset();
  else if (e.key === '.') stepOnce();
  else if (e.key === 'Escape') { if (state.sketching) toggleSketch(false); setTool('select'); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected && state.mode !== 'play') { stage.removeActor(state.selected); select(null); }
});

// ------------------------------------------------------------ scene panel
$('gravity').addEventListener('input', () => setGravity(+$('gravity').value));
document.querySelectorAll('[data-g]').forEach((b) => b.addEventListener('click', () => setGravity(+b.dataset.g)));
function setGravity(g) { stage.world.gravity = g; stage.scene.world.gravity = g; $('gravity').value = g; $('g-val').textContent = g.toFixed(2); }
$('timescale').addEventListener('input', () => { stage.timeScale = +$('timescale').value; $('ts-val').textContent = stage.timeScale.toFixed(2); });
$('strict').addEventListener('change', () => { stage.world.strict = $('strict').checked; stage.scene.world.strict = stage.world.strict; });

function syncSceneUi() {
  $('scene-name').value = stage.scene.name || '';
  setGravity(stage.world.gravity);
  $('strict').checked = !!stage.world.strict;
  if (stage.scene.story) $('story-input').value = stage.scene.story;
  $('pan').max = stage.world.width - VIEW_W + 200;
  select(null);
}

function currentSceneDoc() {
  const doc = stage.serialize();
  doc.name = $('scene-name').value.trim() || 'Untitled scene';
  doc.story = $('story-input').value;
  return doc;
}

$('scene-save').onclick = async () => {
  const doc = currentSceneDoc();
  state.sceneId = state.sceneId || slugId(doc.name);
  try { await store.put('scenes', state.sceneId, doc); await refreshScenes(); toast(`Scene "${doc.name}" saved`); }
  catch (e) { toast('Save failed: ' + e.message); }
};
$('scene-new').onclick = () => { if (!confirm('Start a new empty scene? (unsaved changes are lost)')) return; state.sceneId = null; stage.load(emptyScene()); syncSceneUi(); };
$('scene-demo').onclick = () => { state.sceneId = null; stage.load(demoScene()); syncSceneUi(); toast('Demo level loaded: switch to ④ Play'); };

async function refreshScenes() {
  try { scenes = await store.list('scenes'); } catch { scenes = []; }
  const box = $('scene-list');
  box.innerHTML = '';
  for (const s of scenes) {
    const row = document.createElement('div');
    row.className = 'item';
    const nm = document.createElement('span'); nm.textContent = s.doc.name || s.id;
    const load = document.createElement('button'); load.textContent = 'Load';
    load.onclick = () => { state.sceneId = s.id; stage.load(s.doc); syncSceneUi(); toast(`Loaded "${s.doc.name}"`); };
    const del = document.createElement('button'); del.textContent = '🗑';
    del.onclick = async () => { if (!confirm(`Delete scene "${s.doc.name}"?`)) return; await store.del('scenes', s.id); refreshScenes(); };
    row.append(nm, load, del);
    box.appendChild(row);
  }
}

$('export-scene').onclick = () => { const d = currentSceneDoc(); download(`${slug(d.name)}.scene.json`, JSON.stringify(d, null, 1)); };
$('export-game').onclick = async () => {
  try {
    const sources = {};
    await Promise.all(ENGINE_FILES.map(async (f) => {
      const r = await fetch(`src/engine/${f}.js`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`could not read ${f}.js`);
      sources[f] = await r.text();
    }));
    const doc = currentSceneDoc();
    const html = gameHtml(concatEngine(sources), doc, doc.name);
    download(`${slug(doc.name)}.html`, html, 'text/html');
    toast(`Exported ${(html.length / 1024).toFixed(0)} KB standalone game`);
  } catch (e) { toast('Export failed: ' + e.message); }
};

// ------------------------------------------------------------ story panel
$('story-input').value = STORY_EXAMPLE;
function storyLog(msg, cls = 'info') {
  const d = document.createElement('div');
  d.className = cls; d.textContent = msg;
  $('story-log').appendChild(d);
  $('story-log').scrollTop = 1e9;
}
$('story-run').onclick = () => {
  $('story-log').innerHTML = '';
  stage.paused = false; $('pause-btn').textContent = '⏸ Pause';
  const res = stage.runStory($('story-input').value);
  stage.scene.story = $('story-input').value;
  if (res.errors.length) { for (const e of res.errors) storyLog(`line ${e.line}: ${e.msg}`, 'err'); return; }
  storyLog(`Running${res.title ? ` "${res.title}"` : ''}…`, 'ok');
};
$('story-stop').onclick = () => { stage.stopStory(); storyLog('Stopped.', 'info'); };
$('story-example').onclick = () => { $('story-input').value = STORY_EXAMPLE; };

// ------------------------------------------------------------ play panel
function updatePlayStatus() {
  const pl = stage.player();
  const g = stage.game;
  $('play-status').innerHTML = pl
    ? `<b></b><br>Stars ${g.stars}/${g.total} · time ${g.time.toFixed(1)} s · falls ${g.deaths}${g.won ? '<br>🏁 <b>Level complete!</b>' : ''}`
    : '<span class="muted">No player in this scene.</span>';
  if (pl) $('play-status').querySelector('b').textContent = `Player: ${pl.name}`;
}

// ------------------------------------------------------------ demo level
function demoScene() {
  const P = (t) => parsePrompt(t).genome;
  const s = emptyScene();
  s.name = 'Demo: Star Hop';
  s.platforms = [
    { pts: [[700, 640], [980, 640]], kind: 'wood' },
    { pts: [[1150, 520], [1450, 470]], kind: 'ground' },
    { pts: [[1600, 790], [1800, 790]], kind: 'bouncy' },
    { pts: [[1950, 430], [2250, 430]], kind: 'ice' },
    { pts: [[2400, 600], [2650, 560], [2850, 600]], kind: 'ground' },
  ];
  s.items = [
    { type: 'star', x: 840, y: 590 }, { type: 'star', x: 1320, y: 440 }, { type: 'star', x: 2100, y: 380 },
    { type: 'star', x: 2650, y: 500 }, { type: 'hazard', x: 1300, y: 800, w: 200 }, { type: 'goal', x: 3050, y: 800 },
  ];
  s.actors = [
    { id: 'hero', name: 'Robo', genome: { ...P('small red rubber robot with antenna named Robo'), name: 'Robo' }, x: 250, y: 800, role: 'player' },
    { id: 'slime', name: 'Slimy', genome: { ...P('big green jelly slime with three eyes'), name: 'Slimy' }, x: 520, y: 800, role: 'npc', ai: { type: 'wander' } },
    { id: 'fox', name: 'Foxy', genome: { ...P('fast orange fox with pointy ears'), name: 'Foxy' }, x: 2500, y: 800, role: 'npc', ai: { type: 'patrol', x0: 2300, x1: 2900 } },
    { id: 'crate', name: 'Crate', genome: P('heavy wooden crate'), x: 1000, y: 800, role: 'prop' },
    { id: 'ball', name: 'Ball', genome: P('red rubber ball'), x: 1500, y: 700, role: 'prop' },
    { id: 'balloon', name: 'Balloon', genome: P('blue balloon'), x: 1900, y: 800, role: 'prop' },
  ];
  return s;
}

// ------------------------------------------------------------ autosave & boot
let lastSaved = '';
setInterval(() => {
  try {
    const s = JSON.stringify(currentSceneDoc());
    if (s !== lastSaved) { localStorage.setItem('svgforge:autosave', s); lastSaved = s; }
  } catch { /* quota or serialisation: ignore */ }
}, 4000);

(async function boot() {
  const mode = await store.init();
  const pill = $('storage-status');
  pill.textContent = mode === 'server' ? `● Self-hosted library${store.auth ? ' (token)' : ''}` : '● Browser storage only';
  pill.classList.toggle('local', mode !== 'server');
  pill.title = mode === 'server' ? 'Saved to the server\'s data/ folder and shared across devices' : 'No server API found: saving to this browser\'s localStorage. Run server.py to share across devices.';
  let restored = false;
  try {
    const auto = localStorage.getItem('svgforge:autosave');
    if (auto) { stage.load(JSON.parse(auto)); restored = true; }
  } catch { /* corrupt autosave */ }
  if (!restored) stage.load(demoScene());
  syncSceneUi();
  await Promise.all([refreshLibrary(), refreshScenes()]);
  setMode('create');
})();
