"""Build a standalone itch.io web upload from an editable StageCue web scene."""
import argparse
import html
import shutil
import gzip
import json
import re
import subprocess
import tempfile
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.request import Request, urlopen
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
PLAYER = ROOT / "scripts/itch-player"
PREBUILT = (PLAYER / "recognition.js").is_file()
PORTAL = "https://studio.abartza.com/scenemax/webgl2/"


def put(web, name, data):
    if re.search(r'[<>:"\\|?*#%\x00-\x1f]', name) or any(part in ("", ".", "..") or part.endswith((" ", ".")) for part in name.split("/")):
        raise ValueError(f"Unsafe package path: {name}")
    path = (web / name).resolve()
    if not path.is_relative_to(web):
        raise ValueError(name)
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError(f"Conflicting shared scene file: {name}")
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_bytes(data)


def stage(source, prefix, web):
    manifest = json.loads(source.read(prefix + "scene/game-manifest.json"))
    handlers = {}

    def handler(match):
        _, name, arg, code = match.groups()
        # SceneMax permits indented async blocks inside a network cue.
        depth = 0
        for line in code.splitlines():
            token = line.strip().lower()
            if token == "do async":
                depth += 1
            elif token == "end do":
                depth -= 1
            elif re.search(r"\bdo\b", token):
                raise ValueError(f"Unsupported nested block in {name}")
            if depth < 0:
                raise ValueError(f"Unexpected end do in {name}")
        if depth or name in handlers or re.search(r"\b(network\.|" + arg + r"\b)", code, re.I):
            raise ValueError(f"Not a standalone cue: {name}")
        handlers[name] = code
        return ""

    for name in manifest["files"]:
        if not name.startswith("game/"):
            raise ValueError(f"Expected a game/ stage resource: {name}")
        data = source.read(prefix + "scene/" + manifest.get("aliases", {}).get(name, name))
        if name == manifest["entry"]:
            script = re.sub(r'^([ \t]*)network\.on\s*\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)\s*=\s*do[ \t]*\r?\n(.*?)^\1end do\b',
                            handler, data.decode("utf-8-sig").replace("\r", ""), flags=re.I | re.M | re.S)
            # The standalone stage signals readiness locally.
            script = re.sub(r'(?im)^[ \t]*(?:wait for network\.ready == 1|network\.broadcast\s*\("studio_player_ready"\))[ \t]*$', '', script)
            if re.search(r"\bnetwork\.", script, re.I):
                raise ValueError("Networked stage requires a server")
            data = script.encode()
        put(web, name, data)
    if any(code.count("UI.story.stage.picture.image") > 1 or
           ("UI.story.stage.picture.image" in code and re.search(r"\.(pos|rotate|move)\s*\(",code,re.I))
           for code in handlers.values()):
        manifest["livePictures"] = True
    put(web, "stage.json", json.dumps(dict(manifest, handlers=handlers)).encode())
    return handlers


def media_action(action, uri):
    result = {"audio": uri}
    if action["type"] == "play_video":
        result["video"] = True
    if action.get("delayMs"):
        result["delayMs"] = action["delayMs"]
    if action.get("volume", 1) != 1:
        result["volume"] = action["volume"]
    return result


def role(source, prefix, web, package, *, browser=False):
    show = json.loads(source.read(prefix + "show.json"))
    if not browser and show["language"].split("-")[0] != "en":
        raise ValueError("This edition requires an English base script")
    if browser and prefix + "scene/game-manifest.json" not in source.NameToInfo:
        if show.get("sceneMax"):
            raise ValueError("Attach the SceneMax project before exporting.")
        handlers = {}
        put(web, "stage.json", b'{"textOnly":true,"handlers":{}}')
    else:
        handlers = stage(source, prefix, web)
    assets = {a["id"]: a["uri"] for a in show["assets"]}
    states = {s["id"]: s for s in show["states"]}
    turns, actors = [], set()
    key = show["startStateId"]
    while key is not None:
        if key not in states:
            raise ValueError(f"Repeated or missing cue: {key}")
        state = states.pop(key)
        actions = []
        for action in state["actions"]:
            if action.get("soundtrackAssetId"):
                raise ValueError(f"Mix the soundtrack into the video at cue {key} before export.")
            if action["type"] == "show_image" and not action.get("durationMs"):
                raise ValueError(f"Set an image duration at cue {key}.")
            if action["type"] == "text_to_speech" and not action.get("assetId"):
                raise ValueError(f"Generate or attach a recording for cue {key} before export.")
            if action["type"] in ("scenemax", "wait"):
                actions.append(action)
            elif action["type"] in ("play_audio", "text_to_speech", "play_video", "show_image") and action.get("assetId"):
                uri = assets[action["assetId"]]
                if not uri.startswith("assets/"):
                    raise ValueError(f"Expected an assets/ path at {key}")
                put(web, prefix + uri, source.read(prefix + uri))
                if action["type"] == "show_image":
                    actions.append({"image": prefix + uri, "durationMs": action["durationMs"]})
                else:
                    actions.append(media_action(action, prefix + uri))
            else:
                raise ValueError(f"Unsupported standalone action {action['type']} at {key} in {prefix}show.json")
        text = state["expectedText"]
        turn = dict(id=key, actor=state["actor"], event=state.get("sceneEntryEvent"),
                    text=re.sub(r"\[[^\]]*\]", "", text).strip(),
                    direction=" ".join(re.findall(r"\[[^\]]*\]", text)),
                    actions=actions, mode=state.get("actionMode", "sequential"))
        if state["kind"] == "human_line":
            actors.add(state["actor"])
        else:
            turn["audio"] = next((a["audio"] for a in actions if "audio" in a), None)
            if not turn["audio"]:
                raise ValueError(f"Attach a partner recording at cue {key}.")
        turns.append(turn)
        key = state["nextStateId"]
    if not actors:
        raise ValueError("No participant lines")
    path = Path(prefix + "show.json")
    if not browser:
        verify_role(web, source, source.NameToInfo, path, turns, handlers, None, package)
    sheet = prefix + "turns.json"
    put(web, sheet, json.dumps(turns).encode())
    return " / ".join(sorted(actors)), sheet


def add_runtime(archive):
    # Resolve wasm-bindgen's release-specific snippet paths from the deployed glue.
    pending = ["runtime.js", "android-runtime.js"]
    seen = set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        request = Request(PORTAL + name, headers={"Cache-Control": "no-cache"})
        with urlopen(request, timeout=120) as response:
            script = response.read().decode("utf-8")
        if script.lstrip().startswith("<"):
            raise ValueError(f"Portal returned HTML for {name}")
        packaged_name = re.sub(r"\.mjs$", ".js", name)
        packaged_script = re.sub(r"""((?:from\s*|import\s*)['"]\./[^'"]+)\.mjs(['"])""", r"\1.js\2", script)
        archive.writestr("engine/" + packaged_name, packaged_script)
        for specifier in re.findall(r"""(?:from\s*|import\s*)['"](\./[^'"]+)['"]""", script):
            path = PurePosixPath(name).parent / specifier
            if ".." in path.parts:
                raise ValueError(f"Unexpected runtime dependency {path}")
            pending.append(path.as_posix())

    with urlopen(Request(PORTAL + "runtime_bg.wasm", headers={"Cache-Control": "no-cache"}),
                 timeout=120) as response:
        wasm = response.read()
    if not wasm.startswith(b"\0asm\x01\0\0\0"):
        raise ValueError("Invalid portal WebAssembly runtime")
    # The player accepts both gzip bytes and a response already decoded by the host.
    archive.writestr("engine/runtime-gzip.bin", gzip.compress(wasm, compresslevel=6), compress_type=0)
    archive.writestr("engine/runtime_bg.wasm", wasm)



class EditionSelector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_selector = False
        self.sheets = set()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "select":
            self.in_selector = attrs.get("id") == "edition"
        elif self.in_selector and tag == "option":
            self.sheets.add(attrs["value"])

    def handle_endtag(self, tag):
        if tag == "select":
            self.in_selector = False


def verify_cue_sheet(scene, root=ROOT):
    reference = scene.parent / "source-show.json"
    if not reference.is_file():
        raise ValueError(f"Every itch.io build requires an official scene reference: {reference}")
    config = json.loads(reference.read_text(encoding="utf-8"))
    package = (root / config["package"]).resolve(strict=True)
    if package.suffix.lower() != ".srs" or not package.is_relative_to((root / "output").resolve()):
        raise ValueError("Reference the official .srs release in the StageCue output directory")
    with ZipFile(package) as source:
        manifest = json.loads(source.read("stagecue.json"))
        if manifest["version"] == 2:
            valid_members = {f"scripts/{i}/show.json" for i in range(manifest["scriptCount"])}
        elif manifest["version"] == 1:
            valid_members = {"show.json"}
        else:
            raise ValueError("Unsupported official scene package version")
        editions = config.get("editions", {"turns.json": {"show": config.get("show")}})
        if "editions" in config:
            selector = EditionSelector()
            selector.feed((scene / "index.html").read_text(encoding="utf-8"))
            if selector.sheets != set(editions):
                raise ValueError("Every selectable edition must reference its official role script")
        if not editions:
            raise ValueError("No rehearsal editions to verify")
        stage_info = json.loads((scene / "stage.json").read_text(encoding="utf-8"))
        handlers = None if stage_info.get("textOnly") else stage_info["handlers"]
        verified_sheets = {}
        for sheet, edition in editions.items():
            turns = json.loads((scene / sheet).read_text(encoding="utf-8"))
            verify_role(scene, source, valid_members, PurePosixPath(edition["show"]),
                        turns, handlers, edition.get("language"), package)
            verified_sheets[sheet] = turns
        return verified_sheets


def caption_fields(text, scripted):
    # Match the official player's directionPattern: parentheses are cues in scripted speech.
    pattern = r"\[[^\]]*\]|\{[^}]*\}"
    if scripted:
        pattern += r"|\([^)]*\)"
    direction = " ".join(re.findall(pattern, text))
    dialogue = re.sub(r"\s+", " ", re.sub(pattern, " ", text)).strip()
    return dialogue, direction


def verify_role(scene, source, valid_members, show_path, turns, handlers, language, package):
    if show_path.as_posix() not in valid_members:
        raise ValueError(f"{show_path} is not an official role script in {package.name}")
    show = json.loads(source.read(show_path.as_posix()))
    if handlers is None and show.get("sceneMax"):
        raise ValueError("This script requires its SceneMax stage.")
    translation = {} if language in (None, show["language"]) else show["translations"][language]
    states = show["states"]
    if not states or len(turns) != len(states):
        raise ValueError(f"Web scene has {len(turns)} cues, source has {len(states)}")
    by_id = {state["id"]: state for state in states}
    assets = {asset["id"]: asset["uri"] for asset in show["assets"]}
    expected_id = show["startStateId"]
    for turn in turns:
        if expected_id not in by_id:
            raise ValueError(f"Invalid or repeated source cue: {expected_id}")
        state = by_id.pop(expected_id)
        if translation:
            state = {**state, **translation["cues"][expected_id]}
        direction = " ".join(re.findall(r"\[[^\]]*\]", state["expectedText"]))
        dialogue = re.sub(r"\[[^\]]*\]", "", state["expectedText"]).strip()
        if (turn.get("id") != expected_id or turn["actor"] != state["actor"]
                or turn["text"] != dialogue or turn["event"] != state.get("sceneEntryEvent")
                or turn.get("direction", "") != direction or (turn["event"] not in handlers if handlers is not None else turn["event"] is not None)):
            raise ValueError(f"Web cue differs from the source at {expected_id}")
        # Package the spoken target and the desktop direction separately after checking the input.
        turn["text"], turn["direction"] = caption_fields(state["expectedText"], state.get("scriptedTurn", False))
        if "actions" in turn:
            expected = []
            for action in state["actions"]:
                if action["type"] == "scenemax":
                    if not handlers or action["event"] not in handlers:
                        raise ValueError(f"Missing scene action for {expected_id}")
                    expected.append(action)
                    continue
                if action["type"] == "wait":
                    if type(action.get("durationMs")) is not int or not 0 <= action["durationMs"] <= 2147483647:
                        raise ValueError(f"Invalid wait duration for {expected_id}")
                    expected.append(action)
                    continue
                if action["type"] not in ("text_to_speech", "play_audio", "play_video", "show_image"):
                    raise ValueError(f"Unsupported playback action for {expected_id}")
                asset_id = action["assetId"]
                uri = (show_path.parent / assets[translation.get("media", {}).get(asset_id, asset_id)]).as_posix()
                local = (scene / uri).resolve(strict=True)
                if not local.is_relative_to(scene) or local.read_bytes() != source.read(uri):
                    raise ValueError(f"Incorrect media for {expected_id}")
                if action["type"] == "show_image":
                    expected.append({"image": uri, "durationMs": action["durationMs"]})
                else:
                    expected.append(media_action(action, uri))
            first_audio = next((a["audio"] for a in expected if "audio" in a), None)
            if state["kind"] == "human_line":
                first_audio = None  # Effects play only after the participant speaks.
            if (turn["actions"] != expected or turn.get("audio") != first_audio
                    or turn.get("mode") != state.get("actionMode", "sequential")
                    or (state["kind"] == "virtual_line") != bool(first_audio)):
                raise ValueError(f"Playback differs from the source at {expected_id}")
        elif state["kind"] == "virtual_line":
            actions = state["actions"]
            if len(actions) != 1 or actions[0]["type"] not in ("play_audio", "text_to_speech"):
                raise ValueError(f"Cannot verify all playback actions for {expected_id}")
            asset_id = actions[0]["assetId"]
            asset_id = translation.get("media", {}).get(asset_id, asset_id)
            uri = (show_path.parent / assets[asset_id]).as_posix()
            audio_path = (scene / turn["audio"]).resolve(strict=True)
            if not audio_path.is_relative_to(scene) or Path(turn["audio"]).is_absolute():
                raise ValueError(f"Audio for {expected_id} must be packaged with the scene")
            if audio_path.read_bytes() != source.read(uri):
                raise ValueError(f"Incorrect audio for {expected_id}")
        elif state["kind"] != "human_line" or state["actions"]:
            raise ValueError(f"Cannot verify the source actions for {expected_id}")
        elif turn.get("audio"):
            raise ValueError(f"Participant cue {expected_id} must wait for speech")
        expected_id = state["nextStateId"]
    if by_id or expected_id is not None:
        raise ValueError("Web scene did not reach the source ending")


def add_speech(archive, scene):
    config = json.loads((scene.parent / "source-show.json").read_text(encoding="utf-8"))
    languages = {item.get("language", "en").split("-")[0]
                 for item in config.get("editions", {"turns.json": config}).values()}
    if not languages <= {"en", "de", "he", "es"}:
        raise ValueError(f"Unsupported speech languages: {languages}")
    models = ROOT / ("studio" if PREBUILT else "dist") / "speech-models/v1"
    if not all((models / f"{lang}.json").exists() for lang in languages):
        if PREBUILT:
            raise ValueError("This desktop edition does not include the selected speech language.")
        import sys
        subprocess.run([sys.executable, "scripts/prepare-web-speech.py", "dist"], cwd=ROOT, check=True)
    files = {"Apache-2.0.txt"}
    if "he" in languages:
        files.update(["sherpa/LICENSE", "he/README.md"])
    for lang in languages:
        manifest = json.loads((models / f"{lang}.json").read_text())
        for name, size in manifest.items():
            if (models / name).stat().st_size != size:
                raise ValueError(f"Incomplete speech asset: {name}")
            files.add(name)
    for name in sorted(files):
        archive.write(models / name, "speech-models/v1/" + name.replace(".tar.gz", ".tgz").replace(".mjs", ".js"))
    archive.writestr("recognition.js", (PLAYER / "recognition.js").read_bytes() if PREBUILT else recognition())


def recognition():
    return subprocess.check_output([
        "node", "node_modules/esbuild/bin/esbuild", "scripts/itch-player/startup.tsx",
        "--bundle", "--format=esm", "--minify", "--loader:.css=empty", '--define:import.meta.env={"MODE":"itch"}'
    ], cwd=ROOT).replace(b"hebrew-asr-worker.mjs", b"hebrew-asr-worker.js")


def gallery_meta(scene):
    config = json.loads((scene.parent / "source-show.json").read_text(encoding="utf-8"))
    slug = config.get("gallerySlug")
    if not slug:
        return ""
    if not re.fullmatch(r"[a-z0-9-]{1,96}", slug):
        raise ValueError("Invalid gallerySlug")
    return f'<meta name="stagecue-gallery-slug" content="{slug}">\n'


def transpile(source):
    return subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import ts from 'typescript'; import fs from 'node:fs';"
        "process.stdout.write(ts.transpileModule(fs.readFileSync(process.argv[1],'utf8'),"
        "{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);",
        source,
    ], cwd=ROOT)


def player_files():
    for name, source in [("line-match.js", "src/lineMatch.ts"), ("youtube.js", "src/youtube.ts"),
                         ("speech-takes.js", "scripts/speech-takes.mjs"), ("captions.css", None)]:
        if PREBUILT:
            data = (PLAYER / name).read_bytes()
        elif source is None:
            data = (PLAYER / name).read_bytes() + b"\n" + (ROOT / "src/adventureLoading.css").read_bytes()
        elif source.endswith(".ts"):
            data = transpile(source)
        else:
            data = (ROOT / source).read_bytes()
        yield name, data


def prepare_desktop(payload):
    scripts = payload / "scripts"
    player = scripts / "itch-player"
    player.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(__file__, scripts / "build-itch.py")
    for name in ["index.html", "play.js", "stage.html"]:
        shutil.copyfile(PLAYER / name, player / name)
    for name, data in player_files():
        (player / name).write_bytes(data)
    (player / "recognition.js").write_bytes(recognition())


def export_adventure(root):
    # Isolate each request, including the official SRS snapshot used for verification.
    package = root / "output/adventure.srs"
    web = root / "web"
    web.mkdir()
    editions, options = {}, []
    with ZipFile(package) as source:
        if sum(i.file_size for i in source.infolist()) > 1024**3:
            raise ValueError("The adventure exceeds 1 GB.")
        meta = json.loads(source.read("stagecue.json"))
        count = meta["scriptCount"] if meta["version"] == 2 else 1
        if not 1 <= count <= len(source.infolist()):
            raise ValueError("Invalid role count.")
        for i in range(count):
            prefix = f"scripts/{i}/" if meta["version"] == 2 else ""
            member = prefix + "show.json"
            show = json.loads(source.read(member))
            lang = show["language"]
            if i == 0:
                title = meta.get("title") or show["title"]
                intro = show.get("galleryListing", {}).get(lang, {}).get("description")
            actor, sheet = role(source, prefix, web, package, browser=True)
            editions[sheet] = {"show": member, "language": lang}
            selected = " selected" if i == meta.get("active", 0) else ""
            options.append(f'<option lang="{html.escape(lang)}" value="{sheet}"{selected}>{html.escape(actor)} · {html.escape(lang)}</option>')
        if "CREDITS.txt" in source.NameToInfo:
            put(web, "CREDITS.txt", source.read("CREDITS.txt"))
    page = (PLAYER / "index.html").read_text(encoding="utf8")
    fields = {"TITLE": html.escape(title), "OPTIONS": "".join(options),
              "INTRO": html.escape(intro or "Read your lines aloud. You can also continue manually without a microphone.")}
    put(web, "index.html", re.sub(r"__(TITLE|OPTIONS|INTRO)__", lambda m: fields[m[1]], page).encode())
    reference = {"package": "output/adventure.srs", "editions": editions}
    (root / "source-show.json").write_text(json.dumps(reference), encoding="utf8")
    output = root / "upload.zip"
    build(web, output, root)
    return output


def build(scene, output, root=ROOT):
    verified_sheets = verify_cue_sheet(scene, root)
    html = (scene / "index.html").read_text(encoding="utf-8")
    if "</head>" in html:
        insertion = "</head>"
    elif "<main" in html:
        insertion = "<main"
    else:
        raise ValueError("Scene needs an HTML head or main element")
    html = html.replace(insertion, gallery_meta(scene) + '<link rel="stylesheet" href="captions.css">\n' + insertion, 1)
    for name in ("stage.json",):
        if not (scene / name).is_file():
            raise ValueError(f"Missing scene input {name}")

    shared = {"play.js", "stage.html", "captions.css"}
    if output.is_relative_to(scene):
        raise ValueError("Place the upload ZIP outside the web source directory")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        package = Path(directory) / "upload.zip"
        with ZipFile(package, "w", ZIP_DEFLATED) as archive:
            for path in sorted(scene.rglob("*")):
                name = path.relative_to(scene).as_posix()
                if name in verified_sheets:
                    archive.writestr(name, json.dumps(verified_sheets[name], ensure_ascii=False))
                    continue
                if (path.is_file() and not name.startswith("engine/")
                        and name not in shared | {"index.html", "line-match.js", "youtube.js", "vosk.js", "speech-model.tgz", "recognition.js"}):
                    archive.write(path, name)
            archive.writestr("index.html", html)
            for name, data in player_files():
                archive.writestr(name, data)
            for name in sorted(shared - {"captions.css"}):
                archive.write(PLAYER / name, name)

            add_speech(archive, scene)
            add_runtime(archive)
        with ZipFile(package) as archive:
            corrupt = archive.testzip()
            if corrupt:
                raise ValueError(f"Corrupt ZIP entry {corrupt}")
        package.replace(output)
    if not PREBUILT:
        print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("web_scene", type=Path)
    parser.add_argument("upload_zip", type=Path)
    args = parser.parse_args()
    build(args.web_scene.resolve(), args.upload_zip.resolve())
