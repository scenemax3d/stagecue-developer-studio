import {speakLocal} from "./speakLocal.ts";
window.stagecueSpeak = speakLocal;
const buttons = [...document.querySelectorAll("nav button")];
const offline = window.stagecueFile;
const role = offline ? offline.role : new URLSearchParams(location.search).get("role");
const home = () => offline ? offline.show(null) : location.replace("index.html");
const $ = id => document.getElementById(id);
import { inputs, microphoneId, selectMicrophone, acquire } from "./recognition.js";

function volume(meter, rms) {
  const percent = Math.min(100, Math.round(190 * Math.sqrt(rms)));
  meter.style.setProperty("--volume", percent + "%");
  meter.setAttribute("aria-valuenow", percent);
}

function microphoneCheck() {
  const picker = $("input"), feedback = $("feedback");
  let current;
  async function refresh() {
    const devices = await inputs().catch(() => []);
    picker.replaceChildren(new Option("Automatic", ""));
    for (const d of devices) picker.add(new Option(d.label || "Microphone " + picker.length, d.deviceId));
    picker.value = microphoneId();
    if (picker.selectedIndex < 0) picker.selectedIndex = 0;
  }
  function stop(message = "") {
    if (!current) return;
    clearInterval(current.timer);
    current.controller.abort();
    void current.ctx?.close();
    current = null;
    volume($("test-level"), 0);
    feedback.textContent = message;
  }
  async function start() {
    const run = current = {controller:new AbortController()};
    feedback.textContent = "Opening microphone…";
    try {
      const stream = await acquire(run.controller.signal);
      if (run !== current) return;
      const track = stream.getAudioTracks()[0];
      track.onended = () => {
        if (current === run) stop("Microphone disconnected. Choose another input.");
      };
      void refresh();
      const ctx = run.ctx = new AudioContext({sampleRate:16000});
      const meter = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(meter);
      await ctx.resume();
      if (run !== current) return;
      const samples = new Float32Array(meter.fftSize);
      const started = performance.now();
      let heard = false, warned = false;
      feedback.textContent = "Speak into " + track.label;
      run.timer = setInterval(() => {
        meter.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum,x) => sum + x*x, 0) / samples.length);
        volume($("test-level"), rms);
        if (!heard && rms >= 0.002) {
          heard = true;
          feedback.textContent = "Sound detected on " + track.label;
        } else if (!heard && !warned && performance.now() - started > 3500) {
          warned = true;
          feedback.textContent = "No sound yet. Check mute or choose another microphone.";
        }
      }, 80);
    } catch (error) {
      if (run === current) stop(/denied/i.test(error.message)
        ? "Allow microphone access in system settings, then try again."
        : "Could not open this microphone. Check the connection or try another input.");
    }
  }
  picker.onchange = () => {
    selectMicrophone(picker.value);
    offline?.resetMicrophone();
    stop();
    void start();
  };
  navigator.mediaDevices?.addEventListener("devicechange", refresh);
  window.addEventListener("pagehide", () => stop());
  void refresh();
  void start();
  return stop;
}
$("exit").onclick = () => offline ? offline.close() : window.close();
$("home").onclick = home;
if (role === null) {
  const stop = microphoneCheck();
  for (const button of buttons) button.onclick = () => {
    stop();
    if (offline) offline.show(button.value);
    else location.replace("?role=" + button.value);
  };
} else {
  $("home").hidden = false;
  document.querySelector("header").remove();
  const edition = document.createElement("select");
  edition.hidden = true;
  edition.id = "edition";
  const selection = buttons.find(b => b.value === role);
  edition.add(new Option("", selection.dataset.sheet));
  edition.options[0].lang = selection.lang;
  window.addEventListener("pagehide", () => window.speechSynthesis?.cancel());
  document.body.append(edition);
  function shortcut(event) {
    if (event.repeat) return;
    if (event.target.closest?.("button") && event.code === "Space") return;
    if (event.key === "Escape") {
      event.preventDefault();
      home();
    }
    const next = document.getElementById("next");
    if (event.code === "Space" && !next.hidden && document.querySelector("#stage #caption")) {
      event.preventDefault();
      next.click();
    }
  }
  // SceneMax focuses its canvas. Keyboard events do not bubble out of a frame.
  window.addEventListener("keydown", shortcut, true);
  document.addEventListener("load", event => {
    if (event.target instanceof HTMLIFrameElement) {
      event.target.contentWindow.addEventListener("keydown", shortcut, true);
    }
  }, true);
  const { sheetReady, restartMicrophone } = await import("./play.js");
  let name = "";
  const meter = $("level");
  window.addEventListener("input-level", e => volume(meter, e.detail));
  window.addEventListener("input-name", e => {
    name = e.detail;
    $("choose").title = (name || "Microphone unavailable") + " · Change microphone";
    volume(meter, 0);
  });
  function closeMenu() {
    $("devices").hidden = true;
    $("choose").setAttribute("aria-expanded", "false");
    $("choose").blur();
  }
  document.addEventListener("pointerdown", e => {
    if (!$("sound").contains(e.target)) closeMenu();
  });
  $("choose").onclick = async () => {
    const menu = $("devices");
    if (!menu.hidden) return closeMenu();
    const label = document.createElement("strong");
    label.textContent = name ? "Using " + name : "Check microphone access, then retry";
    menu.replaceChildren(label);
    const devices = await inputs().catch(() => []);
    for (const d of [{deviceId:"", label:"Automatic"}, ...devices]) {
      const option = document.createElement("button");
      option.textContent = d.label || "Microphone";
      option.setAttribute("aria-pressed", String(d.deviceId === microphoneId()));
      option.onclick = async () => {
        closeMenu();
        selectMicrophone(d.deviceId);
        offline?.resetMicrophone();
        $("choose").disabled = true;
        try { await restartMicrophone(); }
        finally { $("choose").disabled = false; }
      };
      menu.append(option);
    }
    menu.hidden = false;
    $("choose").setAttribute("aria-expanded", "true");
  };
  await sheetReady;
  const start = document.getElementById("start");
  if (start.disabled) {
    document.getElementById("stage").textContent = "Could not load this role. Press Esc to go back.";
  } else {
    await start.onclick();
    $("sound").hidden = false;
  }
  window.addEventListener("rehearsal-complete", home);
}
