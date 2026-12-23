"""Test desktop speech selection without an account, network provider or microphone."""
from http.client import HTTPConnection
from pathlib import Path
import os, sys, threading, types, json

root = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "installer"))
os.environ["ELEVENLABS_API_KEY"] = "inherited-test-value"
import serve
assert not serve.desktop_key and "ELEVENLABS_API_KEY" not in os.environ
calls = []
def cloud(handler, request, *, key):
    calls.append(key)
    handler.reply(200, "audio/mpeg", b"cloud")
    return True
sys.modules["eleven_speech"] = types.SimpleNamespace(serve_cloud=cloud, ProviderError=RuntimeError)
sys.modules["tts"] = types.SimpleNamespace(render=lambda *args: b"local")
server = serve.StudioServer(("127.0.0.1", 0), serve.StudioFiles)
serve.PORT = server.server_port
threading.Thread(target=server.serve_forever, daemon=True).start()

def post(body, path="voice-provider", origin=None, expected=200):
    conn = HTTPConnection("127.0.0.1", serve.PORT, timeout=5)
    conn.request("POST", "/api/" + path, json.dumps(body), {
        "Origin": origin or f"http://127.0.0.1:{serve.PORT}",
        "Content-Type": "application/json", "X-Stagecue-Settings": "1"})
    result = conn.getresponse()
    data = result.read()
    conn.close()
    assert result.status == expected and b"user-test-value" not in data
    return data

try:
    assert post({}, "speech") == b"local"
    post({"key":"bad"}, origin="https://example.org", expected=403)
    post({"key":"bad key"}, expected=400)
    assert json.loads(post({})) == {"enabled": False}
    post({"key":"user-test-value"})
    assert json.loads(post({})) == {"enabled": True}
    assert post({}, "speech") == b"cloud" and calls == ["user-test-value"]
    post({"key":""})
    assert post({}, "speech") == b"local" and len(calls) == 1
    print("Local default, rejected requests, opt-in and clear passed")
finally:
    server.shutdown()
    server.server_close()
