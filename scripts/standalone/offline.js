const main = document.querySelector("main");
const full = document.querySelector("#full");
function maximize() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.({navigationUI:"hide"}).catch(()=>{});
}
full.onclick = maximize;
const blobs = new Map();
const files = new Map();
function url(path) {
  const [id, type] = packed.index[path.replace(/^\.\//,"")];
  if (!blobs.has(id)) {
    // Blink worklets loaded from file:// cannot resolve an opaque parent
    // blob URL. The tiny, self-contained capture processor fits in one part.
    if (!packed.external && path === "speech-models/v1/capture.js") {
      const source = document.querySelector('script[data-part="'+id+'"]').textContent;
      blobs.set(id, "data:text/javascript;base64," + source);
      return blobs.get(id);
    }
    const parts = Array.from(document.querySelectorAll('script[data-part="'+id+'"]'), node => {
      const value = node.textContent;
      node.remove();
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
      const binary = atob(value), bytes = new Uint8Array(binary.length);
      for (let i=0; i<binary.length; i++) bytes[i]=binary.charCodeAt(i);
      return bytes;
    });
    const blob = new Blob(parts,{type});
    const address = URL.createObjectURL(blob);
    files.set(address, blob);
    blobs.set(id, address);
  }
  return blobs.get(id);
}

// The home and rehearsal documents are replaced on navigation. Keep one
// acquisition (including a pending or declined request) for the whole visit.
let device;
const leases = new Set();
function stopConsumers() {
  for (const track of leases) track.stop();
  leases.clear();
}
function resetMicrophone() {
  stopConsumers();
  device?.controller.abort();
  device = undefined;
}
function prepareMicrophone() {
  if (!device) {
    const controller = new AbortController();
    const ready = import(url("recognition.js")).then(({acquire}) =>
      acquire(controller.signal)
    ).then(stream => {
      for (const track of stream.getAudioTracks()) {
        track.enabled = false;
        track.onended = () => {
          if (device?.controller === controller) resetMicrophone();
        };
      }
      return stream;
    });
    device = {controller, ready};
  }
  return device.ready;
}
async function microphone() {
  const stream = await prepareMicrophone();
  const copy = stream.clone();
  for (const track of copy.getAudioTracks()) {
    track.enabled = true;
    leases.add(track);
  }
  return copy;
}
window.addEventListener("pagehide", resetMicrophone);

function show(role) {
  stopConsumers();
  if (role !== null) maximize();
  window.stagecueFile.role = role;
  const frame = document.createElement("iframe");
  frame.allow = "microphone *; autoplay *; fullscreen *";
  frame.title = document.title;
  frame.srcdoc = packed.player;
  main.replaceChildren(frame);
  full.hidden = !document.fullscreenEnabled;
}
function closePlayer() {
  resetMicrophone();
  main.replaceChildren();
  full.hidden = true;
  if (document.fullscreenElement) document.exitFullscreen();
  window.close();
  const again = document.createElement("button");
  again.textContent = "Return to roles";
  again.onclick = () => show(null);
  main.append("Adventure closed. You can close this tab.",document.createElement("br"),again);
}
window.stagecueFile = {show, close:closePlayer, microphone, resetMicrophone, url, blob:key=>files.get(key), read:path=>fetch(url(path)), stage:packed.stage};
function opening() {
  if (!packed.index["intro.mp4"]) return show(null);
  const video = document.createElement("video");
  const skip = document.createElement("button");
  video.playsInline = true;
  video.muted = false;
  video.volume = 1;
  video.src = url("intro.mp4");
  skip.id = "skip";
  skip.textContent = "Skip";
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    video.pause();
    show(null);
  };
  video.onended = video.onerror = finish;
  skip.onclick = () => { maximize(); finish(); };
  main.replaceChildren(video,skip);
  video.play().catch(finish);
}
if (packed.external) {
  let loaded = 0;
  const ids = [...new Set(Object.values(packed.index).map(entry => entry[0]))];
  await Promise.all(ids.map(async id => {
    const response = await fetch("./data/" + id + ".bin");
    if (!response.ok) throw Error("Missing player resource " + id);
    const data = await response.blob();
    const type = Object.values(packed.index).find(entry => entry[0] === id)[1];
    const blob = data.slice(0, data.size, type);
    const address = URL.createObjectURL(blob);
    files.set(address, blob);
    blobs.set(id, address);
    main.textContent = "Loading adventure " + (++loaded) + " / " + ids.length;
  }));
}
const welcome = document.createElement("section");
welcome.id = "welcome";
welcome.style.setProperty("--art", "url(" + url("cover.jpg") + ")");
welcome.innerHTML = '<small>STAGECUE</small><h1></h1><button id="start">Start Adventure</button>';
welcome.querySelector("h1").textContent = document.title;
const start = welcome.querySelector("button");
const status = document.createElement("div");
status.setAttribute("role","status");
welcome.append(status);
start.onclick = async () => {
  // Chrome can drop fullscreen after closing its permission bubble, even
  // when userActivation is still true. Use a new gesture after a prompt.
  if (!device) {
    start.disabled = true;
    status.textContent = "Allow microphone access for spoken lines, or decline to play with Space.";
    const permission = await navigator.permissions?.query({name:"microphone"}).catch(()=>null);
    const prompted = !permission || permission.state === "prompt";
    let available = true;
    try { await prepareMicrophone(); } catch { available = false; }
    start.disabled = false;
    if (prompted || !navigator.userActivation?.isActive) {
      start.textContent = document.fullscreenEnabled ? "Enter Fullscreen" : "Continue";
      status.textContent = available ? "Microphone ready" : "Use Space to advance your lines.";
      start.focus();
      return;
    }
  }
  if (document.fullscreenEnabled) maximize();
  opening();
};
main.replaceChildren(welcome);
