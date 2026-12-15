// store.js — library persistence. Uses the self-hosted server's API when it's
// there (shared across devices), otherwise falls back to this browser's
// localStorage, so the studio also works from any static host.

const LS = (kind) => `svgforge:${kind}`;

export class Store {
  constructor() { this.mode = 'local'; this.auth = false; }

  async init() {
    try {
      const r = await fetch('api/health', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.server === 'svg-forge') { this.mode = 'server'; this.auth = !!j.auth; }
      }
    } catch { /* static hosting or file:// → local */ }
    return this.mode;
  }

  token() { return localStorage.getItem('svgforge:token') || ''; }

  async list(kind) {
    if (this.mode === 'server') {
      const r = await fetch(`api/${kind}`, { cache: 'no-store' });
      if (r.ok) return r.json();
    }
    const m = JSON.parse(localStorage.getItem(LS(kind)) || '{}');
    return Object.entries(m).map(([id, v]) => ({ id, updated: v.updated, doc: v.doc })).sort((a, b) => b.updated - a.updated);
  }

  async put(kind, id, doc) {
    if (this.mode === 'server') {
      const send = () => fetch(`api/${kind}/${encodeURIComponent(id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Forge-Token': this.token() }, body: JSON.stringify(doc),
      });
      let r = await send();
      if (r.status === 401) {
        const t = prompt('This server requires a write token (FORGE_TOKEN):');
        if (t) { localStorage.setItem('svgforge:token', t); r = await send(); }
      }
      if (!r.ok) throw new Error(`save failed (${r.status})`);
      return;
    }
    const m = JSON.parse(localStorage.getItem(LS(kind)) || '{}');
    m[id] = { doc, updated: Date.now() / 1000 };
    localStorage.setItem(LS(kind), JSON.stringify(m));
  }

  async del(kind, id) {
    if (this.mode === 'server') {
      const r = await fetch(`api/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'X-Forge-Token': this.token() } });
      if (!r.ok) throw new Error(`delete failed (${r.status})`);
      return;
    }
    const m = JSON.parse(localStorage.getItem(LS(kind)) || '{}');
    delete m[id];
    localStorage.setItem(LS(kind), JSON.stringify(m));
  }
}

export function slugId(name) {
  const base = String(name || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
  return base + '-' + Math.random().toString(36).slice(2, 7);
}

export function download(filename, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
