#!/usr/bin/env python3
"""SVG Forge — self-hosted server. Python standard library only.

Serves the studio (static files) and a tiny JSON API that stores characters
and scenes as plain files under ./data/, so your library is shared across
every device that opens the studio.

    python3 server.py                      # http://127.0.0.1:8080 (this machine only)
    python3 server.py --port 9000
    FORGE_TOKEN=secret python3 server.py --host 0.0.0.0   # LAN / server; writes need the token

API (all JSON):
    GET    /api/health
    GET    /api/<kind>                list   (kind = characters | scenes)
    GET    /api/<kind>/<id>           read
    PUT    /api/<kind>/<id>           create/replace   (header X-Forge-Token if FORGE_TOKEN is set)
    DELETE /api/<kind>/<id>           delete           (same)

No LLM, no network calls, no tokens consumed: generation runs in the browser.
"""
import argparse
import json
import os
import re
import sys
import tempfile
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("FORGE_DATA", ROOT / "data"))
KINDS = {"characters", "scenes"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
MAX_BODY = 2 * 1024 * 1024  # 2 MB per document
TOKEN = os.environ.get("FORGE_TOKEN", "")

MIME = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
    ".html": "text/html; charset=utf-8",
    ".webmanifest": "application/manifest+json",
}


def kind_dir(kind):
    d = DATA / kind
    d.mkdir(parents=True, exist_ok=True)
    return d


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    # ---------- helpers
    def guess_type(self, path):
        for ext, mime in MIME.items():
            if str(path).endswith(ext):
                return mime
        return super().guess_type(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/") and self.command != "GET":
            sys.stderr.write("[forge] %s %s\n" % (self.command, self.path))

    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def api_parts(self):
        path = self.path.split("?", 1)[0]
        if not path.startswith("/api/"):
            return None
        parts = [p for p in path[5:].split("/") if p]
        return parts

    def authorized(self):
        return not TOKEN or self.headers.get("X-Forge-Token", "") == TOKEN

    # ---------- static: refuse to serve the data dir or dotfiles directly
    def translate_path(self, path):
        clean = path.split("?", 1)[0]
        if clean.startswith("/data/") or "/." in clean:
            return str(ROOT / "__forbidden__")
        return super().translate_path(path)

    # ---------- API
    def do_GET(self):
        parts = self.api_parts()
        if parts is None:
            return super().do_GET()
        if parts == ["health"]:
            return self.send_json({"ok": True, "server": "svg-forge", "auth": bool(TOKEN), "time": time.time()})
        if len(parts) == 1 and parts[0] in KINDS:
            out = []
            for f in sorted(kind_dir(parts[0]).glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
                try:
                    doc = json.loads(f.read_text("utf-8"))
                    out.append({"id": f.stem, "updated": f.stat().st_mtime, "doc": doc})
                except (OSError, ValueError):
                    continue
            return self.send_json(out)
        if len(parts) == 2 and parts[0] in KINDS and ID_RE.match(parts[1]):
            f = kind_dir(parts[0]) / (parts[1] + ".json")
            if not f.exists():
                return self.send_json({"error": "not found"}, 404)
            return self.send_json({"id": parts[1], "doc": json.loads(f.read_text("utf-8"))})
        return self.send_json({"error": "bad request"}, 400)

    def do_PUT(self):
        parts = self.api_parts()
        if not parts or len(parts) != 2 or parts[0] not in KINDS or not ID_RE.match(parts[1]):
            return self.send_json({"error": "bad request"}, 400)
        if not self.authorized():
            return self.send_json({"error": "token required"}, 401)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BODY:
            return self.send_json({"error": "body missing or too large"}, 413)
        try:
            doc = json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return self.send_json({"error": "invalid JSON"}, 400)
        if not isinstance(doc, dict):
            return self.send_json({"error": "expected a JSON object"}, 400)
        d = kind_dir(parts[0])
        # atomic write: never leaves a half-written file behind
        fd, tmp = tempfile.mkstemp(dir=d, suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1)
        os.replace(tmp, d / (parts[1] + ".json"))
        return self.send_json({"ok": True, "id": parts[1]})

    def do_DELETE(self):
        parts = self.api_parts()
        if not parts or len(parts) != 2 or parts[0] not in KINDS or not ID_RE.match(parts[1]):
            return self.send_json({"error": "bad request"}, 400)
        if not self.authorized():
            return self.send_json({"error": "token required"}, 401)
        f = kind_dir(parts[0]) / (parts[1] + ".json")
        if f.exists():
            f.unlink()
        return self.send_json({"ok": True})


def main():
    ap = argparse.ArgumentParser(description="SVG Forge self-hosted studio")
    ap.add_argument("--host", default="127.0.0.1", help="bind address (0.0.0.0 to expose on your network)")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    if args.host not in ("127.0.0.1", "localhost") and not TOKEN:
        print("⚠  Exposed on the network WITHOUT a write token. Set FORGE_TOKEN=... to protect your library.")
    for k in KINDS:
        kind_dir(k)
    print(f"🛠  SVG Forge at http://{args.host}:{args.port}   (data: {DATA})")
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
