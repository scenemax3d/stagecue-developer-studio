# Stagecue Developer Studio

Create, rehearse and debug interactive stories in your browser or on Windows. Start with an empty library or import a local Stagecue adventure (.srs). Edit cues, attach a SceneMax project, test speech recognition and export a browser ZIP for itch.io. There is no online story catalog in Studio.

[User guide](installer/User-guide.md) · [Code signing policy](SIGNING.md) · [MIT license](LICENSE)

## Browser Studio

[Open Developer Studio](https://stagecue.abartza.com/developer/) and choose **New adventure** or **Open Adventure file**. In supported browsers, select **Choose save folder** and allow write access. Use **Save all adventures to folder** on the home page to back up the existing library. In Edit, **Save adventure** writes a complete .srs file with all roles, media and stage assets alongside the browser copy. Check the save status for the filename. Edits are only written to disk when you save. Studio creates a numbered copy if a file conflicts or changed outside Studio.

Clearing site data removes your browser library and folder connection. Your .srs files stay on disk. Choose the folder again and use **Open Adventure file** to restore a story. If folder access is unavailable, use **Export Adventure File** in Edit to download a backup.

Under **Cue actions**, **Prerecorded audio** shows the file used by the selected script. Preview it, download the original or replace it with your own recording or audio from any provider. **Generated live** uses a local device voice. You can preview it, attach a recording, or choose one from the library. Editing spoken text switches to live speech. Save the adventure after editing. For a translated take, use **Adventure translations** and select the language and cue.

Opening the same .srs again replaces the browser copy, including its roles, media and editing history. Export a backup first if you want to keep local edits. Studio checks package contents and source IDs. A matching filename or title alone does not replace an unrelated adventure. Existing duplicate imports of the same file are moved to **Removed adventures** once, leaving the newest import active. You can restore an older copy there.

After **Use live voice**, choose **Restore previous recording** to reconnect that take without undoing later edits. **Undo** (Ctrl+Z or Cmd+Z) and **Redo** (Ctrl+Y, Ctrl+Shift+Z or Cmd+Shift+Z) track up to 100 edits per script. Typing in one field is grouped. A new edit after Undo replaces the redo branch. Use Save adventure to keep the current state and history in this browser. After undoing a saved edit, save again to update the file on disk.

The browser saves history in IndexedDB, sharing unchanged data and referencing local media. History is not exported. Clearing site data, importing an .srs as a new adventure or using another computer starts a new history. Library operations such as deleting an adventure and creating scripts are outside script history.

SceneMax runs solo cue handlers locally. Studio downloads public runtime files and speech models as needed. Scripts, media, microphone input and transcripts stay on the device. The browser build has no cloud voice service. Use recordings or an installed local voice. English, German, Spanish and Hebrew have on-device recognition models. Use manual advance when the microphone is unavailable.

In **Edit**, export standalone HTML for offline playback, or export an itch.io ZIP and upload it as an HTML project with browser playback and Mobile friendly enabled. Leave orientation on Default. Both exports include each role's base script and the matching recognition models. Translations remain in the editable .srs file. Networked scenes and remote videos are unsupported. Large stories require enough memory for packaging.

### Build and check the browser edition

After installing the prerequisites below, run `npm run build:developer`. The first build downloads public components and caches speech models under `packaging/developer-models`. Serve only `dist/` at `/developer/` over HTTPS with no API or upload handler. Serve .mjs as JavaScript, .wasm as application/wasm and .gz as raw archives. The Vosk decoder needs JavaScript evaluation permission only on the vosk-worker.js response. Allow WebAssembly compilation on the page and workers.

For a smoke test in Chrome run `node tests/developer.mjs local`. To check automatic handoff, supply a local WAV recording of "Good morning my friend. Welcome to the theater." at `packaging/line.wav` and run the following commands.

```powershell
node tests/imports.mjs
node tests/undo.mjs
node tests/speech-audio.mjs local
node tests/developer.mjs local packaging/line.wav
node tests/browser-player.mjs
node tests/browser-player.mjs --html
```

The tests use an artificial adventure, monitor requests and keep output in the ignored packaging directory.

## Try the editor

Use Windows x64, Node.js 22.12 or later, npm and Python 3.10 x64. From the repository root in PowerShell, run the following commands.

```powershell
python -m venv .venv
npm ci --ignore-scripts
python scripts/prepare.py
npm run dev
```

Open http://127.0.0.1:5173/ in Chrome or Edge. The development preview uses browser storage. Native speech recognition, the disk library, multiplayer services and one-click itch.io export require the desktop package. The preparation script retrieves the public SceneMax web runtime with SHA-256 checks and generates a speaker test tone. If hashes change, review the upstream release before updating scripts/runtime.json.

## Check a change

```powershell
python scripts/audit.py
python tests/speech.py
npm run build
node tests/studio.mjs
```

The browser test uses Chrome. The speech test uses local substitutes for both providers. The publication check reads the Git index. Review the staged diff and run a separate secret scanner before publishing. Never commit stories, recordings, local settings, API keys, certificates or build output.

## Build Windows installers

Use a separate clean clone for each build. Install Git, Python 3.10 x64 on PATH, Node 22, Rust stable MSVC with Cargo, Visual Studio C++ build tools with the x64 CRT, .NET Framework 4.x and Inno Setup 6. Use PowerShell from the repository root.

```powershell
./installer/build.ps1
# In a second clean clone for Hebrew
./installer/build.ps1 -HebrewOnly
```

Find unsigned installers in release/. Allow several GB for downloads and compilation. The multilingual edition includes English, German and Spanish recognition. The separate Hebrew edition includes Hebrew recognition and voices. The scripts build the gateway from a pinned [SceneMax source revision](https://github.com/scenemax3d/scenemax3d-desktop/tree/14ee46999ffe8c586f4a4802c317d07915d215f7) and use its Windows relay. The player bindings and WebAssembly come from studio.abartza.com. Other build inputs include WebView2, embedded CPython, Python packages, Vosk, Whisper and Hebrew models. Third-party software and models retain their own terms. See [voice notices](installer/TTS-notices.txt), [Renikud](https://github.com/thewh1teagle/renikud) for service/renikud_impl.py and the notices produced by the installer.

## Speech and privacy

Studio starts with local voices. To use ElevenLabs, enter your own key in General Settings for this session. Only the local service receives the key from the settings form. It sends the key to ElevenLabs for synthesis and reports only the enabled state back to the UI. Clear it in settings or quit Studio. The key is never a story field. Generated audio may be cached or included in exports.

Microphone recognition uses the configured recognizer. Browser speech services may process audio remotely. Online actions include optional ElevenLabs synthesis, YouTube playback, opening links and downloading the current player for itch.io export. The exporter builds the ZIP locally. Review your story and recordings before publishing.
