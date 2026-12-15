# SVG Forge

A self-hosted studio for building physics-driven SVG characters, scenes, stories and small games.
**No AI model runs when you build or play.** Prompts go through a local lexicon and grammar. Characters are
soft bodies made of particles and constraints, rendered as inline SVG. Exported games are single
HTML files that run offline.

```
python3 server.py                # http://127.0.0.1:8080
node --test tests/engine.test.mjs  # 28 engine tests, ~1 s
```

Requirements: Python ≥ 3.8 (stdlib only) and any modern browser. Node ≥ 18 is only needed for the tests.
There is no build step and no package install.

## What you can do

| Mode | What it does |
|---|---|
| **Create** | Type a prompt (`big green jelly slime with three eyes`) and get a character in about 1 ms, with a trace of how each word was used and a list of words it ignored. Or **sketch**: a closed loop becomes a pressurised soft body, an open stroke becomes a limb, touching strokes are welded into joints, and a tap places a dot. The Inspector tunes material, mood, colours, scale, speed, jump, balance, bounce, friction and density. It also shows live physics (mass, momentum, KE, Froude walk speed, jump apex, traction limit). |
| **Scene** | Platforms (ground / ice / bouncy / wood), stars, goal and spikes; gravity presets (Earth, Moon, Mars, Jupiter, zero-g), time scale, and a *strict physics* toggle. Save scenes to the server and export a **standalone game HTML**. |
| **Story** | A line-based script language that sets characters' *intent*. Physics decides what actually happens. |
| **Play** | Arrows/WASD to walk, Shift to run, Space/↑ to jump or flap. Drag any body part to throw it; a hard landing stuns the character into a ragdoll. Touch controls appear in exported games. |

## Hosting

```
python3 server.py --host 0.0.0.0 --port 8080       # expose on your LAN
FORGE_TOKEN=some-long-secret python3 server.py --host 0.0.0.0
FORGE_DATA=/srv/forge-data python3 server.py
```

- Data is stored as plain JSON files in `data/characters/` and `data/scenes/`. Writes are atomic (temp file + rename).
- With `FORGE_TOKEN` set, every write (PUT/DELETE) needs the `X-Forge-Token` header. The UI asks for it once and
  keeps it in localStorage. **Reads are not protected.** If the server binds to a non-local address without a
  token, it prints a warning.
- IDs must match `^[A-Za-z0-9_-]{1,80}$`. Bodies are limited to 2 MB, and `/data/` and dotfiles are never served.
- There is no TLS, no user accounts and no rate limiting. For anything beyond a home LAN, put it behind a
  reverse proxy (Caddy/nginx) that adds HTTPS and auth.
- If you open `index.html` without the server (or the API is missing), the library falls back to the browser's
  localStorage. The badge in the top bar shows which store is in use.

API: `GET /api/health`, `GET /api/{characters|scenes}`, `GET|PUT|DELETE /api/{characters|scenes}/{id}`.

## Architecture

```
index.html, styles.css         light-theme three-column studio
src/engine/                    shared by the studio AND every exported game
  math.js        units (PPM = 100 px/m), seeded RNG (mulberry32), FNV-1a hash, path/colour helpers
  materials.js   material + surface tables (density, restitution, μ, compliance, damping, buoyancy)
  physics.js     XPBD soft-body world
  builders.js    genome → particles, constraints, balance pose, SVG skin ops
  prompt.js      text → genome (lexicon + grammar, with trace)
  controller.js  walking/jumping/flying "muscles", stun/ragdoll, simple AI goals
  render.js      SVG skins, faces, hats, speech bubbles, debug skeleton
  story.js       story DSL parser + runner
  stage.js       runtime: scene, actors, items, game rules, camera, input, HUD
  bundle.js      concatenates the engine into one <script> for game export
src/app/         studio UI (app.js) and storage (store.js)
server.py        stdlib HTTP server + JSON file store
tests/           node:test engine tests
```

### Character genome (≈1 KB JSON, deterministic)

Everything about a character is in its genome. The same genome and seed always build the same body, and
the simulation is deterministic (`Math.random` is not used in the sim).

```json
{"v":1,"kind":"character","name":"Robo","prompt":"small red rubber robot with antenna named Robo",
 "seed":1,"plan":"robot","scale":0.76,"material":"rubber","mood":"happy",
 "features":{"eyes":2,"antenna":true,"hat":"none","tail":false,"wings":false,"...":"..."},
 "colors":{"body":"#e63946","accent":"#4cc9f0","eye":"#1d1d1f"},
 "traits":{"speed":1,"jump":1,"balance":1},"physics":{}}
```

Plans: `biped robot quadruped bird blob worm` (characters), `ball box balloon rock plank` (props), and `sketch`.
Sketched characters store their simplified strokes in the genome.

### Prompt language

This is a lexicon of about 120 nouns plus colours, colour modifiers, sizes, materials, moods, traits, features, hats,
ears, numbers and negation. It is **not** language understanding:

- The **last noun** sets the body plan. Earlier nouns lend their features: in `cat girl`, `girl` sets the biped plan
  and `cat` adds ears and a tail.
- Counts and negation work: `three eyes`, `no tail`.
- Names work: `named Merlin`, `Bob the robot dog`.
- Unknown words are listed as *ignored* in the trace rather than silently guessed. Reroll keeps the words and
  changes the seed.

### Story DSL

```
title "The Lost Star"
actor robo = small red rubber robot with antenna    # build from text
actor hero = @Doodle Dan                             # use a saved library character
actor Foxy                                           # direct a character already in the scene
place robo at 3m
say robo "Where is my star?" for 2
walk robo right 1.5 &        # '&' = run in parallel with the next line
jump slimy
wait until robo near slimy 1m
repeat 3
  jump robo
  wait 0.8
end
```

Commands: `actor place say shout think narrate wait`, `wait until A near B [d] | A lands | A past 9m`,
`walk run jump flap face push mood stun follow flee wander patrol stop camera remove gravity repeat … end`.
If a story `actor` has the same name as a scene character, the story's version replaces it for that run.
The scene character comes back on Stop, Reset or the next run, and is still saved with the scene.

## Physics model

- **Solver:** XPBD with explicit velocities, 60 Hz, 10 substeps × 2 iterations. Distance (bone) and
  area (pressure) constraints use compliance and λ accumulation. Shape matching (Müller 2005) keeps rigid
  materials rigid.
- **Contacts:** position projection inside the iterations, then a velocity pass ("Small Steps", Macklin 2019).
  Restitution uses the pre-solve approach speed. Coulomb friction is capped at μ·depth/h. Segment tests use the
  previous position, so fast bodies do not tunnel through thin platforms (this is tested).
- **Muscles:** a weighted *balance pose* pulls the body toward its rest shape around the current centre of mass.
  Corrections are mass-weighted, so muscles **conserve linear momentum** (tested). Characters cannot lift themselves
  by their own bootstraps; they move by pushing on the ground.
- **Locomotion:** walking speed is Froude-scaled, v = √(Fr·g·L) with Fr = 0.45 walking and 1.6 running, where L is the
  measured leg length. Foot traction is limited to μ·g, so characters skid on ice (tested). Jump take-off speed is
  √(2gh) for the character's jump height.
- **Materials:** density sets mass from area. Compliance sets squash. Internal damping relaxes toward rigid motion
  (Müller 2007) and conserves linear and angular momentum. Helium and ghosts get buoyancy.
- **Units:** 100 px = 1 m and g = 9.81 m/s². Gravity presets use real planetary values.

### Measured (from the tests and `node` sanity runs)

| Check | Result |
|---|---|
| Free fall, 1 s | 591.3 px vs ½gt² = 590.5 px |
| Single-particle bounce, rubber / stone | e = 0.779 / 0.047 (targets 0.78 / 0.05) |
| Whole-body bounce, rubber / wood / stone | e_eff ≈ 0.74 / 0.31 / 0.13 |
| Person walk / jump | 1.84 m/s vs 1.96 target · 0.76 m vs 0.78 m predicted |
| Robot walk / jump | 1.78 vs 1.90 · 0.43 vs 0.44 |
| Chick, slime, snake walk | 0.81/0.84 · 1.60/1.69 · 1.30/1.36 m/s |
| Fox (quadruped) walk | 1.17 vs 1.43 m/s (**−18%**) |
| Build time | ≈ 1 ms per prompt character |

### Limitations and deliberate cheats (read before you rely on it)

1. **Air control and in-air balance** are game-feel cheats. They are scaled to 35% and switched off by *strict physics*.
2. **Restitution is approximate for multi-particle bodies.** PBD on a constraint network can inject energy on impact,
   so each body is capped at e × impact speed for 150 ms after a hit, and its floor reaction is capped at (1+k)·m·g
   outside impacts. Props also get Newton restitution at body level. Single particles are exact; whole bodies
   are within the table above.
3. **Muscles are force-limited by fiat.** Pose corrections are capped at 2.5 m/s and the body's rotation at 5 rad/s
   while balancing. A real biomechanical model would derive these from muscle strength.
4. **Quadrupeds undershoot** their Froude walking target by about 20%, because diagonal gait coordination is simplistic.
   The Inspector shows the target, so you can see the gap.
5. **No self-collision inside a body.** A character's own limbs pass through each other. Bodies do collide with each
   other, with platforms and with the ground.
6. **The prompt parser is a dictionary, not AI.** `a knight riding a horse` gives one body (the last noun) with borrowed
   features, not two characters. Check the *ignored* list.
7. **Sketch → body is heuristic.** It welds stroke ends and crossings within a distance threshold, picks the lowest 10% of
   points as feet, and adds a face to the top loop. Strokes are resampled to uniform spacing before
   they become particles. More than about 200 particles in a scene slows low-end phones.
8. **Rendering is SVG DOM.** It handles a few hundred particles at 60 fps on a laptop; thousands would need Canvas/WebGL.
9. **No sound, no tilemaps, no networking/multiplayer.** Exported games are one level each.

## Tests

`node --test tests/engine.test.mjs` covers:

- free fall
- muscle momentum conservation
- material bounce ordering
- ice vs wood sliding
- helium buoyancy
- anti-tunnelling
- nine prompt characters that must stand, walk within 0.5–1.35× their Froude target and jump within 20% of v²/2g
- ice traction limit
- stun and recover
- deterministic build and simulation
- sketch welding
- the prompt parser and the story parser
- the export bundle parsing as valid JavaScript

(`node --test tests/` does not work on some Node versions; pass the file path.)
