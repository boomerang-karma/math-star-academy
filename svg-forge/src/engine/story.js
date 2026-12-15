// story.js — a tiny line-based script language for narratives & cutscenes.
//
//   title "The Lost Star"
//   actor hero = small red rubber robot with antenna
//   actor slimy = @Slimy            (← load "Slimy" from your character library)
//   place hero at 3m                (metres, or plain numbers = pixels)
//   say hero "Where is my star?"
//   walk hero right 2               (seconds)   |  walk hero to 9m  |  run ...
//   jump hero                        (waits until it lands)
//   say slimy "Boing!" &            (& = don't wait, run in parallel)
//   wait until hero near slimy
//   repeat 3 … end
//
// Everything is deterministic and local: commands only set controller inputs,
// the physics decides what actually happens.

import { PPM } from './math.js';

const MOOD_SET = ['happy', 'sad', 'angry', 'sleepy', 'surprised', 'cool', 'shy'];

function parseNum(tok, unitDefault = 'px') {
  if (tok === undefined) return NaN;
  const m = String(tok).match(/^(-?\d+(?:\.\d+)?)(m|px|s)?$/i);
  if (!m) return NaN;
  const v = parseFloat(m[1]);
  const unit = (m[2] || unitDefault).toLowerCase();
  return unit === 'm' ? v * PPM : v;
}

function tokenize(line) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push(m[1] !== undefined ? { s: m[1], q: true } : { s: m[2], q: false });
  return out;
}

export function parseStory(src) {
  const lines = String(src || '').split(/\r?\n/);
  const errors = [];
  const root = [];
  const stack = [{ body: root, n: 1 }];
  let title = null;
  const err = (ln, msg) => errors.push({ line: ln, msg });

  lines.forEach((raw, i) => {
    const ln = i + 1;
    let line = raw.replace(/(^|\s)(#|\/\/).*$/, '').trim();
    if (!line) return;
    let parallel = false;
    if (line.endsWith('&')) { parallel = true; line = line.slice(0, -1).trim(); }
    const T = tokenize(line);
    const kw = T[0].s.toLowerCase();
    const W = (k) => (T[k] ? T[k].s : undefined);
    const lw = (k) => (T[k] ? T[k].s.toLowerCase() : undefined);
    const push = (cmd) => stack[stack.length - 1].body.push({ ...cmd, line: ln, parallel });
    switch (kw) {
      case 'title': title = T.slice(1).map((t) => t.s).join(' '); break;
      case 'actor': {
        const m = line.match(/^actor\s+([A-Za-z_]\w*)\s*(?:(?:=|:)\s*(.+))?$/i);
        if (!m) { err(ln, 'expected: actor NAME = description   (or: actor NAME, to use a scene character)'); break; }
        push({ op: 'actor', id: m[1], spec: (m[2] || '').trim() });
        break;
      }
      case 'place': {
        const x = parseNum(W(3));
        if (lw(2) !== 'at' || Number.isNaN(x)) { err(ln, 'expected: place NAME at X [Y]'); break; }
        push({ op: 'place', id: W(1), x, y: T[4] ? parseNum(W(4)) : null });
        break;
      }
      case 'say':
      case 'think':
      case 'shout': {
        const q = T.find((t, k) => k >= 2 && t.q);
        if (!W(1) || !q) { err(ln, `expected: ${kw} NAME "text"`); break; }
        const fi = T.findIndex((t) => !t.q && t.s.toLowerCase() === 'for');
        const dur = fi > 0 ? parseNum(T[fi + 1]?.s, 's') : NaN;
        push({ op: 'say', id: W(1), text: kw === 'shout' ? q.s.toUpperCase() + '!' : q.s, dur: Number.isNaN(dur) ? null : dur });
        break;
      }
      case 'narrate':
      case 'caption': {
        const q = T.find((t) => t.q);
        if (!q) { err(ln, 'expected: narrate "text"'); break; }
        const fi = T.findIndex((t) => !t.q && t.s.toLowerCase() === 'for');
        const dur = fi > 0 ? parseNum(T[fi + 1]?.s, 's') : NaN;
        push({ op: 'narrate', text: q.s, dur: Number.isNaN(dur) ? null : dur });
        break;
      }
      case 'wait': {
        if (lw(1) === 'until') {
          if (lw(3) === 'near') push({ op: 'waitNear', id: W(2), target: W(4), dist: T[5] ? parseNum(W(5)) : 120 });
          else if (lw(3) === 'lands' || lw(3) === 'grounded') push({ op: 'waitLand', id: W(2) });
          else if (lw(3) === 'past' || lw(3) === 'beyond') push({ op: 'waitPast', id: W(2), x: parseNum(W(4)) });
          else err(ln, 'expected: wait until A near B | wait until A lands | wait until A past X');
          break;
        }
        const t = parseNum(W(1), 's');
        if (Number.isNaN(t)) { err(ln, 'expected: wait SECONDS'); break; }
        push({ op: 'wait', t });
        break;
      }
      case 'walk':
      case 'run': {
        const run = kw === 'run';
        if (lw(2) === 'to') {
          const x = parseNum(W(3));
          if (Number.isNaN(x)) { err(ln, `expected: ${kw} NAME to X`); break; }
          push({ op: 'walkTo', id: W(1), x, run });
        } else if (lw(2) === 'left' || lw(2) === 'right') {
          const t = T[3] ? parseNum(W(3), 's') : 1;
          push({ op: 'walkFor', id: W(1), dir: lw(2) === 'left' ? -1 : 1, t: Number.isNaN(t) ? 1 : t, run });
        } else err(ln, `expected: ${kw} NAME left|right SECONDS  or  ${kw} NAME to X`);
        break;
      }
      case 'jump': push({ op: 'jump', id: W(1) }); break;
      case 'flap':
      case 'fly': push({ op: 'flap', id: W(1), n: T[2] ? Math.max(1, Math.min(30, parseInt(W(2), 10) || 1)) : 4 }); break;
      case 'face': push({ op: 'face', id: W(1), dir: lw(2) === 'left' ? -1 : 1 }); break;
      case 'push': {
        const vx = parseFloat(W(2)), vy = parseFloat(W(3) ?? '0');
        if (Number.isNaN(vx)) { err(ln, 'expected: push NAME VX VY (m/s, up is negative)'); break; }
        push({ op: 'push', id: W(1), vx: vx * PPM, vy: (Number.isNaN(vy) ? 0 : vy) * PPM });
        break;
      }
      case 'mood': {
        const m = lw(2);
        if (!MOOD_SET.includes(m)) { err(ln, `mood must be one of: ${MOOD_SET.join(', ')}`); break; }
        push({ op: 'mood', id: W(1), mood: m });
        break;
      }
      case 'stun': push({ op: 'stun', id: W(1), t: T[2] ? parseNum(W(2), 's') : 1.5 }); break;
      case 'follow': push({ op: 'follow', id: W(1), target: W(2), dist: T[3] ? parseNum(W(3)) : 90 }); break;
      case 'flee': push({ op: 'flee', id: W(1), target: W(2) }); break;
      case 'wander': push({ op: 'wander', id: W(1) }); break;
      case 'patrol': push({ op: 'patrol', id: W(1), x0: parseNum(W(2)), x1: parseNum(W(3)) }); break;
      case 'stop': push({ op: 'stop', id: W(1) }); break;
      case 'camera': push({ op: 'camera', target: W(1) }); break;
      case 'remove': push({ op: 'remove', id: W(1) }); break;
      case 'gravity': {
        const g = parseFloat(W(1));
        if (Number.isNaN(g)) { err(ln, 'expected: gravity M_PER_S2'); break; }
        push({ op: 'gravity', g });
        break;
      }
      case 'repeat': {
        const n = Math.max(1, Math.min(50, parseInt(W(1), 10) || 1));
        const block = { op: 'repeat', n, body: [], line: ln, parallel: false };
        stack[stack.length - 1].body.push(block);
        stack.push({ body: block.body });
        break;
      }
      case 'end':
        if (stack.length > 1) stack.pop();
        else push({ op: 'end' });
        break;
      default:
        err(ln, `unknown command "${T[0].s}"`);
    }
  });
  if (stack.length > 1) err(lines.length, '"repeat" without matching "end"');
  // flatten repeat blocks
  const flat = [];
  const expand = (cmds) => { for (const c of cmds) { if (c.op === 'repeat') { for (let k = 0; k < c.n; k++) expand(c.body); } else flat.push(c); } };
  expand(root);
  return { title, commands: flat, errors };
}

export class StoryRunner {
  constructor(host, program) {
    this.host = host;
    this.cmds = program.commands;
    this.pc = 0;
    this.current = null;
    this.bg = [];
    this.done = false;
    this.time = 0;
    this.log = [];
  }

  actor(id, line) {
    const a = this.host.getActor(id);
    if (!a) { this.warn(line, `no actor "${id}" (declare it with: actor ${id} = ...)`); return null; }
    return a;
  }

  warn(line, msg) { this.log.push({ line, msg }); if (this.host.log) this.host.log(`line ${line}: ${msg}`); }

  start(cmd) {
    const H = this.host;
    const A = (id) => this.actor(id, cmd.line);
    const timer = (t) => { let r = t; return { update: (dt) => { r -= dt; }, done: () => r <= 0 }; };
    switch (cmd.op) {
      case 'actor': H.ensureActor(cmd.id, cmd.spec, cmd.line); return null;
      case 'place': { const a = A(cmd.id); if (a) H.place(a, cmd.x, cmd.y); return null; }
      case 'say': {
        const a = A(cmd.id); if (!a) return null;
        const dur = cmd.dur ?? Math.min(6, 1.1 + cmd.text.length * 0.055);
        H.say(a, cmd.text, dur);
        return timer(dur);
      }
      case 'narrate': {
        const dur = cmd.dur ?? Math.min(7, 1.5 + cmd.text.length * 0.05);
        H.narrate(cmd.text, dur);
        return timer(dur);
      }
      case 'wait': return timer(cmd.t);
      case 'waitNear': {
        const a = A(cmd.id), b = A(cmd.target); if (!a || !b) return null;
        let t = 0;
        return { update: (dt) => { t += dt; }, done: () => t > 30 || Math.abs(a.body.centroid().x - b.body.centroid().x) < cmd.dist };
      }
      case 'waitLand': {
        const a = A(cmd.id); if (!a) return null;
        let t = 0;
        return { update: (dt) => { t += dt; }, done: () => t > 0.15 && (a.ctrl.grounded || t > 6) };
      }
      case 'waitPast': {
        const a = A(cmd.id); if (!a) return null;
        let t = 0;
        return { update: (dt) => { t += dt; }, done: () => t > 30 || a.body.centroid().x > cmd.x };
      }
      case 'walkFor': {
        const a = A(cmd.id); if (!a) return null;
        const c = a.ctrl;
        c.goal = null; c.manual = true; c.input.move = cmd.dir; c.input.run = cmd.run;
        let r = cmd.t;
        return { update: (dt) => { r -= dt; if (r <= 0) { c.input.move = 0; c.input.run = false; c.manual = false; } }, done: () => r <= 0 };
      }
      case 'walkTo': {
        const a = A(cmd.id); if (!a) return null;
        const c = a.ctrl;
        c.manual = false; c.goal = { type: 'walkTo', x: cmd.x, run: cmd.run };
        let t = 0;
        return { update: (dt) => { t += dt; if (t > 20) { c.goal = null; c.input.move = 0; } }, done: () => !c.goal || t > 20 };
      }
      case 'jump': {
        const a = A(cmd.id); if (!a) return null;
        const c = a.ctrl;
        c.input.jump = true;
        let t = 0, left = false;
        return {
          update: (dt) => { t += dt; if (t > 0.05) c.input.jump = false; if (!c.grounded) left = true; },
          done: () => (left && c.grounded && t > 0.2) || t > 4,
        };
      }
      case 'flap': {
        const a = A(cmd.id); if (!a) return null;
        const c = a.ctrl;
        let t = 0, k = 0;
        return {
          update: (dt) => { t += dt; const want = Math.floor(t / 0.22); c.input.jump = want > k ? !c.input.jump : c.input.jump; if (want > k) k = want; if (k >= cmd.n * 2) c.input.jump = false; },
          done: () => k >= cmd.n * 2,
        };
      }
      case 'face': { const a = A(cmd.id); if (a) a.body.facing = cmd.dir; return null; }
      case 'push': { const a = A(cmd.id); if (a) a.body.addVelocity(cmd.vx, cmd.vy, H.world.h); return null; }
      case 'mood': { const a = A(cmd.id); if (a) H.setMood(a, cmd.mood); return null; }
      case 'stun': { const a = A(cmd.id); if (a) a.ctrl.stun = cmd.t; return timer(0); }
      case 'follow': { const a = A(cmd.id), b = A(cmd.target); if (a && b) { a.ctrl.manual = false; a.ctrl.goal = { type: 'follow', target: b.body, dist: cmd.dist }; } return null; }
      case 'flee': { const a = A(cmd.id), b = A(cmd.target); if (a && b) { a.ctrl.manual = false; a.ctrl.goal = { type: 'flee', target: b.body }; } return null; }
      case 'wander': { const a = A(cmd.id); if (a) { a.ctrl.manual = false; a.ctrl.goal = { type: 'wander' }; } return null; }
      case 'patrol': { const a = A(cmd.id); if (a) { a.ctrl.manual = false; a.ctrl.goal = { type: 'patrol', x0: cmd.x0, x1: cmd.x1 }; } return null; }
      case 'stop': { const a = A(cmd.id); if (a) { a.ctrl.goal = null; a.ctrl.input.move = 0; a.ctrl.input.run = false; } return null; }
      case 'camera': H.setCamera(cmd.target); return null;
      case 'remove': H.removeActorById(cmd.id); return null;
      case 'gravity': H.world.gravity = cmd.g; return null;
      case 'end': this.pc = this.cmds.length; return null;
    }
    return null;
  }

  tick(dt) {
    if (this.done) return;
    this.time += dt;
    for (const t of this.bg) t.update(dt);
    this.bg = this.bg.filter((t) => !t.done());
    if (this.current) {
      this.current.update(dt);
      if (!this.current.done()) return;
      this.current = null;
    }
    let guard = 0;
    while (this.pc < this.cmds.length && guard++ < 200) {
      const cmd = this.cmds[this.pc++];
      let task = null;
      try { task = this.start(cmd); } catch (e) { this.warn(cmd.line, String(e.message || e)); }
      if (!task) continue;
      if (cmd.parallel) { this.bg.push(task); continue; }
      this.current = task;
      return;
    }
    if (this.pc >= this.cmds.length && !this.current && !this.bg.length) this.done = true;
  }
}

export const STORY_EXAMPLE = `title "The Lost Star"
# Every line is a command. Numbers ending in m are metres.
actor robo = small red rubber robot with antenna
actor slimy = big green jelly slime with three eyes
place robo at 3m
place slimy at 8m
camera robo
narrate "Robo woke up and the star was gone."
say robo "Where is my star?"
walk robo right 1.5
say slimy "Boing! Looking for this?"
jump slimy
mood robo surprised
run robo to 7m
wait until robo near slimy 160
say robo "Give it back!"
mood slimy angry
push robo -4 -3
wait 1.2
mood robo sad
say slimy "Just kidding. Friends?" &
repeat 2
  jump slimy
end
mood robo happy
say robo "Friends!"
narrate "The end."`;
