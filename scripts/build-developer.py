"""Assemble the static Studio and the trusted, project-independent browser player."""
import base64
import re
import gzip
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from standalone.single_file import document, offline_vosk

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
out = dist / "export"
src = root / "scripts"
shell = src / "standalone"
models = dist / "speech-models/v1"


def compile_js(entry, target):
    subprocess.run(["node", "node_modules/esbuild/bin/esbuild", str(entry), "--bundle",
                    "--format=esm", "--external:module", "--minify", "--target=es2022", '--define:import.meta.env={"MODE":"itch"}',
                    "--outfile="+str(target)], check=True)


def replace(file, before, after):
    text = file.read_text(encoding="utf8")
    if before not in text:
        raise ValueError("Unexpected source in " + str(file))
    file.write_text(text.replace(before, after), encoding="utf8")


subprocess.run([sys.executable, "scripts/prepare.py"], check=True)
subprocess.run(["node", "node_modules/vite/bin/vite.js", "build", "--mode", "developer", "--base", "/developer/"], check=True)
cache = root / "packaging/developer-models"
if not cache.exists():
    with tempfile.TemporaryDirectory(dir=root) as folder:
        subprocess.run([sys.executable, "scripts/prepare-web-speech.py", folder], check=True)
        cache.parent.mkdir(exist_ok=True)
        shutil.move(str(Path(folder)/"speech-models/v1"), cache)
for lang in ["en","de","es","he"]:
    for name, size in json.loads((cache/(lang+".json")).read_text()).items():
        if (cache/name).stat().st_size != size:
            raise ValueError("Invalid speech asset " + name)
shutil.copytree(cache, models)
shutil.copyfile(src/"hebrew-asr-worker.mjs", models/"hebrew-asr-worker.mjs")
he = json.loads((models/"he.json").read_text())
he["hebrew-asr-worker.mjs"] = (models/"hebrew-asr-worker.mjs").stat().st_size
(models/"he.json").write_text(json.dumps(he))
worker = dist/"speech-cache.js"
replace(worker,'"/speech-models/', '"/developer/speech-models/')
replace(worker,r'^\/scenemax\/',r'^\/developer\/scenemax\/')
engine = dist/"scenemax"
compile_js(root/"src/soloStage.ts", engine/"solo.mjs")
js = engine/"external-player.mjs"
text = js.read_text(encoding="utf8")
js.write_text(text[:text.index("function soloCueSheet")] +
              'const {soloStage} = await import("./solo.mjs");\nconst solo = soloStage(source);\n' +
              text[text.index("const metadata ="):], encoding="utf8")
replace(js, 'if (code) await run_partial_code(code);','if (code === undefined) throw Error("Missing local cue: " + event);\n    await run_partial_code(code);')
for directory in [engine, engine/"webgl2"]:
    with gzip.open(directory/"runtime_bg.wasm.gz","wb",compresslevel=2) as output:
        output.write((directory/"runtime_bg.wasm").read_bytes())
out.mkdir()
shutil.copyfile(shell/"offline.html",out/"shell.txt")
shutil.copyfile(shell/"offline.js",out/"boot.txt")
(out/"vosk.js").write_bytes(offline_vosk((models/"vosk.js").read_bytes()))
# Give only the decoder worker the JS evaluation needed by its Emscripten bindings.
vosk = (models/"vosk.js").read_text(encoding="utf8")
factory = re.search(r"var WorkerFactory = createBase64WorkerFactory\('([^']+)', null, false\);",vosk)
if not factory:
    raise ValueError("Unexpected Vosk worker")
(models/"vosk-worker.js").write_bytes(base64.b64decode(factory[1]))
(models/"vosk-local.js").write_text(vosk.replace(factory[0], """const workerURL = new URL("vosk-worker.js",document.currentScript.src);
    function WorkerFactory() {return new Worker(workerURL);}"""),encoding="utf8")
for lang in ["en","de","es"]:
    manifest = models/(lang+".json")
    sizes = json.loads(manifest.read_text())
    del sizes["vosk.js"]
    for name in ["vosk-local.js","vosk-worker.js"]:
        sizes[name] = (models/name).stat().st_size
    manifest.write_text(json.dumps(sizes))
with tempfile.TemporaryDirectory(dir=root) as folder:
    web = Path(folder)
    for name in ["index.html","theater.css","theater.js"]:
        shutil.copyfile(shell/name,web/name)
    for name in ["play.js","stage.html","captions.css"]:
        shutil.copyfile(src/"itch-player"/name,web/name)
    shutil.copyfile(src/"speech-takes.mjs",web/"speech-takes.js")
    shutil.copyfile(root/"src/speakLocal.ts",web/"speakLocal.ts")
    for name, dest in [("youtube","youtube"),("lineMatch","line-match")]:
        compile_js(root/("src/"+name+".ts"),web/(dest+".js"))
    compile_js(shell/"startup.js",web/"recognition.js")
    shutil.copyfile(web/"recognition.js",out/"recognition.js")
    (web/"engine").mkdir()
    shutil.copytree(engine/"webgl2/snippets",web/"engine/snippets")
    shutil.copyfile(engine/"webgl2/runtime.js",web/"engine/runtime.js")
    for page, entry in [("index.html","theater.js"),("stage.html","stage.js")]:
        markup, code = document(web,page,entry)
        (out/(page+".txt")).write_text(markup,encoding="utf8")
        (out/entry).write_bytes(code)
    shutil.copytree(models/"sherpa",web/"sherpa")
    shutil.copyfile(models/"hebrew-asr-worker.mjs",web/"hebrew.mjs")
    replace(web/"sherpa/index.js","async function initASRModule()", "async function initASRModule(wasm)")
    replace(web/"sherpa/index.js",'const wasmUrl = new URL("./prebuilt/asr.wasm", import.meta.url).toString();','const wasmUrl = URL.createObjectURL(wasm);')
    compile_js(web/"hebrew.mjs",out/"hebrew.js")
