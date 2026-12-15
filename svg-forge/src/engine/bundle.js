// bundle.js — a 30-line "bundler" for exported games.
//
// Engine modules follow two rules so they can be concatenated safely:
//   1. imports are single-line named imports from sibling engine files;
//   2. top-level names are unique across files.
// Stripping `import …;` lines and the `export ` keyword then yields one
// valid script. tests/engine.test.mjs verifies that this stays true.

export const ENGINE_FILES = ['math', 'materials', 'physics', 'builders', 'prompt', 'controller', 'render', 'story', 'stage'];

export function stripModule(src) {
  return src
    .split('\n')
    .filter((l) => !/^\s*import\s.+from\s+['"].+['"];?\s*$/.test(l))
    .map((l) => l.replace(/^export\s+(default\s+)?/, ''))
    .join('\n');
}

export function concatEngine(sources) {
  return ENGINE_FILES.map((f) => `// ---- ${f}.js\n${stripModule(sources[f])}`).join('\n');
}

export function gameHtml(engineJs, scene, title) {
  const safeTitle = String(title || 'SVG Forge game').replace(/[<>&"]/g, '');
  // </script> inside JSON would end the script tag early → escape '<'.
  const sceneJson = JSON.stringify(scene).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
html,body{margin:0;height:100%;background:#f6f7fb;font-family:ui-rounded,system-ui,sans-serif;color:#23273a;overflow:hidden}
svg{width:100vw;height:100vh;display:block;touch-action:none}
#bar{position:fixed;top:10px;right:12px;display:flex;gap:6px}
#bar button{border:1px solid #d6dbe6;background:#fff;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer}
#help{position:fixed;bottom:10px;left:50%;transform:translateX(-50%);font-size:13px;color:#6b7280;background:#ffffffcc;padding:4px 10px;border-radius:8px}
</style></head><body>
<svg id="game" xmlns="http://www.w3.org/2000/svg"></svg>
<div id="bar"><button id="story">▶ Story</button><button id="reset">↺ Restart</button></div>
<div id="help">← → move · ↑ / space jump · shift run · drag to throw · made with SVG Forge (no AI at runtime)</div>
<script>
"use strict";
${engineJs}
// ---- boot
const SCENE = ${sceneJson};
const stage = new Stage(document.getElementById('game'), { mode: 'play', scene: SCENE, touchControls: 'ontouchstart' in window });
stage.inputEnabled = true;
stage.start();
const svg = document.getElementById('game');
svg.addEventListener('pointerdown', (e) => { const p = stage.toWorld(e); if (stage.beginDrag(p.x, p.y)) svg.setPointerCapture(e.pointerId); });
svg.addEventListener('pointermove', (e) => { const p = stage.toWorld(e); stage.moveDrag(p.x, p.y); });
svg.addEventListener('pointerup', () => stage.endDrag());
document.getElementById('reset').onclick = () => stage.reset();
const storyBtn = document.getElementById('story');
if (!SCENE.story || !SCENE.story.trim()) storyBtn.style.display = 'none';
storyBtn.onclick = () => { stage.reset(); stage.runStory(SCENE.story); };
if (SCENE.story && SCENE.story.trim() && !stage.player()) stage.runStory(SCENE.story);
window.addEventListener('keydown', (e) => { if (e.key === 'r' || e.key === 'R') stage.reset(); });
</script></body></html>`;
}
