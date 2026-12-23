"""Server-side ElevenLabs dialogue generation for prepared and live Stagecue cues."""
import contextlib
from http.client import IncompleteRead
import hashlib
import io
import json
import os
import re
from pathlib import Path
import tempfile
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import wave

VOICES = {"noa": "Xb7hH8MSUJpSbSDYk0k2", "omer": "JBFqnCBsd6RMkjVDRZzb",
          "asaf": "onwK4e9ZLuTAKqWW03F9", "windows": "Xb7hH8MSUJpSbSDYk0k2"}
locks = [threading.Lock() for _ in range(32)]
cache_lock = threading.Lock()


class ProviderError(Exception):
    pass


def serve_cloud(handler, request, *, key):
    state_dir = None
    if not isinstance(request, dict) or (not key and not state_dir):
        return False
    language = str(request.get("language", "")).lower().split("-")[0]
    if language not in {"he", "en", "de", "es"}:
        return False
    text, voice = request.get("text"), request.get("voice")
    if not isinstance(text, str) or not text.strip() or len(text) > 2000 or not isinstance(voice, str) or voice not in VOICES:
        raise ValueError("Choose a voice and enter between 1 and 2000 characters.")
    speed, pitch = request.get("speed", 1), request.get("pitch", 0)
    for value, low, high in [(speed, .75, 1.5), (pitch, -6, 6)]:
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError("Voice setting outside supported range.")
    live = request.get("mode") == "live"
    tuned = speed != 1 or pitch != 0
    voice_id = os.getenv(f"STAGECUE_VOICE_{language.upper()}_{voice.upper()}", VOICES[voice])
    cast = request.get("elevenVoiceId")
    if cast is not None:
        if not isinstance(cast, str) or not re.fullmatch(r"[A-Za-z0-9]{20}", cast):
            raise ValueError("Invalid ElevenLabs voice ID.")
        voice_id = cast
    delivery = request.get("delivery")
    spoken = text.strip()
    if delivery is not None:
        if not isinstance(delivery, str) or not re.fullmatch(r"[^\[\]\r\n]{1,100}", delivery) or not delivery.strip():
            raise ValueError("Enter a short delivery direction without brackets.")
        spoken = f"[{delivery.strip()}] {spoken}"
    body = json.dumps({"model_id": "eleven_v4_turbo" if live else "eleven_v4",
                       "language_code": language, "inputs": [{"voice_id": voice_id, "text": spoken}]}).encode()
    speed = int(speed) if int(speed) == speed else speed
    pitch = int(pitch) if int(pitch) == pitch else pitch
    digest = hashlib.sha256(body + str((speed, pitch)).encode()).hexdigest()
    persistent = live and bool(state_dir)
    folder = Path(state_dir) if persistent else Path(tempfile.gettempdir()) / "stagecue-elevenlabs"
    folder.mkdir(mode=0o700, exist_ok=True)
    path = folder / (digest + (".wav" if tuned else ".mp3"))
    mime = "audio/wav" if tuned else "audio/mpeg"
    with locks[int(digest[:2], 16) % len(locks)]:
        try:
            data = path.read_bytes()
        except FileNotFoundError:
            pass
        else:
            handler.reply(200, mime, data)
            return True
        if not key:
            return False
        endpoint = "https://api.elevenlabs.io/v1/text-to-dialogue" + ("/stream" if live else "")
        fmt = "pcm_24000" if tuned else "mp3_44100_128"
        upstream = Request(endpoint + "?output_format=" + fmt, data=body,
                           headers={"Content-Type": "application/json"})
        upstream.add_unredirected_header("xi-api-key", key)
        try:
            response = urlopen(upstream, timeout=35)
        except HTTPError as error:
            raise ProviderError(f"ElevenLabs returned HTTP {error.code}. Check API permissions and credit balance.") from None
        chunks = bytearray()
        streaming = live and not tuned
        connected = True
        try:
            with response:
                expected_bytes = response.length
                while chunk := response.read1(16384):
                    first = not chunks
                    chunks.extend(chunk)
                    if streaming and connected:
                        try:
                            if first:
                                handler.protocol_version = "HTTP/1.1"
                                handler.send_response(200)
                                handler.send_header("Transfer-Encoding", "chunked")
                                handler.send_header("X-Accel-Buffering", "no")
                                handler.send_header("Content-Type", mime)
                                handler.send_header("Cache-Control", "no-store")
                                handler.send_header("Connection", "close")
                                handler.end_headers()
                                handler.close_connection = True
                            handler.wfile.write(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
                            handler.wfile.flush()
                        except OSError:
                            # Finish the paid generation even when this listener leaves.
                            connected = False
                            handler.close_connection = True
                if expected_bytes is not None and len(chunks) != expected_bytes:
                    raise EOFError("Incomplete speech response")
        except (OSError, EOFError, IncompleteRead) as error:
            if streaming and chunks:
                handler.close_connection = True
                return True
            raise ProviderError("ElevenLabs interrupted the speech request.") from error
        if not chunks:
            raise ProviderError("ElevenLabs returned empty audio.")
        if tuned:
            from tts import tune_audio
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wav:
                wav.setparams((1, 2, 24000, 0, "NONE", ""))
                wav.writeframes(chunks)
            chunks = tune_audio(buf.getvalue(), speed, pitch)
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as tmp:
            temp_path = Path(tmp.name)
        try:
            with temp_path.open("wb") as output:
                output.write(chunks)
                if persistent:
                    output.flush()
                    os.fsync(output.fileno())
            with cache_lock:
                os.replace(temp_path, path)
                if persistent:
                    directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
                    try:
                        os.fsync(directory)
                    finally:
                        os.close(directory)
                else:
                    entries = sorted([*folder.glob("*.mp3"), *folder.glob("*.wav")],
                                     key=lambda entry: entry.stat().st_mtime)
                    size = sum(entry.stat().st_size for entry in entries)
                    for entry in entries:
                        if size <= 128 * 1024 * 1024:
                            break
                        size -= entry.stat().st_size
                        entry.unlink(missing_ok=True)
        finally:
            with contextlib.suppress(FileNotFoundError):
                temp_path.unlink()
        if streaming and connected:
            handler.wfile.write(b"0\r\n\r\n")
        elif not streaming:
            handler.reply(200, mime, chunks)
    return True
