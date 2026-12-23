"""Check the actual Git index before publishing. Report paths only."""
import json
import os
from pathlib import PurePosixPath
import re
import subprocess

def git(*args):
    return subprocess.check_output(["git", *args])

allowed = {".ts", ".tsx", ".css", ".js", ".mjs", ".html", ".py", ".ps1", ".cs", ".iss", ".md", ".yml"}
data = {"LICENSE", ".gitignore", "installer/SentencePiece-LICENSE.txt", "installer/TTS-notices.txt",
        "service/requirements.txt", "src/create-scene-prompt.txt", "package.json", "package-lock.json",
        "tsconfig.json", "src/interface-text.json", "public/show.schema.json", "scripts/runtime.json"}
public = {"public/capture.js", "public/interface-default.js", "public/show.schema.json", "public/speech-cache.js"}
pattern = re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk[_-]|hf_)[a-zA-Z0-9_-]{24,}|AKIA[A-Z0-9]{16}|https?://[^\s/]+:[^\s/]+@|[a-z]:[\\/](?:users|dev)[\\/]", re.I)
secrets = [value.encode(enc) for name, value in os.environ.items()
           if re.search("KEY|TOKEN|SECRET|PASSWORD", name, re.I) and len(value) >= 12
           for enc in ("utf-8", "utf-16le")]
errors = []
files = git("ls-files", "--stage", "-z").decode().strip("\0").split("\0")
for record in files:
    meta, name = record.split("\t")
    mode, sha, stage = meta.split()
    path = PurePosixPath(name)
    blob = git("cat-file", "blob", sha)
    if (mode not in ("100644", "100755") or stage != "0"
        or (name not in data and path.suffix not in allowed)
        or (name.startswith("public/") and name not in public)
        or set(path.parts) & {"examples", "output", "release", "packaging", "dist", "node_modules"}
        or b"\0" in blob or pattern.search(blob) or any(secret in blob for secret in secrets)):
        errors.append(name)
    blob.decode("utf8")
    if name == "package-lock.json":
        for item in json.loads(blob)["packages"].values():
            if "resolved" in item and not item["resolved"].startswith("https://registry.npmjs.org/"):
                errors.append(name)
if errors:
    raise SystemExit("Review blocked files: " + ", ".join(errors))
print(f"Checked {len(files)} indexed text files")
