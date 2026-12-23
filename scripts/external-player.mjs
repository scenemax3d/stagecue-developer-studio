import {indexTakes, resolveTake} from "./speech-takes.mjs";
import {loadRuntime} from "./load-runtime.mjs";
const androidPacing = new URLSearchParams(location.search).has("mobile-graphics") &&
  /Android/i.test(navigator.userAgent);
const status = document.getElementById("status");
const bar = document.getElementById("progress");
const progress = (text, value) => {
  bar.value = value;
  status.textContent = text;
  parent.postMessage({type:"stagecue-player", status:"loading"}, location.origin);
};
progress("Opening scene…", 4);
const receive = new Promise((resolve, reject) => {
  function accept(ev) {
    if (
      ev.source !== parent ||
      ev.origin !== location.origin ||
      ev.data?.type !== "stagecue-scene"
    )
      return;
    clearInterval(retry);
    removeEventListener("message", accept);
    ev.data.error ? reject(Error(ev.data.error)) : resolve(ev.data);
  }
  addEventListener("message", accept);
  const request = () => parent.postMessage(
    {type:"stagecue-player", status:"request-scene", acceptsPackageId:true}, location.origin);
  const retry = setInterval(request, 1200);
  request();
});
// Read installed assets in the same-origin frame. Safari need only clone the ID.
async function installedScene(id) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("stagecue.scenes", 1);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("packages").objectStore("packages").get(id);
      request.onsuccess = () => request.result ? resolve(request.result) : reject(Error("Missing scene package"));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
const {bundle, sceneId, room, password} = await receive;
const {manifest, assets} = bundle ?? await installedScene(sceneId);
for (const [name, value] of assets) {
  if (value.bytes instanceof ArrayBuffer) assets.set(name, new Blob([value.bytes], {type:value.type}));
}
const still = document.getElementById("still");
if (!still.getAttribute("src")) {
  const backdrop = [...assets].find(([path]) => /\/sprites\/.*\.(?:jpe?g|webp|png)$/i.test(path));
  if (backdrop) still.src = URL.createObjectURL(backdrop[1]);
}
const revision = new URL(import.meta.url).searchParams.get("v") || "";
const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const gl = appleMobile && !manifest.effects && document.createElement("canvas").getContext("webgl2");
if (gl) gl.getExtension("WEBGL_lose_context")?.loseContext();
progress("Preparing your adventure...", 14);
const {default: init, mount_file, mount_alias, read_file, start_game, run_partial_code, speech_take, engineRevision} = gl
  ? await import("./webgl2/runtime.js?v=" + encodeURIComponent(revision))
  : await loadRuntime(
  {webgl2: true, effects: manifest.effects},
  {paced: androidPacing, revision: new URL(import.meta.url).searchParams.get("v")},
);
async function initMobileEngine() {
  // Retain the compressed engine alongside the installed scenes. Keeping a decoded
  // WASM response in the HTTP cache can exceed WebKit's per-resource cache limit.
  if (!window.DecompressionStream) return init();
  const packed = new URL("./webgl2/runtime_bg.wasm.gz", import.meta.url);
  packed.searchParams.set("v", engineRevision);
  const wasmResponse = stream => new Response(stream.pipeThrough(new DecompressionStream("gzip")), {
    headers: {"Content-Type":"application/wasm"},
  });
  let db, saved;
  try {
    db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("stagecue.graphics", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("engines");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    saved = await new Promise((resolve, reject) => {
      const req = db.transaction("engines").objectStore("engines").get(packed.href);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch { /* Graphics can run without persistent storage. */ }
  try {
    if (saved) {
      const head = await fetch(packed, {method:"HEAD", cache:"no-store"});
      if (head.ok && head.headers.get("etag") === saved.tag)
        return await init({module_or_path:wasmResponse(new Blob([saved.bytes]).stream())});
    }
    const response = await fetch(packed);
    if (!response.ok || !response.body || response.headers.has("content-encoding"))
      return await init();
    const tag = response.headers.get("etag");
    const save = db && tag && response.clone().arrayBuffer().then(bytes => new Promise((resolve, reject) => {
      const tx = db.transaction("engines", "readwrite");
      tx.objectStore("engines").put({tag, bytes}, packed.href);
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    })).catch(() => {});
    await Promise.all([init({module_or_path:wasmResponse(response.body)}), save]);
  } finally { db?.close(); }
}
if (gl) await initMobileEngine();
else await init();
progress("Preparing scene files…", 45);
if (manifest.effects) {
  const effects = await import("./effects/bridge.js");
  effects.install(
    new URL("./", import.meta.url),
    manifest.files,
    !!manifest.effect_distortion,
    read_file,
  );
  effects.unlockAudio();
}
const entry = manifest.entry,
  config = "game/.scenemax-studio/multiplayer.json";
const mobileGraphics = new URLSearchParams(location.search).has("mobile-graphics");
function sceneSource(source) {
  if (!mobileGraphics) return source;
  // Keep the authored lighting. Avoid rendering the scene again into each light's shadow map.
  return source.replace(/^[ \t]*\w+[ \t]*=>[ \t]*Lights\.(?:directional|point|spot)\b[^\r\n]*/gim,
    line => line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|((?:[:,]|\band\b)[ \t]*shadow\b[ \t]*(?:=[ \t]*)?)(?:low|medium|high|on)\b/gi,
      (token, attribute) => attribute ? attribute + "off" : token));
}
const source = sceneSource(await assets.get(manifest.aliases?.[entry] || entry).text());
if (typeof speech_take === "function") {
  const events = indexTakes(source);
  addEventListener("message", e => {
    if (e.source !== parent || e.origin !== location.origin || e.data?.type !== "stagecue-speech-performance") return;
    const {hold,take,fallback,cursor} = e.data;
    if (![hold,take,fallback].every(x=>typeof x === "string" && x.length <= 256) || !Number.isFinite(cursor) || (cursor !== -1 && (cursor < 0 || cursor > 1))) return;
    if (!hold && !take) { speech_take("", "", "", -1); return; }
    const clips = resolveTake(events,hold,take,fallback);
    if (clips) speech_take(...clips,cursor);
  });
  parent.postMessage({type:"stagecue-player", status:"speech-performance-ready"}, location.origin);
}
// Simple solo cue sheets use network.on only as named entry points. Leave
// scenes with multiplayer logic, message parameters or nested handlers on the relay.
function soloCueSheet(script) {
  const handlers = new Map();
  let compatible = true;
  const entrySource = script.replace(/^[ \t]*network\.on\s*\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)\s*=\s*do[ \t]*\r?\n([\s\S]*?)^[ \t]*end do\b/gim,
    (original, event, argument, body) => {
      if (handlers.has(event) || /\b(?:network\.|do\b)/i.test(body) || new RegExp("\\b" + argument + "\\b","i").test(body)) compatible = false;
      handlers.set(event, body);
      return "";
    });
  if (compatible && handlers.size && !/\bnetwork\.|^\s*\/\/\$\[multiplayer_/im.test(entrySource))
    return {handlers,entrySource};
}
const solo = room.solo && typeof run_partial_code === "function" &&
  !Array.from(assets.keys()).some(path => path !== entry && /\.(smx|code)$/i.test(path) && path !== manifest.aliases?.[entry]) &&
  soloCueSheet(source);
const metadata = {
  multiplayer_server: "127.0.0.1",
  multiplayer_port: ["21870", "21880"].includes(location.port) ? Number(location.port) + 3 : 21971,
  multiplayer_create_session: "false",
  project_guid: room.projectGuid,
  multiplayer_session_id: room.sessionId,
  multiplayer_scene: room.scene,
  multiplayer_password: password,
};
const header = Object.entries(metadata)
  .map(([k, v]) => {
    if (/[\r\n\0]/.test(String(v)))
      throw Error("Invalid multiline SceneMax room setting");
    return "//$[" + k + "]=" + v + ";";
  })
  .join("\n");
const ready =
  'do async\n wait for network.ready == 1\n network.broadcast ("studio_player_ready")\nend do\n';
let count = 0;
for (const [path, blob] of assets) {
  if (path !== entry && path !== config) {
    const script = mobileGraphics && /\.(?:smx|code)$/i.test(path);
    mount_file(path, script ? new TextEncoder().encode(sceneSource(await blob.text())) : new Uint8Array(await blob.arrayBuffer()));
  }
  count++;
  bar.value = 45 + 40 * count / assets.size;
  status.textContent = `Loading scene files · ${count} / ${assets.size}`;
}
const enc = new TextEncoder();
mount_file(config, enc.encode(JSON.stringify({enabled: !solo})));
mount_file(
  entry,
  enc.encode(
    solo ? solo.entrySource : header +
      "\n" +
      source
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .filter((line) => {
          const key = line.trim().match(/^\/\/\$\[([^\]]+)\]=/);
          return !key || !Object.hasOwn(metadata, key[1]);
        })
        .join("\n") + "\n" + ready,
  ),
);
for (const [alias, path] of Object.entries(manifest.aliases ?? {}))
  if (alias !== entry && alias !== config) mount_alias(alias, path);
if (solo) {
  start_game(entry, "");
  window.stagecueSoloCue = async event => {
    const code = solo.handlers.get(event);
    if (code) await run_partial_code(code);
  };
  window.dispatchEvent(new Event("stagecue-solo-ready"));
} else {
  progress("Connecting scene…", 88);
  // Open the relay before synchronous scene initialization can consume the
  // multiplayer client's handshake deadline. The WASM transport owns this socket.
  const Socket = window.WebSocket;
  const relay = new Socket(room.gateway);
  relay.binaryType = "arraybuffer";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      relay.close();
      reject(Error("SceneMax gateway connection timed out."));
    }, 20000);
    relay.onopen = () => { clearTimeout(timeout); resolve(); };
    relay.onerror = () => { clearTimeout(timeout); reject(Error("Cannot open SceneMax gateway.")); };
  });
  relay.onopen = relay.onerror = null;
  window.WebSocket = class extends Socket {
    constructor(url, ...protocols) {
      if (String(url) === room.gateway && !protocols.length) {
        window.WebSocket = Socket;
        return relay;
      }
      super(url, ...protocols);
    }
  };
  try {
    progress("Drawing scene…", 95);
    start_game(entry, room.gateway);
  } catch (error) {
    window.WebSocket = Socket;
    relay.close();
    throw error;
  }
}
