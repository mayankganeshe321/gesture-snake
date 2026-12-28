"""
Gesture Snake — Modern Desktop Application Launcher & Local Backend.
Serves the game UI on localhost so Chrome/Edge grant webcam permissions,
persists high scores and custom-trained gesture models locally, and opens
the app in a native-looking frameless app window.
"""

from __future__ import annotations

import json
import mimetypes
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

APP_DIR = Path(__file__).resolve().parent
WEB_DIR = APP_DIR / "web"
DATA_DIR = APP_DIR / "data"
MODELS_DIR = APP_DIR / "models"
SCORES_FILE = DATA_DIR / "scores.json"
MODEL_FILE = MODELS_DIR / "gesture_model.json"
PORT_FILE = DATA_DIR / "server.port"
LAUNCH_LOG = DATA_DIR / "launch.log"

DATA_DIR.mkdir(parents=True, exist_ok=True)
MODELS_DIR.mkdir(parents=True, exist_ok=True)


def log_launch(msg: str) -> None:
    try:
        with LAUNCH_LOG.open("a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except Exception:
        pass


def check_existing_server() -> str | None:
    """Return URL of an already-running Gesture Snake server if healthy."""
    import urllib.request

    candidates: list[int] = []
    if PORT_FILE.exists():
        try:
            candidates.append(int(PORT_FILE.read_text(encoding="utf-8").strip()))
        except Exception:
            pass
    for p in (8765, 8766, 8767):
        if p not in candidates:
            candidates.append(p)

    for port in candidates:
        url = f"http://127.0.0.1:{port}/"
        try:
            with urllib.request.urlopen(f"{url}api/health", timeout=0.6) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if data.get("app") == "Gesture Snake":
                    return url
        except Exception:
            continue
    return None

DEFAULT_SCORES = {
    "wrap": [],
    "box": [],
    "best": {"wrap": 0, "box": 0},
}

_last_heartbeat = time.time()
_has_connected = False
_lock = threading.Lock()


def load_json(path: Path, fallback: dict) -> dict:
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return json.loads(json.dumps(fallback))


def save_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def find_free_port(preferred: int = 8765) -> int:
    for port in (preferred, 8766, 8767, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return 0


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def log_message(self, format: str, *args) -> None:
        # Keep console quiet in desktop app mode
        pass

    def _send_json(self, payload: dict, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 5_000_000:
                return None
            raw = self.rfile.read(length)
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def do_GET(self) -> None:
        global _last_heartbeat, _has_connected
        parsed = urlparse(self.path)

        if parsed.path == "/api/health":
            with _lock:
                _last_heartbeat = time.time()
                _has_connected = True
            self._send_json({"ok": True, "app": "Gesture Snake"})
            return

        if parsed.path == "/api/scores":
            self._send_json(load_json(SCORES_FILE, DEFAULT_SCORES))
            return

        if parsed.path == "/api/model":
            if MODEL_FILE.exists():
                self._send_json(load_json(MODEL_FILE, {"samples": []}))
            else:
                self._send_json({"samples": [], "mode": "none", "accuracy": None})
            return

        if parsed.path == "/favicon.ico":
            ico_path = APP_DIR / "assets" / "snake_icon.ico"
            if ico_path.exists():
                data = ico_path.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "image/x-icon")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

        if parsed.path == "/":
            with _lock:
                _last_heartbeat = time.time()
                _has_connected = True

        super().do_GET()

    def do_POST(self) -> None:
        global _last_heartbeat, _has_connected
        parsed = urlparse(self.path)

        if parsed.path == "/api/heartbeat":
            with _lock:
                _last_heartbeat = time.time()
                _has_connected = True
            self._send_json({"ok": True})
            return

        if parsed.path == "/api/scores":
            payload = self._read_json()
            if payload is None:
                self._send_json({"ok": False, "error": "Invalid JSON"}, 400)
                return
            save_json(SCORES_FILE, payload)
            self._send_json({"ok": True})
            return

        if parsed.path == "/api/model":
            payload = self._read_json()
            if payload is None:
                self._send_json({"ok": False, "error": "Invalid JSON"}, 400)
                return
            save_json(MODEL_FILE, payload)
            self._send_json({"ok": True, "path": str(MODEL_FILE)})
            return

        if parsed.path == "/api/log":
            payload = self._read_json() or {}
            try:
                log_file = DATA_DIR / "camera_debug.log"
                line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {json.dumps(payload)}\n"
                with log_file.open("a", encoding="utf-8") as f:
                    f.write(line)
            except Exception:
                pass
            self._send_json({"ok": True})
            return

        if parsed.path == "/api/shutdown":
            self._send_json({"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        self._send_json({"ok": False, "error": "Not found"}, 404)

    def end_headers(self) -> None:
        # Always serve fresh local assets so updates apply immediately
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()


def find_browser_app_exe() -> str | None:
    # Prefer Google Chrome if available (great WebRTC/Studio Effects webcam support)
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for path in candidates:
        if os.path.exists(path):
            return path
    return shutil.which("chrome") or shutil.which("msedge")


def focus_existing_window() -> bool:
    """Bring an existing Gesture Snake window to the foreground on Windows."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes

        user32 = ctypes.windll.user32
        found = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def enum_cb(hwnd, _):
            length = user32.GetWindowTextLengthW(hwnd)
            if length > 0:
                buf = ctypes.create_unicode_buffer(length + 1)
                user32.GetWindowTextW(hwnd, buf, length + 1)
                if "Gesture Snake" in buf.value and user32.IsWindowVisible(hwnd):
                    found.append(hwnd)
            return True

        user32.EnumWindows(enum_cb, 0)
        if found:
            hwnd = found[0]
            SW_RESTORE = 9
            user32.ShowWindow(hwnd, SW_RESTORE)
            user32.SetForegroundWindow(hwnd)
            return True
    except Exception:
        pass
    return False


def launch_desktop_window(url: str) -> subprocess.Popen | None:
    exe = find_browser_app_exe()
    if exe:
        browser_tag = "chrome_profile" if "chrome" in exe.lower() else "edge_profile"
        profile_dir = APP_DIR / "data" / browser_tag
        profile_dir.mkdir(parents=True, exist_ok=True)
        args = [
            exe,
            f"--app={url}",
            "--new-window",
            "--window-size=1220,800",
            "--window-position=120,60",
            "--disable-features=Translate",
            "--no-first-run",
            "--no-default-browser-check",
            f"--user-data-dir={profile_dir}",
        ]
        try:
            log_launch(f"Launching window: {exe} {url}")
            return subprocess.Popen(
                args,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except Exception as exc:
            log_launch(f"Browser launch failed: {exc}")
    webbrowser.open(url)
    return None


def monitor_heartbeat(server: ThreadingHTTPServer, stop_event: threading.Event) -> None:
    """Exit the background server cleanly once the desktop window closes."""
    while not stop_event.wait(3.0):
        with _lock:
            connected = _has_connected
            idle = time.time() - _last_heartbeat
        if connected and idle > 25.0:
            threading.Thread(target=server.shutdown, daemon=True).start()
            return
        if not connected and idle > 90.0:
            threading.Thread(target=server.shutdown, daemon=True).start()
            return


def main() -> None:
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")

    no_window = "--no-window" in sys.argv

    # Single-instance guard: if already running, bring window forward / reopen it
    if not no_window:
        existing_url = check_existing_server()
        if existing_url:
            log_launch(f"Existing server found at {existing_url}")
            if not focus_existing_window():
                launch_desktop_window(existing_url)
            return

    port = find_free_port(8765)
    server = ThreadingHTTPServer(("127.0.0.1", port), AppHandler)
    url = f"http://127.0.0.1:{port}/"
    try:
        PORT_FILE.write_text(str(port), encoding="utf-8")
    except Exception:
        pass

    log_launch(f"Server started at {url} (python={sys.executable})")
    if sys.stdout is not None:
        try:
            print(f"Gesture Snake running at {url}", flush=True)
        except Exception:
            pass

    stop_event = threading.Event()
    if not no_window:
        threading.Thread(
            target=monitor_heartbeat, args=(server, stop_event), daemon=True
        ).start()
        threading.Timer(0.25, launch_desktop_window, args=(url,)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.server_close()
        try:
            if PORT_FILE.exists() and PORT_FILE.read_text(encoding="utf-8").strip() == str(port):
                PORT_FILE.unlink()
        except Exception:
            pass


if __name__ == "__main__":
    main()
