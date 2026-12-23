"""Package the desktop speech models as same-origin, lazy-loaded browser assets."""
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from urllib.request import urlopen

root = Path(__file__).resolve().parents[1]
out = Path(sys.argv[1]) / "speech-models" / "v1"
models = root / "packaging/payload/models"
out.mkdir(parents=True, exist_ok=True)
edition = sys.argv[2] if len(sys.argv) > 2 else "all"
western = () if edition == "hebrew" else ("en", "de", "es")
if not all((models / "vosk" / lang / "am/final.mdl").is_file() for lang in western):
    subprocess.run([sys.executable, root / "installer/prepare_streaming.py", "--models-only"], check=True)
for lang in western:
    with tarfile.open(out / (lang + ".tar.gz"), "w:gz", compresslevel=3, format=tarfile.GNU_FORMAT) as archive:
        archive.add(models / "vosk" / lang, arcname="model")
if edition != "multilingual":
    revision = "6c07526ebfdfc71d12ed4ce6aaebe32774a2613a"
    hebrew = models / "hebrew"
    hebrew.mkdir(parents=True, exist_ok=True)
    (out / "he").mkdir(exist_ok=True)
    for name in ("encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt", "README.md"):
        model_file = hebrew / name
        if not model_file.is_file():
            member = name if name == "README.md" else "sherpa-onnx/" + name
            url = f"https://huggingface.co/thewh1teagle/zipformer2-66m-streaming-he/resolve/{revision}/{member}"
            temporary = model_file.with_suffix(".download")
            with urlopen(url, timeout=180) as response, temporary.open("wb") as target:
                shutil.copyfileobj(response, target)
            temporary.replace(model_file)
        shutil.copy2(model_file, out / "he" / name)
if western:
    shutil.copy2(root / "node_modules/vosk-browser/dist/vosk.js", out)
if edition != "multilingual":
    sherpa = root / "node_modules/@sherpaw/asr"
    shutil.copytree(sherpa / "dist", out / "sherpa", dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.d.ts"))
    shutil.copy2(sherpa / "LICENSE", out / "sherpa/LICENSE")
shutil.copy2(root / "installer/SentencePiece-LICENSE.txt", out / "Apache-2.0.txt")
if edition != "multilingual":
    shutil.copy2(root / "scripts/hebrew-asr-worker.mjs", out)
shutil.copy2(root / "public/capture.js", out)
# Count only files the selected decoder actually loads.
import json
common = ["capture.js"]
if edition != "multilingual":
    hebrew_files = ["hebrew-asr-worker.mjs", "sherpa/index.js", "sherpa/prebuilt/asr.wasm"]
    hebrew_files += [f"sherpa/{file.name}" for file in (out / "sherpa").glob("*-*.js")]
    hebrew_files += [f"he/{file.name}" for file in (out / "he").iterdir() if file.suffix in (".onnx", ".txt")]
for language in western + (() if edition == "multilingual" else ("he",)):
    files = common + (hebrew_files if language == "he" else ["vosk.js", language + ".tar.gz"])
    sizes = {file: (out / file).stat().st_size for file in files}
    (out / (language + ".json")).write_text(json.dumps(sizes), encoding="utf-8")
