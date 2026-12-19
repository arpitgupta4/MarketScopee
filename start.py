#!/usr/bin/env python3
"""Start the private local MarketScope dashboard and open it in Chrome.

Run from the VS Code project folder:
    python3 start.py
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path


PROJECT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = PROJECT_DIR / "backend"
URL = "http://127.0.0.1:8787/"
HEALTH_URL = f"{URL}api/health"
LOG_FILE = BACKEND_DIR / ".marketscope-server.log"


def service_is_healthy() -> bool:
    try:
        with urllib.request.urlopen(HEALTH_URL, timeout=1) as response:
            return 200 <= response.status < 300
    except OSError:
        return False


def node_binary() -> str | None:
    preferred = Path("/usr/local/bin/node")
    if preferred.is_file() and preferred.stat().st_mode & 0o111:
        return str(preferred)
    return shutil.which("node")


def start_service() -> None:
    node = node_binary()
    if not node:
        raise RuntimeError("Node.js was not found. Install Node.js, then run this file again.")
    if not BACKEND_DIR.is_dir():
        raise RuntimeError(f"Backend folder not found: {BACKEND_DIR}")

    with LOG_FILE.open("a", encoding="utf-8") as log:
        subprocess.Popen(
            [node, "--env-file-if-exists=.env", "src/server.mjs"],
            cwd=BACKEND_DIR,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )


def main() -> int:
    if not service_is_healthy():
        print("Starting MarketScope…")
        start_service()
        for _ in range(30):
            if service_is_healthy():
                break
            time.sleep(1)

    if not service_is_healthy():
        raise RuntimeError(f"MarketScope did not start. Check {LOG_FILE}")

    try:
        subprocess.run(["open", "-a", "Google Chrome", URL], check=False)
    except FileNotFoundError:
        webbrowser.open(URL)
    print(f"MarketScope is open at {URL}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RuntimeError as error:
        print(f"MarketScope could not start: {error}", file=sys.stderr)
        raise SystemExit(1)
