"""Vercel function for the hail-swath worker.

Vercel runs functions, not a process that sleeps between runs, so the 30-minute loop in
swath_worker.main becomes one `--once` pass per call. The GitHub Actions timer
(.github/workflows/vercel-jobs.yml) calls POST /run every 30 minutes with a GitHub OIDC token
for this repository; GET /health reports that the function is up. The database is the same
Neon database the API uses (DATABASE_URL_UNPOOLED from Vercel's Neon integration).
"""
from __future__ import annotations

import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

os.environ.setdefault(
    "SWATH_DATABASE_URL",
    os.environ.get("DATABASE_URL_UNPOOLED") or os.environ.get("DATABASE_URL") or "",
)
os.environ.setdefault("SWATH_WORK_DIR", "/tmp/swath")

import jwt  # noqa: E402  (PyJWT)

from swath_worker.main import main  # noqa: E402

GITHUB_ISSUER = "https://token.actions.githubusercontent.com"
_jwks = jwt.PyJWKClient(f"{GITHUB_ISSUER}/.well-known/jwks")


def _trusted(authorization: str | None) -> bool:
    if not authorization or not authorization.startswith("Bearer "):
        return False
    token = authorization[7:]
    repository = os.environ.get("JOBS_GITHUB_REPOSITORY", "samadalam481470sa-cmd/curb-connect")
    try:
        key = _jwks.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token, key.key, algorithms=["RS256"], audience="curb-connect-jobs", issuer=GITHUB_ISSUER
        )
    except Exception:
        return False
    return claims.get("repository") == repository and claims.get("ref") == "refs/heads/main"


class handler(BaseHTTPRequestHandler):
    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        self._send(200, {"ok": True, "service": "swath-worker"})

    def do_POST(self) -> None:  # noqa: N802
        if not _trusted(self.headers.get("authorization")):
            self._send(404, {"error": "not found"})
            return
        Path(os.environ["SWATH_WORK_DIR"]).mkdir(parents=True, exist_ok=True)
        code = main(["--once"])
        self._send(200 if code == 0 else 500, {"ok": code == 0})
