"""Download only checksummed public engine components and create a test tone."""
from pathlib import Path
import hashlib, json, math, shutil, struct, wave
from urllib.request import urlopen

root = Path(__file__).resolve().parents[1]
engine = root / "public/scenemax"
manifest = json.loads((root / "scripts/runtime.json").read_text())
for name, digest in manifest.items():
    target = engine / name
    if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == digest:
        continue
    with urlopen("https://studio.abartza.com/scenemax/" + name, timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Runtime changed. Review upstream before updating {name}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
for name in ["external-player.mjs", "speech-takes.mjs", "scenemax-player.html"]:
    shutil.copyfile(root / "scripts" / name, engine / ("index.html" if name.endswith(".html") else name))
tone = root / "public/assets/output-test.wav"
tone.parent.mkdir(parents=True, exist_ok=True)
with wave.open(str(tone), "wb") as out:
    out.setparams((1, 2, 22050, 0, "NONE", ""))
    out.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 22050)
        * math.sin(math.pi * i / 22050)**2)) for i in range(22050)))
