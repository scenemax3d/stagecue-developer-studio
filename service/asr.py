"""Loopback ASR with streaming recognizers and offline Whisper fallback."""
import asyncio
import json
import os
import re
import sys
import time
from functools import lru_cache
from pathlib import Path

import numpy as np
import sherpa_onnx
from websockets.asyncio.server import serve

RATE = 16000
MAX_BYTES = RATE * 2 * 32
MODEL = "thewh1teagle/zipformer2-66m-streaming-he"
REVISION = "6c07526ebfdfc71d12ed4ce6aaebe32774a2613a"
TAIL = np.zeros(24000, dtype=np.float32)


def load_hebrew():
    configured = os.getenv("CUE_HEBREW_MODEL")
    if configured:
        path = Path(configured)
    else:
        from huggingface_hub import snapshot_download
        try:
            folder = snapshot_download(MODEL, revision=REVISION, local_files_only=True)
            if not (Path(folder) / "sherpa-onnx/encoder.int8.onnx").is_file():
                raise FileNotFoundError()
        except FileNotFoundError:
            folder = snapshot_download(MODEL, revision=REVISION, allow_patterns=["sherpa-onnx/*"])
        path = Path(folder) / "sherpa-onnx"
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=str(path / "tokens.txt"), encoder=str(path / "encoder.int8.onnx"),
        decoder=str(path / "decoder.int8.onnx"), joiner=str(path / "joiner.int8.onnx"),
        model_type="zipformer2", num_threads=2)


class Utterance:
    def __init__(self, model):
        self.model = model
        self.stream = model.create_stream() if model else None
        self.data = bytearray()
        self.last_update_size = 0
        self.last_update_text = ""
        self.preview = None

    def feed(self, pcm):
        features = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        self.stream.accept_waveform(RATE, features)
        self.decode()

    def decode(self):
        while self.model.is_ready(self.stream):
            self.model.decode_stream(self.stream)

    def append(self, pcm, updates=False):
        self.data.extend(pcm)
        if self.stream is not None and self.preview is None:
            self.feed(pcm)
            if updates and len(self.data) - self.last_update_size >= RATE * 2 // 4:
                self.last_update_size = len(self.data)
                text = self.model.get_result(self.stream)
                if text and text != self.last_update_text:
                    self.last_update_text = text
                    return text

    def resume(self):
        # Speech continued across a short pause. Restore the original audio
        # without the synthetic tail used for the provisional decode.
        if self.preview is not None:
            self.preview = None
            self.stream = self.model.create_stream()
            self.feed(self.data)

    def finish(self):
        if self.preview is None:
            self.stream.accept_waveform(RATE, TAIL)
            self.stream.input_finished()
            self.decode()
            self.preview = self.model.get_result(self.stream)
        return self.preview


class VoskUtterance:
    def __init__(self, model):
        from vosk import KaldiRecognizer
        self.model = model
        self.rec = KaldiRecognizer(model, RATE)
        self.data = bytearray()
        self.committed = []
        self.preview = None
        self.reported = ""
        self.checked = 0

    def feed(self, pcm):
        segment_complete = self.rec.AcceptWaveform(pcm)
        if segment_complete:
            self.committed.append(json.loads(self.rec.Result())["text"])
        return segment_complete

    def append(self, pcm, updates=False):
        self.data.extend(pcm)
        if self.preview is not None:
            return
        segment_complete = self.feed(pcm)
        if updates and (segment_complete or len(self.data) - self.checked >= RATE * 2 // 8):
            self.checked = len(self.data)
            # Result() closes this segment. Only an active segment has partial text.
            partial = "" if segment_complete else json.loads(self.rec.PartialResult()).get("partial", "")
            text = " ".join(filter(None, [*self.committed, partial]))
            if text and text != self.reported:
                self.reported = text
                return text

    def finish(self):
        if self.preview is None:
            final = json.loads(self.rec.FinalResult())["text"]
            self.preview = " ".join(filter(None, [*self.committed, final]))
        return self.preview

    def resume(self):
        if self.preview is None:
            return
        from vosk import KaldiRecognizer
        self.rec = KaldiRecognizer(self.model, RATE)
        self.committed.clear()
        self.preview = None
        self.feed(bytes(self.data))


@lru_cache(maxsize=3)
def load_vosk(folder):
    runtime = str(Path(__file__).with_name("vosk-runtime"))
    if runtime not in sys.path:
        sys.path.append(runtime)
    from vosk import Model, SetLogLevel
    SetLogLevel(-1)
    return Model(str(folder))


async def main():
    hebrew_only = Path(__file__).with_name("hebrew-only.marker").is_file()
    hebrew = load_hebrew() if hebrew_only or os.getenv("CUE_ASR") != "whisper" else None
    origin = os.getenv("CUE_WEB_ORIGIN")
    session_limit = int(os.getenv("CUE_MAX_SESSIONS", "12"))
    active_sessions = 0
    # Each native model has its own decode queue. Slow fallback requests
    # can run independently of the streaming recognizers.
    locks = {key: asyncio.Lock() for key in ("he", "en", "de", "es", "whisper")}
    if origin:
        for language in ("en", "de", "es"):
            load_vosk(Path(os.environ["CUE_MODEL"]).parent / "vosk" / language)

    @lru_cache(maxsize=1)
    def load_whisper():
        from faster_whisper import WhisperModel
        return WhisperModel(os.getenv("CUE_MODEL", "small"), device="cpu", compute_type="int8",
                            cpu_threads=2 if origin else 0)

    def offline(data, language):
        whisper = load_whisper()
        audio = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768
        segments, _ = whisper.transcribe(audio, language=language, beam_size=3,
                                         condition_on_previous_text=False)
        return " ".join(s.text.strip() for s in segments).strip()

    async def recognize(ws):
        lock = locks["whisper"]
        updates = False
        language = None
        model = None
        utterance_class = Utterance
        utterance = None
        uid = None
        async for message in ws:
            if isinstance(message, bytes):
                if utterance is None or len(message) % 2 or len(utterance.data) + len(message) > MAX_BYTES:
                    await ws.close(1003, "Invalid audio frame")
                    return
                if model is None:
                    utterance.append(message)
                    continue
                async with lock:
                    progress = await asyncio.to_thread(utterance.append, message, updates)
                if progress:
                    await ws.send(json.dumps({"type": "progress", "text": progress, "utteranceId": uid}))
                continue
            event = json.loads(message)
            if not isinstance(event, dict) or not isinstance(event.get("type"), str):
                await ws.close(1003, "Invalid recognition command")
                return
            kind = event["type"]
            if kind == "start":
                if language is not None or event.get("sampleRate") != RATE:
                    await ws.close(1003, "Expected mono 16 kHz PCM")
                    return
                updates = event.get("wordFeedback") is True
                tag = event.get("language", "he-IL")
                if not isinstance(tag, str) or not re.fullmatch(r"[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8})*", tag):
                    await ws.close(1003, "Invalid language")
                    return
                language = tag.split("-")[0].lower()
                if hebrew_only and language != "he":
                    await ws.send(json.dumps({"type": "error", "message": "This edition recognizes Hebrew speech only."}))
                    return
                model = hebrew if language == "he" else None
                utterance_class = Utterance
                if not hebrew_only and language in ("en", "de", "es"):
                    folder = Path(os.getenv("CUE_MODEL", "small")).parent / "vosk" / language
                    if folder.is_dir():
                        async with locks[language]:
                            model = await asyncio.to_thread(load_vosk, folder)
                        utterance_class = VoskUtterance
                lock = locks[language if model is not None else "whisper"]
                uid = None
                if not origin:
                    utterance = utterance_class(model)
                await ws.send(json.dumps({"type": "ready", "streaming": model is not None}))
            elif kind == "stop":
                return
            elif language and kind == "begin":
                uid = event.get("utteranceId")
                if not isinstance(uid, str) or not 0 < len(uid) <= 128:
                    await ws.close(1003, "Invalid utterance identifier")
                    return
                async with lock:
                    utterance = await asyncio.to_thread(utterance_class, model)
            elif utterance and kind == "resume" and uid == event.get("utteranceId"):
                async with lock:
                    await asyncio.to_thread(utterance.resume)
            elif utterance and kind in ("probe", "endpoint") and utterance.data:
                if uid is not None and uid != event["utteranceId"]:
                    continue
                if kind == "probe" and model is None:
                    continue
                async with lock:
                    start = time.perf_counter()
                    if model is not None:
                        text = await asyncio.to_thread(utterance.finish)
                    else:
                        text = await asyncio.to_thread(offline, utterance.data, language)
                    decode_ms = (time.perf_counter() - start) * 1000
                await ws.send(json.dumps({"type": "partial" if kind == "probe" else "final",
                    "text": text, "utteranceId": event["utteranceId"], "probe": event.get("probe"),
                    "decodeMs": round(decode_ms), "timestampMs": round(time.time()*1000)}))
                if kind == "endpoint":
                    uid = None
                    utterance = None if origin or utterance_class is VoskUtterance else utterance_class(model)

    async def handle(ws):
        nonlocal active_sessions
        if origin and active_sessions >= session_limit:
            await ws.send(json.dumps({"type": "error", "message": "Speech recognition is busy. Try again shortly."}))
            await ws.close(1013)
            return
        active_sessions += 1
        try:
            await recognize(ws)
        except (ValueError, KeyError):
            await ws.close(1003, "Invalid recognition request")
        finally:
            active_sessions -= 1

    async with serve(handle, "127.0.0.1", int(os.getenv("CUE_PORT", "8765")),
                     # Desktop WebView can suspend while a participant pauses a rehearsal.
                     ping_interval=20 if origin else None,
                     max_size=65536 if origin else 2 ** 20, max_queue=16, compression=None,
                     origins=[origin] if origin else [None,re.compile(r"http://(localhost|127\.0\.0\.1)(:\d+)?")]):
        print("Local Hebrew streaming ASR ready" if hebrew is not None else "Local Whisper ASR ready", flush=True)
        if origin:
            async with locks["whisper"]:
                await asyncio.to_thread(load_whisper)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
