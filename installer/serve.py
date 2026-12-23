"""Loopback host for the studio, its per-user content library and offline speech."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import os
import json
import sys
import threading
import runpy
import tempfile
import shutil
import traceback

HERE = Path(__file__).resolve().parent
DEV = "--tts-dev" in sys.argv
PORT = 21874 if DEV else int(os.getenv("STAGECUE_HTTP_PORT", "21870"))
sys.path.insert(0, str(HERE.parent / "service" if DEV else HERE))
speech_lock = threading.Lock()
# Never use a developer machine's ambient credentials or hosted voice cache.
os.environ.pop("ELEVENLABS_API_KEY", None)
os.environ.pop("STAGECUE_LIVE_TAKES_DIR", None)
desktop_key = ""


class StudioFiles(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".wasm":"application/wasm",
                      ".js":"text/javascript", ".mjs":"text/javascript"}
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(Path(__file__).parent/"studio"),**kwargs)
    def do_GET(self):
        if DEV:
            self.send_error(404)
        else:
            super().do_GET()

    def entry_page(self):
        return self.path.split("?", 1)[0] in (
            "/", "/index.html", "/interface-default.js", "/scenemax/",
            "/scenemax/index.html", "/scenemax/game.js", "/scenemax/external-player.mjs",
        )

    def send_head(self):
        # Reload the entry page after an application update.
        if self.entry_page():
            del self.headers["If-Modified-Since"]
        return super().send_head()

    def do_POST(self):
        global desktop_key
        preferences = self.path == "/api/voice-provider"
        library = not DEV and self.path.split("?", 1)[0] == "/api/library"
        export = not DEV and self.path == "/api/export-itch"
        if not preferences and not export and self.path != "/api/speech" and not library:
            self.send_error(404)
            return
        allowed = {f"http://127.0.0.1:{PORT}"} if not DEV else {"http://127.0.0.1:5173", "http://localhost:5173"}
        if DEV and self.path == "/api/speech":
            allowed.update(f"http://{host}:{port}" for host in ("127.0.0.1", "localhost") for port in (4173, 5183))
        if self.headers.get("Host") != f"127.0.0.1:{PORT}" or self.headers.get("Origin") not in allowed:
            self.send_error(403)
            return
        if export:
            if self.headers.get("X-Stagecue-Export") != "1" or self.headers.get_content_type() != "application/zip":
                self.send_error(403)
                return
            self.export_itch()
            return
        if library:
            if self.headers.get("X-Stagecue-Library") != "1":
                self.send_error(403)
                return
            try:
                from content_library import handle
                handle(self)
            except (ValueError, KeyError, OSError) as error:
                self.reply(400, "text/plain; charset=utf-8", str(error).encode())
            return
        if self.headers.get_content_type() != "application/json":
            self.send_error(415)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 20000:
                raise ValueError("Invalid request length.")
            request = json.loads(self.rfile.read(length))
            if not isinstance(request, dict):
                raise ValueError("Invalid speech request.")
            if preferences:
                if self.headers.get("X-Stagecue-Settings") != "1":
                    self.send_error(403)
                    return
                if "key" in request:
                    key = request["key"]
                    if not isinstance(key, str) or len(key) > 512 or (key and (not key.isascii() or not key.isprintable() or any(c.isspace() for c in key))):
                        raise ValueError("Invalid API key format.")
                    desktop_key = key
                self.reply(200, "application/json", json.dumps({"enabled":bool(desktop_key)}).encode())
                return
            from eleven_speech import serve_cloud, ProviderError
            try:
                if desktop_key and serve_cloud(self, request, key=desktop_key):
                    return
            except ProviderError as error:
                self.reply(502, "text/plain", str(error).encode())
                return
            from tts import render
            with speech_lock:
                data = render(request.get("voice"), request.get("text"), request.get("speed", 1), request.get("pitch", 0), request.get("language", "en-US"))
        except ValueError as error:
            self.reply(400, "text/plain; charset=utf-8", str(error).encode())
            return
        except Exception:
            import traceback
            traceback.print_exc()
            self.reply(500, "text/plain", b"Speech generation failed. Check the studio log.")
            return
        self.reply(200, "audio/wav", data)

    def export_itch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            try:
                remaining = int(self.headers.get("Content-Length", 0))
                if not 0 < remaining <= 1024**3:
                    raise ValueError("Send a Stagecue adventure up to 1 GB.")
                (root / "output").mkdir()
                with (root / "output/adventure.srs").open("wb") as target:
                    while remaining:
                        block = self.rfile.read(min(remaining, 1024**2))
                        if not block:
                            raise ValueError("Incomplete adventure upload.")
                        remaining -= target.write(block)
                exporter = runpy.run_path(str(HERE / "scripts/build-itch.py"))
                archive = exporter["export_adventure"](root)
            except Exception as error:
                traceback.print_exc()
                self.reply(400, "text/plain; charset=utf-8", f"itch.io export failed. {error}".encode())
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Length", str(archive.stat().st_size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with archive.open("rb") as data:
                shutil.copyfileobj(data, self.wfile)

    def reply(self, status, kind, data):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def list_directory(self,path):
        self.send_error(404)
    def end_headers(self):
        if self.entry_page():
            self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        super().end_headers()

class StudioServer(ThreadingHTTPServer):
    # The WebView requests the stage and the cue media together on startup.
    request_queue_size = 64

if __name__ == "__main__":
    StudioServer(("127.0.0.1",PORT),StudioFiles).serve_forever()
