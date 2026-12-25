"""Build fixed player templates for offline browser exports."""
import base64
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def offline_vosk(data):
    # vosk-browser resolves relative models against the worker origin. A local
    # blob:null URL has no such base. The model is already embedded and absolute,
    # so keep the extracted files in memory instead of caching a new ID per run.
    # A file-origin worker cannot fetch the page's opaque blob URL. Send the
    # immutable Blob by structured clone and create its URL inside the worker.
    key = b'modelUrl: this.modelUrl,'
    if data.count(key) != 1:
        raise ValueError("Unsupported Vosk loader")
    data = data.replace(key, b'modelUrl: window.stagecueFile.blob(this.modelUrl),')
    worker = re.search(rb"createBase64WorkerFactory\('([^']+)'", data)
    if not worker:
        raise ValueError("Unsupported Vosk worker format")
    source = base64.b64decode(worker[1])
    for old, new in [
        (b'const { modelUrl } = message;', b'const modelUrl = URL.createObjectURL(message.modelUrl);'),
        (b'new URL(modelUrl, location.href.replace(/^blob:/, ""))', b'new URL(modelUrl)'),
        (b'this.Vosk.FS.mount(this.Vosk.IDBFS, {}, storagePath);', b''),
        (b'return this.Vosk.syncFilesystem(true);', b'return;'),
        (b'return this.Vosk.syncFilesystem(false);', b'return;'),
    ]:
        if source.count(old) != 1:
            raise ValueError("Vosk browser adapter needs review")
        source = source.replace(old, new)
    return data[:worker.start(1)] + base64.b64encode(source) + data[worker.end(1):]


def bundle(entry):
    return subprocess.check_output([
        "node", "node_modules/esbuild/bin/esbuild", str(entry), "--bundle",
        "--format=esm", "--target=es2022", "--minify", "--legal-comments=inline",
    ], cwd=ROOT)


def document(web, name, entry):
    markup = (web / name).read_text(encoding="utf8")
    if name == "stage.html":
        source = markup.split('<script type="module">')[1].split("</script>")[0]
        # Desktop WebGL2 runtime is the one shipped by the standalone player.
        (web / "engine/android-runtime.js").write_text('export * from "./runtime.js"; export {default} from "./runtime.js";')
        (web / entry).write_text(source, encoding="utf8")
    else:
        markup = re.sub(r'<meta http-equiv="Content-Security-Policy"[^>]*>', '', markup)
        for css in ["theater.css", "captions.css"]:
            markup = markup.replace(f'<link rel="stylesheet" href="{css}">',
                                    '<style>' + (web / css).read_text(encoding="utf8") + '</style>')
        markup = markup.replace("url(cover.jpg)", "var(--cover)")
    markup = markup.split('<script type="module"')[0]
    return (markup + '''<script>
    window.stagecueFile = parent.stagecueFile;
    document.documentElement.style.setProperty("--cover","url("+stagecueFile.url("cover.jpg")+")");
    const script = document.createElement("script");
    script.type = "module";
    script.src = stagecueFile.url("''' + entry + '''");
    document.head.append(script);
    </script></html>'''), bundle(web / entry)
