// prompt.js — text → genome, with zero tokens.
//
// This is NOT a language model. It is a lexicon + a tiny left-to-right grammar:
//   [size] [mood] [color] [material] NOUN [with FEATURE, FEATURE and no FEATURE] [named X]
// Every word is either understood (and shows up in the trace with what it did)
// or reported as ignored. Same prompt + same seed → same character, always.

import { hashString, makeRng } from './math.js';
import { normalizeGenome } from './builders.js';

const COLORS = {
  red: '#e63946', crimson: '#c1121f', scarlet: '#e5383b', maroon: '#800f2f', pink: '#ff8fab', rose: '#f28482', magenta: '#d81b60',
  orange: '#f4a261', tangerine: '#f77f00', peach: '#ffb4a2', coral: '#ff7f51', yellow: '#ffd166', gold: '#e9c46a', golden: '#e9c46a',
  lemon: '#fff275', green: '#57cc99', lime: '#a7c957', olive: '#6a994e', emerald: '#2a9d8f', mint: '#95d5b2', teal: '#2a9d8f',
  cyan: '#4cc9f0', turquoise: '#48cae4', blue: '#4895ef', navy: '#1d3557', sky: '#8ecae6', azure: '#56cfe1', indigo: '#4361ee',
  purple: '#9d4edd', violet: '#b388eb', lavender: '#cdb4db', lilac: '#c8b6ff', brown: '#9c6644', chocolate: '#7f5539', tan: '#d4a373',
  beige: '#e9d8a6', cream: '#fefae0', white: '#f8f9fa', snow: '#ffffff', grey: '#adb5bd', gray: '#adb5bd', silver: '#ced4da',
  black: '#2b2d42', charcoal: '#343a40', bronze: '#cd7f32', copper: '#b87333', rainbow: '#ff70a6',
};
const COLOR_MODS = { light: 0.35, pale: 0.5, pastel: 0.45, bright: 0.1, dark: -0.35, deep: -0.25, neon: 0.0 };

const SIZES = { tiny: 0.5, mini: 0.65, little: 0.7, small: 0.75, medium: 1, normal: 1, big: 1.35, large: 1.4, huge: 1.75, giant: 2.1, enormous: 2.3, massive: 2.2, colossal: 2.6 };

const MATERIAL_WORDS = {
  rubber: 'rubber', rubbery: 'rubber', bouncy: 'rubber', springy: 'rubber', elastic: 'rubber',
  jelly: 'jelly', jello: 'jelly', wobbly: 'jelly', squishy: 'jelly', gooey: 'jelly', gummy: 'jelly', slimy: 'jelly', gelatinous: 'jelly',
  plush: 'plush', fluffy: 'plush', fuzzy: 'plush', furry: 'plush', woolly: 'plush', wooly: 'plush', cotton: 'plush', cloth: 'plush', stuffed: 'plush', soft: 'plush',
  wood: 'wood', wooden: 'wood', timber: 'wood',
  stone: 'stone', rocky: 'stone', granite: 'stone', marble: 'stone', concrete: 'stone', clay: 'stone',
  metal: 'metal', metallic: 'metal', iron: 'metal', steel: 'metal', tin: 'metal', chrome: 'metal', robotic: 'metal', mechanical: 'metal',
  ice: 'ice', icy: 'ice', frozen: 'ice', glass: 'ice', crystal: 'ice', slippery: 'ice',
  helium: 'helium', floating: 'helium', floaty: 'helium', airy: 'helium', inflatable: 'helium',
  ghostly: 'ghost', spectral: 'ghost', ectoplasm: 'ghost',
  flesh: 'flesh',
};

const MOODS = {
  happy: 'happy', cheerful: 'happy', smiling: 'happy', jolly: 'happy', friendly: 'happy', cute: 'happy', joyful: 'happy', kind: 'happy',
  sad: 'sad', gloomy: 'sad', crying: 'sad', lonely: 'sad', unhappy: 'sad', melancholy: 'sad',
  angry: 'angry', grumpy: 'angry', mad: 'angry', fierce: 'angry', evil: 'angry', mean: 'angry', furious: 'angry', wicked: 'angry',
  sleepy: 'sleepy', tired: 'sleepy', lazy: 'sleepy', bored: 'sleepy', drowsy: 'sleepy',
  surprised: 'surprised', shocked: 'surprised', scared: 'surprised', afraid: 'surprised', nervous: 'surprised', curious: 'surprised',
  cool: 'cool', chill: 'cool', confident: 'cool', shy: 'shy', blushing: 'shy', timid: 'shy',
};

const TRAITS = {
  fast: { speed: 1.5 }, quick: { speed: 1.4 }, speedy: { speed: 1.6 }, swift: { speed: 1.5 },
  slow: { speed: 0.55 }, sluggish: { speed: 0.5 },
  jumpy: { jump: 1.5 }, athletic: { jump: 1.3, speed: 1.2 },
  clumsy: { balance: 0.45 }, wobbly: { balance: 0.6 }, agile: { balance: 1.4, speed: 1.2 }, nimble: { balance: 1.4 },
  strong: { densityScale: 1.4 }, mighty: { densityScale: 1.5 }, heavy: { densityScale: 2 }, light: null, lightweight: { densityScale: 0.5 },
  tall: { legLength: 1.3 }, short: { legLength: 0.7 }, stubby: { legLength: 0.6 }, lanky: { legLength: 1.45, bodyWidth: 0.8 },
  chubby: { bodyWidth: 1.3 }, fat: { bodyWidth: 1.35 }, round: { bodyWidth: 1.25 }, plump: { bodyWidth: 1.3 },
  thin: { bodyWidth: 0.75 }, skinny: { bodyWidth: 0.7 }, slim: { bodyWidth: 0.8 },
};

// Nouns: plan + implied features. The LAST noun decides the body plan;
// earlier nouns lend their features ("cat girl" = girl with cat ears & tail).
const NOUNS = {
  // bipeds
  person: { plan: 'biped' }, human: { plan: 'biped' }, man: { plan: 'biped' }, woman: { plan: 'biped' }, boy: { plan: 'biped', scale: 0.85 },
  girl: { plan: 'biped', scale: 0.85 }, kid: { plan: 'biped', scale: 0.75, f: { headSize: 1.2 } }, child: { plan: 'biped', scale: 0.75, f: { headSize: 1.2 } },
  baby: { plan: 'biped', scale: 0.55, f: { headSize: 1.4, legLength: 0.7 } }, hero: { plan: 'biped', f: { cape: true } }, heroine: { plan: 'biped', f: { cape: true } },
  superhero: { plan: 'biped', f: { cape: true } }, knight: { plan: 'biped', f: { hat: 'helmet' }, accent: 'silver' }, ninja: { plan: 'biped', color: 'black', f: { hat: 'headband' }, accent: 'red' },
  wizard: { plan: 'biped', f: { hat: 'wizard', cape: true }, color: 'purple', accent: 'indigo' }, witch: { plan: 'biped', f: { hat: 'witch' }, color: 'black', accent: 'purple' },
  pirate: { plan: 'biped', f: { hat: 'pirate' }, accent: 'black' }, king: { plan: 'biped', f: { hat: 'crown', cape: true }, accent: 'red' }, queen: { plan: 'biped', f: { hat: 'crown', cape: true }, accent: 'purple' },
  prince: { plan: 'biped', f: { hat: 'crown' } }, princess: { plan: 'biped', f: { hat: 'crown' }, color: 'pink' }, chef: { plan: 'biped', f: { hat: 'chef' }, color: 'white' },
  astronaut: { plan: 'biped', f: { bubble: true }, color: 'white', accent: 'orange' }, clown: { plan: 'biped', f: { hat: 'party' }, color: 'yellow', accent: 'red' },
  zombie: { plan: 'biped', color: 'olive', mood: 'sleepy', t: { speed: 0.6, balance: 0.6 } }, skeleton: { plan: 'biped', color: 'white', f: { bodyWidth: 0.6 } },
  vampire: { plan: 'biped', f: { cape: true }, color: 'charcoal', accent: 'crimson' }, mummy: { plan: 'biped', color: 'beige', f: { stripes: true } },
  goblin: { plan: 'biped', scale: 0.7, color: 'lime', f: { ears: 'pointy' } }, elf: { plan: 'biped', f: { ears: 'pointy' }, color: 'green' }, troll: { plan: 'biped', scale: 1.6, color: 'olive', f: { bodyWidth: 1.3 } },
  dwarf: { plan: 'biped', scale: 0.7, f: { bodyWidth: 1.25, legLength: 0.7 } }, giant: null, golem: { plan: 'biped', scale: 1.5, material: 'stone', f: { bodyWidth: 1.3 } },
  yeti: { plan: 'biped', scale: 1.6, color: 'white', material: 'plush', f: { bodyWidth: 1.3 } }, bear: { plan: 'biped', color: 'brown', material: 'plush', f: { ears: 'round', bodyWidth: 1.3 } },
  teddy: { plan: 'biped', color: 'tan', material: 'plush', f: { ears: 'round', bodyWidth: 1.2 } }, monkey: { plan: 'biped', color: 'brown', f: { ears: 'round', tail: true } },
  gorilla: { plan: 'biped', scale: 1.4, color: 'charcoal', f: { bodyWidth: 1.4, legLength: 0.8 } }, frog: { plan: 'biped', color: 'green', f: { legLength: 0.8, eyes: 2 }, t: { jump: 1.6 } },
  rabbit: { plan: 'biped', scale: 0.7, color: 'white', f: { ears: 'long' }, t: { jump: 1.5 } }, bunny: { plan: 'biped', scale: 0.7, color: 'white', f: { ears: 'long' }, t: { jump: 1.5 } },
  alien: { plan: 'biped', color: 'lime', f: { antenna: true, headSize: 1.3 }, randomEyes: true }, monster: { plan: 'biped', randomFeatures: true },
  creature: { plan: 'biped', randomFeatures: true }, character: { plan: 'biped' }, guy: { plan: 'biped' }, lady: { plan: 'biped' }, farmer: { plan: 'biped', f: { hat: 'cap' } },
  soldier: { plan: 'biped', f: { hat: 'helmet' }, color: 'olive' }, warrior: { plan: 'biped', f: { hat: 'helmet' } }, villain: { plan: 'biped', f: { cape: true }, mood: 'angry', color: 'black' },
  devil: { plan: 'biped', color: 'red', f: { horns: 2, tail: true }, mood: 'angry' }, angel: { plan: 'biped', color: 'white', f: { wings: true } }, fairy: { plan: 'biped', scale: 0.5, f: { wings: true }, color: 'pink' },
  // robots
  robot: { plan: 'robot', material: 'metal', color: 'silver', accent: 'cyan' }, bot: { plan: 'robot', material: 'metal', color: 'silver', accent: 'cyan' },
  android: { plan: 'robot', material: 'metal', color: 'white', accent: 'blue' }, droid: { plan: 'robot', material: 'metal', color: 'silver', accent: 'orange' },
  cyborg: { plan: 'robot', material: 'metal', color: 'grey', accent: 'red' }, mech: { plan: 'robot', scale: 1.6, material: 'metal', color: 'grey', accent: 'yellow' },
  machine: { plan: 'robot', material: 'metal' },
  // quadrupeds
  cat: { plan: 'quadruped', scale: 0.6, f: { ears: 'pointy', tail: true }, color: 'orange' }, kitten: { plan: 'quadruped', scale: 0.45, f: { ears: 'pointy', tail: true, headSize: 1.2 } },
  dog: { plan: 'quadruped', scale: 0.75, f: { ears: 'floppy', tail: true }, color: 'tan' }, puppy: { plan: 'quadruped', scale: 0.55, f: { ears: 'floppy', tail: true, headSize: 1.2 }, color: 'tan' },
  fox: { plan: 'quadruped', scale: 0.65, f: { ears: 'pointy', tail: true }, color: 'tangerine', accent: 'white' }, wolf: { plan: 'quadruped', scale: 0.9, f: { ears: 'pointy', tail: true }, color: 'grey' },
  horse: { plan: 'quadruped', scale: 1.2, f: { legLength: 1.45, neck: 1.5, tail: true, ears: 'pointy' }, color: 'brown', t: { speed: 1.4 } }, pony: { plan: 'quadruped', scale: 0.9, f: { legLength: 1.2, neck: 1.3, tail: true, ears: 'pointy' }, color: 'tan' },
  unicorn: { plan: 'quadruped', scale: 1.1, f: { legLength: 1.4, neck: 1.4, tail: true, horns: 1, ears: 'pointy' }, color: 'white', accent: 'pink' },
  cow: { plan: 'quadruped', scale: 1.2, f: { spots: true, horns: 2, ears: 'round', bodyWidth: 1.2 }, color: 'white', accent: 'black' }, pig: { plan: 'quadruped', scale: 0.8, f: { ears: 'round', tail: true, legLength: 0.7, bodyWidth: 1.2 }, color: 'pink' },
  sheep: { plan: 'quadruped', scale: 0.85, material: 'plush', f: { ears: 'floppy', bodyWidth: 1.35, legLength: 0.75 }, color: 'cream' }, goat: { plan: 'quadruped', scale: 0.8, f: { horns: 2, tail: true }, color: 'beige' },
  lion: { plan: 'quadruped', scale: 1.1, f: { mane: true, tail: true, ears: 'round' }, color: 'gold', accent: 'brown' }, tiger: { plan: 'quadruped', scale: 1.1, f: { stripes: true, tail: true, ears: 'round' }, color: 'tangerine' },
  leopard: { plan: 'quadruped', f: { spots: true, tail: true, ears: 'round' }, color: 'gold' }, cheetah: { plan: 'quadruped', f: { spots: true, tail: true, ears: 'round', legLength: 1.2 }, color: 'gold', t: { speed: 2 } },
  deer: { plan: 'quadruped', f: { legLength: 1.4, neck: 1.3, horns: 2, ears: 'pointy' }, color: 'tan' }, elephant: { plan: 'quadruped', scale: 1.8, f: { ears: 'floppy', bodyWidth: 1.4, legLength: 1.1 }, color: 'grey', t: { speed: 0.7 } },
  dinosaur: { plan: 'quadruped', scale: 1.5, f: { tail: true, neck: 1.4 }, color: 'green' }, dino: { plan: 'quadruped', scale: 1.3, f: { tail: true, neck: 1.3 }, color: 'green' },
  dragon: { plan: 'quadruped', scale: 1.5, f: { wings: true, horns: 2, tail: true, spots: false }, color: 'emerald', accent: 'gold' }, lizard: { plan: 'quadruped', scale: 0.5, f: { tail: true, legLength: 0.6 }, color: 'lime' },
  mouse: { plan: 'quadruped', scale: 0.35, f: { ears: 'round', tail: true }, color: 'grey' }, rat: { plan: 'quadruped', scale: 0.4, f: { ears: 'round', tail: true }, color: 'grey' },
  hamster: { plan: 'quadruped', scale: 0.35, f: { ears: 'round', bodyWidth: 1.3, legLength: 0.5 }, color: 'peach' }, turtle: { plan: 'quadruped', scale: 0.6, f: { legLength: 0.5, spots: true, bodyWidth: 1.3 }, color: 'olive', t: { speed: 0.35 } },
  rhino: { plan: 'quadruped', scale: 1.5, f: { horns: 1, bodyWidth: 1.3 }, color: 'grey' }, hippo: { plan: 'quadruped', scale: 1.5, f: { ears: 'round', bodyWidth: 1.5, legLength: 0.7 }, color: 'lavender' },
  beast: { plan: 'quadruped', randomFeatures: true }, animal: { plan: 'quadruped' }, pet: { plan: 'quadruped', scale: 0.6, f: { tail: true } },
  // birds
  bird: { plan: 'bird', scale: 0.6, color: 'sky' }, chicken: { plan: 'bird', scale: 0.7, color: 'white', accent: 'orange', f: { canFly: false } }, chick: { plan: 'bird', scale: 0.4, color: 'yellow', accent: 'orange' },
  duck: { plan: 'bird', scale: 0.65, color: 'yellow', accent: 'orange' }, owl: { plan: 'bird', scale: 0.7, color: 'brown', accent: 'gold', f: { ears: 'pointy' } }, parrot: { plan: 'bird', scale: 0.6, color: 'green', accent: 'red', f: { tail: true } },
  penguin: { plan: 'bird', scale: 0.75, color: 'black', accent: 'orange', f: { canFly: false, legLength: 0.6 } }, eagle: { plan: 'bird', scale: 0.9, color: 'brown', accent: 'gold' }, crow: { plan: 'bird', scale: 0.6, color: 'black', accent: 'charcoal' },
  flamingo: { plan: 'bird', scale: 0.9, color: 'pink', accent: 'black', f: { legLength: 1.8 } }, pigeon: { plan: 'bird', scale: 0.55, color: 'grey' }, robin: { plan: 'bird', scale: 0.5, color: 'brown', accent: 'orange' },
  // blobs
  slime: { plan: 'blob', material: 'jelly', color: 'green' }, blob: { plan: 'blob', material: 'jelly' }, goo: { plan: 'blob', material: 'jelly' }, ooze: { plan: 'blob', material: 'jelly', color: 'lime' },
  ghost: { plan: 'blob', material: 'ghost', color: 'white', mood: 'surprised' }, pudding: { plan: 'blob', material: 'jelly', color: 'tan' }, marshmallow: { plan: 'blob', material: 'plush', color: 'cream' },
  bubble: { plan: 'blob', material: 'rubber', color: 'sky' }, puffball: { plan: 'blob', material: 'plush' },
  // worms
  worm: { plan: 'worm', color: 'pink' }, snake: { plan: 'worm', color: 'green', f: { legLength: 1.4 } }, serpent: { plan: 'worm', color: 'emerald', f: { legLength: 1.6 } },
  caterpillar: { plan: 'worm', color: 'lime', f: { stripes: true, antenna: true } }, eel: { plan: 'worm', color: 'navy', f: { legLength: 1.3 } }, noodle: { plan: 'worm', color: 'yellow' },
  // props
  ball: { plan: 'ball', material: 'rubber' }, orb: { plan: 'ball' }, sphere: { plan: 'ball' }, marble: null, planet: { plan: 'ball', scale: 1.5 },
  box: { plan: 'box', material: 'wood', color: 'tan' }, crate: { plan: 'box', material: 'wood', color: 'tan' }, cube: { plan: 'box' }, block: { plan: 'box' },
  balloon: { plan: 'balloon', material: 'helium', color: 'red' }, rock: { plan: 'rock', material: 'stone', color: 'grey' }, boulder: { plan: 'rock', material: 'stone', color: 'grey', scale: 1.6 },
  pebble: { plan: 'rock', material: 'stone', color: 'grey', scale: 0.4 }, plank: { plan: 'plank', material: 'wood', color: 'tan' }, board: { plan: 'plank', material: 'wood', color: 'tan' },
  beam: { plan: 'plank', material: 'metal', color: 'grey' }, log: { plan: 'plank', material: 'wood', color: 'brown' },
};
NOUNS.giant = { plan: 'biped', scale: 2.2 };

const PLURAL = { horns: 'horn', ears: 'ear', eyes: 'eye', wings: 'wing', spots: 'spots', stripes: 'stripes', antennae: 'antenna', antennas: 'antenna', tails: 'tail', legs: 'leg' };

// Feature nouns (things after "with").
const FEATURES = {
  eye: 'eyes', eyed: 'eyes', horn: 'horns', horned: 'horns', wing: 'wings', winged: 'wings', tail: 'tail', tailed: 'tail',
  antenna: 'antenna', cape: 'cape', cloak: 'cape', spots: 'spots', spotted: 'spots', dots: 'spots', dotted: 'spots',
  stripes: 'stripes', striped: 'stripes', mane: 'mane', beak: 'beak', ear: 'ears', eared: 'ears', hat: 'hat', crown: 'hat:crown',
  helmet: 'hat:helmet', headband: 'hat:headband', tophat: 'hat:top', cap: 'hat:cap', leg: 'legs', legged: 'legs', neck: 'neck', necked: 'neck',
  head: 'head', headed: 'head', snout: 'snout', cyclops: 'eyes1', sunglasses: 'mood:cool', shades: 'mood:cool',
};
const HAT_ADJ = { wizard: 'wizard', witch: 'witch', top: 'top', chef: 'chef', pirate: 'pirate', party: 'party', baseball: 'cap', cowboy: 'cowboy' };
const EAR_ADJ = { pointy: 'pointy', pointed: 'pointy', floppy: 'floppy', droopy: 'floppy', round: 'round', long: 'long', bunny: 'long', big: 'big' };
const NUMBERS = { no: 0, zero: 0, one: 1, single: 1, a: 1, an: 1, two: 2, pair: 2, double: 2, three: 3, triple: 3, four: 4, five: 5, six: 6, many: 4, lots: 4, several: 3 };
const STOP = new Set(['the', 'with', 'and', 'of', 'that', 'is', 'has', 'have', 'who', 'very', 'really', 'super', 'quite', 'extra', 'kind', 'sort', 'looking', 'like', 'in', 'on', 'it', 'its', 'his', 'her', 'their', 'wearing', 'carrying', 'some', 'plus', 'also', 'make', 'me', 'create', 'draw', 'build', 'please', 'little-ish', 'made', 'from', 'out', 'tone', 'colored', 'coloured', 'skin', 'skinned', 'body', 'bodied']);

const PALETTE = ['#f4a261', '#e76f51', '#2a9d8f', '#e9c46a', '#8ecae6', '#ff8fab', '#9d4edd', '#57cc99', '#4895ef', '#f28482', '#a7c957', '#cdb4db'];

function colorWithMod(name, mod) {
  let hex = COLORS[name];
  if (mod !== undefined && COLOR_MODS[mod] !== undefined) {
    const amt = COLOR_MODS[mod];
    hex = amt < 0 ? mix(hex, '#000000', -amt) : mix(hex, '#ffffff', amt);
  }
  return hex;
}
function mix(a, b, t) {
  const h = (s) => parseInt(s.slice(1), 16);
  const A = h(a), B = h(b);
  const ch = (n, s) => (n >> s) & 255;
  const c = (s) => Math.round(ch(A, s) + (ch(B, s) - ch(A, s)) * t).toString(16).padStart(2, '0');
  return '#' + c(16) + c(8) + c(0);
}

export function parsePrompt(text, seedOverride) {
  const original = String(text || '').trim();
  const trace = [];
  const ignored = [];
  const seed = seedOverride ?? hashString(original.toLowerCase());
  const rng = makeRng(seed);
  const g = { prompt: original, seed, features: {}, colors: {}, traits: {}, physics: {} };
  const note = (word, meaning) => trace.push({ word, meaning });

  // name: "named Bob" / "called Bob" / "Bob the robot"
  let name = null;
  const nm = original.match(/\b(?:named|called)\s+([A-Za-z][\w'-]*)/i);
  if (nm) name = nm[1];
  const lead = original.match(/^([A-Z][a-zA-Z'-]+)\s+the\s+/);
  if (!name && lead) name = lead[1];

  const tokens = original.toLowerCase().replace(/[-_/]+/g, ' ').match(/[a-z]+|\d+(?:\.\d+)?/g) || [];
  let plan = null, planWord = null;
  const nounsSeen = [];
  let colorQueue = [];       // explicit colours not yet bound to a feature
  let pending = { color: null, colorWord: null, mod: null, num: null, neg: false, adj: null, size: null };
  let explicitScale = null;
  let explicitMaterial = null;
  const clearPending = () => { pending = { color: null, colorWord: null, mod: null, num: null, neg: false, adj: null, size: null }; };

  const applyFeature = (kind, word) => {
    const F = g.features;
    const neg = pending.neg || pending.num === 0;
    const n = pending.num;
    const col = pending.color;
    switch (kind) {
      case 'eyes': F.eyes = neg ? 1 : n ?? 2; if (pending.size) F.bigEyes = pending.size > 1; note(word, `eyes = ${F.eyes}`); break;
      case 'eyes1': F.eyes = 1; note(word, 'eyes = 1'); break;
      case 'horns': F.horns = neg ? 0 : n ?? (word === 'horn' ? 1 : 2); if (col) g.colors.accent = col; note(word, `horns = ${F.horns}`); break;
      case 'wings': F.wings = !neg; if (col) g.colors.accent = col; note(word, neg ? 'no wings' : 'wings (can fly)'); break;
      case 'tail': F.tail = !neg; note(word, neg ? 'no tail' : 'tail (physical chain)'); break;
      case 'antenna': F.antenna = !neg; note(word, neg ? 'no antenna' : 'antenna (springy)'); break;
      case 'cape': F.cape = !neg; if (col) g.colors.accent = col; note(word, neg ? 'no cape' : 'cape (cloth chain)'); break;
      case 'spots': F.spots = !neg; note(word, neg ? 'no spots' : 'spots'); break;
      case 'stripes': F.stripes = !neg; note(word, neg ? 'no stripes' : 'stripes'); break;
      case 'mane': F.mane = !neg; note(word, 'mane'); break;
      case 'beak': F.beak = !neg; note(word, 'beak'); break;
      case 'snout': F.snout = !neg; note(word, 'snout'); break;
      case 'ears': F.ears = neg ? 'none' : EAR_ADJ[pending.adj] || (pending.size > 1 ? 'big' : 'round'); note(word, `ears = ${F.ears}`); break;
      case 'hat': F.hat = neg ? 'none' : HAT_ADJ[pending.adj] || 'top'; if (col) g.colors.accent = col; note(word, `hat = ${F.hat}`); break;
      case 'legs': {
        const s = pending.adj === 'long' ? 1.45 : pending.adj === 'short' ? 0.65 : pending.size ? Math.sqrt(pending.size) : 1;
        F.legLength = s; note(word, `leg length × ${s.toFixed(2)}`); break;
      }
      case 'neck': { const s = pending.adj === 'long' ? 1.6 : pending.adj === 'short' ? 0.7 : 1; F.neck = s; note(word, `neck × ${s}`); break; }
      case 'head': { const s = pending.size ? Math.min(1.6, Math.max(0.6, pending.size)) : pending.adj === 'big' ? 1.4 : 1; F.headSize = s; note(word, `head size × ${s.toFixed(2)}`); break; }
      default:
        if (kind.startsWith('hat:')) { F.hat = neg ? 'none' : kind.slice(4); if (col) g.colors.accent = col; note(word, `hat = ${F.hat}`); }
        else if (kind.startsWith('mood:')) { g.mood = kind.slice(5); note(word, `mood = ${g.mood}`); }
    }
    if (col && !['horns', 'wings', 'cape', 'hat'].includes(kind) && !kind.startsWith('hat:')) colorQueue.push(col);
    clearPending();
  };

  for (let i = 0; i < tokens.length; i++) {
    let w = tokens[i];
    const next = tokens[i + 1];
    if (name && w === name.toLowerCase()) { note(w, 'name'); continue; }
    if (w === 'named' || w === 'called') continue;

    // numbers
    if (/^\d+$/.test(w)) { pending.num = Math.min(8, parseInt(w, 10)); note(w, `count ${pending.num}`); continue; }
    if (w === 'no' || w === 'without' || w === 'not' || w === 'zero') { pending.neg = true; note(w, 'negation'); continue; }
    if (NUMBERS[w] !== undefined && next && (FEATURES[next] || FEATURES[PLURAL[next]] || EAR_ADJ[next] || COLORS[next] || HAT_ADJ[next] || SIZES[next])) {
      if (w !== 'a' && w !== 'an') { pending.num = NUMBERS[w]; note(w, `count ${pending.num}`); }
      continue;
    }
    if (w === 'a' || w === 'an') continue;

    // "big head", "long legs", "pointy ears", "wizard hat"
    const nextFeat = next && (FEATURES[next] || FEATURES[PLURAL[next] || ''] || (next === 'hat' ? 'hat' : null));
    if (nextFeat && (EAR_ADJ[w] || HAT_ADJ[w] || w === 'short' || w === 'long')) {
      pending.adj = w; if (SIZES[w]) pending.size = SIZES[w];
      note(w, `modifies "${next}"`); continue;
    }
    if (SIZES[w] !== undefined) {
      if (nextFeat || (next && SIZES[next] === undefined && (FEATURES[tokens[i + 2]] || FEATURES[PLURAL[tokens[i + 2]] || '']) && COLORS[next])) {
        pending.size = SIZES[w]; pending.adj = w; note(w, `size of "${next}"`); continue;
      }
      explicitScale = (explicitScale ?? 1) * SIZES[w];
      note(w, `scale × ${SIZES[w]}`); continue;
    }
    if (COLOR_MODS[w] !== undefined && next && COLORS[next]) { pending.mod = w; note(w, 'colour modifier'); continue; }
    if (COLORS[w]) {
      const hex = colorWithMod(w, pending.mod);
      if (nextFeat || (next && FEATURES[next])) { pending.color = hex; note(w, `colour for "${next}"`); }
      else { colorQueue.push(hex); note(w, colorQueue.length === 1 ? 'body colour' : 'accent colour'); }
      pending.mod = null;
      continue;
    }
    if (MOODS[w]) { g.mood = MOODS[w]; note(w, `mood = ${g.mood}`); continue; }
    if (w === 'light' && next && (NOUNS[next] || MATERIAL_WORDS[next])) { g.physics.densityScale = (g.physics.densityScale || 1) * 0.5; note(w, 'density × 0.5'); continue; }
    if (TRAITS[w]) {
      const t = TRAITS[w];
      for (const [k, v] of Object.entries(t)) {
        if (k === 'densityScale') g.physics.densityScale = (g.physics.densityScale || 1) * v;
        else if (['legLength', 'bodyWidth'].includes(k)) g.features[k] = v;
        else g.traits[k] = v;
      }
      note(w, Object.entries(t).map(([k, v]) => `${k} × ${v}`).join(', '));
      if (MATERIAL_WORDS[w] && w !== 'wobbly') { /* traits win */ }
      continue;
    }
    if (MATERIAL_WORDS[w] && !(NOUNS[w] && !next)) {
      // "stone" alone → a rock; "stone golem" → stone material
      if (NOUNS[w] && (!next || STOP.has(next))) { /* fall through to noun */ }
      else { explicitMaterial = MATERIAL_WORDS[w]; note(w, `material = ${explicitMaterial}`); continue; }
    }
    const singular = PLURAL[w] || w;
    if (FEATURES[w] || FEATURES[singular]) {
      // "eyed" / "horned" after a number: "three eyed", "one horned"
      applyFeature(FEATURES[w] || FEATURES[singular], w);
      continue;
    }
    if (NOUNS[w] || NOUNS[singular]) {
      const nn = NOUNS[w] || NOUNS[singular];
      nounsSeen.push({ word: w, def: nn });
      plan = nn.plan; planWord = w;
      note(w, `noun → ${nn.plan}`);
      continue;
    }
    if (MATERIAL_WORDS[w]) { explicitMaterial = MATERIAL_WORDS[w]; note(w, `material = ${explicitMaterial}`); continue; }
    if (STOP.has(w)) continue;
    ignored.push(w);
  }

  // ---- resolve
  if (!plan) {
    if (explicitMaterial === 'stone') plan = 'rock';
    else plan = 'biped';
    note('(default)', `plan = ${plan}`);
  }
  g.plan = plan;
  let scale = 1;
  let material = null;
  let presetColor = null, presetAccent = null;
  for (const { def } of nounsSeen) {
    // earlier nouns lend features; the last noun also lends size/material
    const isLast = def === nounsSeen[nounsSeen.length - 1].def;
    if (def.f) for (const [k, v] of Object.entries(def.f)) if (g.features[k] === undefined) g.features[k] = v;
    if (def.t) for (const [k, v] of Object.entries(def.t)) if (g.traits[k] === undefined) g.traits[k] = v;
    if (def.mood && !g.mood) g.mood = def.mood;
    if (def.material && (isLast || !material)) material = def.material;
    if (def.color) presetColor = presetColor && !isLast ? presetColor : def.color;
    if (def.accent) presetAccent = def.accent;
    if (isLast && def.scale) scale = def.scale;
    if (def.randomFeatures) {
      if (g.features.horns === undefined && rng.chance(0.6)) g.features.horns = rng.int(1, 3);
      if (g.features.eyes === undefined) g.features.eyes = rng.pick([1, 2, 2, 3]);
      if (g.features.tail === undefined && rng.chance(0.5)) g.features.tail = true;
      if (g.features.spots === undefined && rng.chance(0.4)) g.features.spots = true;
      if (g.features.ears === undefined && rng.chance(0.5)) g.features.ears = rng.pick(['pointy', 'round']);
      if (!g.mood) g.mood = rng.pick(['angry', 'happy', 'surprised']);
    }
    if (def.randomEyes && g.features.eyes === undefined) g.features.eyes = rng.pick([1, 2, 3]);
  }
  // A robot word used before an animal noun ("robot dog") makes it metal.
  if (nounsSeen.length > 1 && nounsSeen.slice(0, -1).some((n) => n.def.plan === 'robot') && !explicitMaterial) material = 'metal';
  g.material = explicitMaterial || material || 'flesh';
  if (g.plan === 'balloon' && !explicitMaterial) g.material = 'helium';
  g.scale = Math.max(0.3, Math.min(3, (explicitScale ?? 1) * scale * rng.range(0.96, 1.04)));

  const body = colorQueue[0] || (presetColor && COLORS[presetColor]) || PALETTE[Math.floor(rng.next() * PALETTE.length)];
  const accent = colorQueue[1] || (presetAccent && COLORS[presetAccent]) || mix(body, rng.chance(0.5) ? '#000000' : '#ffffff', 0.45);
  g.colors.body = body;
  g.colors.accent = g.colors.accent || accent;
  g.colors.eye = '#1d1d1f';
  if (!g.mood) g.mood = 'happy';
  g.name = name || titleCase(planWord ? (nounsSeen.length > 1 ? nounsSeen.map((n) => n.word).join(' ') : planWord) : 'Creature');

  return { genome: normalizeGenome(g), trace, ignored, seed };
}

function titleCase(s) { return s.replace(/\b\w/g, (c) => c.toUpperCase()); }

export const PROMPT_EXAMPLES = [
  'small red rubber robot with antenna',
  'big green jelly slime with three eyes',
  'grumpy stone golem with horns',
  'cat girl with a pink cape',
  'fast orange fox with pointy ears',
  'purple dragon with gold wings',
  'tiny yellow chick',
  'fluffy white sheep',
  'blue helium balloon',
  'heavy wooden crate',
  'Bob the cool robot dog',
  'long striped snake',
  'sleepy ghost',
  'wizard with a long beard named Merlin',
];
