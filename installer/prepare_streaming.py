"""Stage the multilingual edition's offline streaming recognizers."""
import hashlib
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from urllib.request import urlretrieve

build = Path(__file__).resolve().parents[1] / "packaging"
cache = build / "cache"
cache.mkdir(parents=True, exist_ok=True)
out = build / "payload"
models = {
    "en": ("en-us-0.15", "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"),
    "de": ("de-0.15", "b7e53c90b1f0a38456f4cd62b366ecd58803cd97cd42b06438e2c131713d5e43"),
    "es": ("es-0.42", "09b239888f633ef2f0b4e09736e3d9936acfd810bc65d53fad45261762c6511f"),
}
for language, (version, digest) in models.items():
    name = "vosk-model-small-" + version
    archive = cache / (name + ".zip")
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        urlretrieve("https://alphacephei.com/vosk/models/" + archive.name, archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError("Invalid archive for " + name)
    with zipfile.ZipFile(archive) as files:
        for member in files.infolist():
            if member.is_dir():
                continue
            relative = Path(member.filename).relative_to(name)
            target = out / "models" / "vosk" / language / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with files.open(member) as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst)

if "--models-only" in sys.argv:
    sys.exit(0)

runtime = out / "vosk-runtime"
if not (runtime / "vosk-0.3.45.dist-info" / "METADATA").is_file():
    subprocess.run([sys.executable, "-m", "pip", "install", "--target", str(runtime),
                    "--no-compile", "--find-links", str(cache), "vosk==0.3.45"], check=True)

notices = out / "notices"
notices.mkdir(exist_ok=True)
shutil.copyfile(Path(__file__).with_name("SentencePiece-LICENSE.txt"), notices / "Vosk-Apache-2.0.txt")
