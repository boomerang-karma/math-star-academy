// materials.js — physical material table.
//
// density   relative to water (1.0). Sets mass, so it decides who shoves whom.
// bounce    coefficient of restitution used at contacts (0 = dead, 1 = perfect).
// friction  Coulomb coefficient μ. Also caps traction: max walking accel = μ·g.
// compliance XPBD compliance of bones/edges (0 = rigid; larger = squishier).
// shape     per-frame shape-memory stiffness (0 = floppy, 1 = holds its shape).
// buoyancy  fraction of gravity cancelled by displaced air (>1 floats upward).
// jump      leg-spring factor: jump height = jump × leg length (metres).
// damping   internal (material) damping per frame: how fast deformation
//           energy dies. Stone ≈ dead, rubber ≈ springy. Momentum-conserving.

export const MATERIALS = {
  flesh:  { label: 'Flesh',  density: 1.0,  bounce: 0.15, friction: 0.8,  compliance: 1e-7, shape: 0.3,  buoyancy: 0,    jump: 1.0, damping: 0.5 },
  rubber: { label: 'Rubber', density: 1.1,  bounce: 0.78, friction: 0.9,  compliance: 1.5e-6, shape: 0.22, buoyancy: 0,  jump: 1.4, damping: 0.02 },
  jelly:  { label: 'Jelly',  density: 1.0,  bounce: 0.3,  friction: 0.7,  compliance: 1.2e-5, shape: 0.05, buoyancy: 0,  jump: 1.15, damping: 0.12, pressure: true },
  plush:  { label: 'Plush',  density: 0.35, bounce: 0.12, friction: 0.95, compliance: 4e-6, shape: 0.12, buoyancy: 0,    jump: 0.9, damping: 0.6 },
  wood:   { label: 'Wood',   density: 0.6,  bounce: 0.3,  friction: 0.6,  compliance: 0,    shape: 0.7,  buoyancy: 0,    jump: 0.8, damping: 0.75 },
  stone:  { label: 'Stone',  density: 2.6,  bounce: 0.05, friction: 0.85, compliance: 0,    shape: 0.85, buoyancy: 0,    jump: 0.45, damping: 0.95 },
  metal:  { label: 'Metal',  density: 7.8,  bounce: 0.2,  friction: 0.45, compliance: 0,    shape: 0.85, buoyancy: 0,    jump: 0.6, damping: 0.7 },
  ice:    { label: 'Ice',    density: 0.92, bounce: 0.1,  friction: 0.03, compliance: 0,    shape: 0.75, buoyancy: 0,    jump: 0.7, damping: 0.8 },
  helium: { label: 'Helium', density: 0.12, bounce: 0.6,  friction: 0.5,  compliance: 2e-6, shape: 0.3,  buoyancy: 1.25, jump: 1.0, damping: 0.1 },
  ghost:  { label: 'Ectoplasm', density: 0.2, bounce: 0.2, friction: 0.3, compliance: 3e-6, shape: 0.2, buoyancy: 0.985, jump: 1.2, damping: 0.3 },
};

export const SURFACES = {
  ground:  { label: 'Ground',     friction: 0.8,  bounce: 0,    color: '#8bb174' },
  ice:     { label: 'Ice',        friction: 0.03, bounce: 0,    color: '#9fd6ef' },
  bouncy:  { label: 'Trampoline', friction: 0.8,  bounce: 0.95, color: '#f29bc4' },
  wood:    { label: 'Wood plank', friction: 0.6,  bounce: 0.15, color: '#c49a6c' },
};

export function resolveMaterial(genome) {
  const base = MATERIALS[genome.material] || MATERIALS.flesh;
  const o = genome.physics || {};
  const m = { ...base };
  for (const k of ['density', 'bounce', 'friction', 'compliance', 'shape', 'buoyancy', 'jump', 'damping']) {
    if (typeof o[k] === 'number' && Number.isFinite(o[k])) m[k] = o[k];
  }
  if (typeof o.densityScale === 'number') m.density *= o.densityScale;
  return m;
}
