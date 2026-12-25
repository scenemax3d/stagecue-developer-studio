import { youtubeEmbed } from "./youtube.js";
import { OnDeviceRecognition, loadingScreen } from "./recognition.js";
import { alignLine, lineParts, normalize } from "./line-match.js";
const $ = (id) => document.getElementById(id);
const offline = window.stagecueFile;
const stageOrigin = offline ? "*" : location.origin;
const readAsset = path => offline ? offline.read(path) : fetch(path);
const gallery =
  document.querySelector("a.gallery[href]")?.href ||
  "https://stagecue.abartza.com/scenes?utm_source=itchio";
document.querySelectorAll(".gallery").forEach((a) => (a.href = gallery));
let turns = [],
  index = -1,
  frame,
  provider, transcript,
  active = false,
  micVersion = 0;
const mobile = /Android/i.test(navigator.userAgent);
const virtualColors = ["#ffdc65", "#80e5ff", "#ffb6dc", "#aff0ae", "#d7bdff"];
let cast = [], stage, stageReady = false, showingStill = false;
let attempt = 0, finishTimer, lastCursor = 0, lastPulse = 0;
function perform(cursor) {
  const cue = turns[index];
  if (!stageReady || !cue || cue.audio || showingStill) return;
  if (cursor >= 0 && cursor <= lastCursor) return;
  if (cursor < 0 && performance.now() - lastPulse < 180) return;
  lastPulse = performance.now();
  if (cursor >= 0) lastCursor = cursor;
  frame.contentWindow.postMessage({type:"speech",take:cue.id+"-"+language().split("-")[0],cursor},stageOrigin);
}
const words = (text) => normalize(text).split(" ").filter(Boolean);
function matches(text, target) {
  const expected = words(target),
    spoken = words(text),
    scores = Array(expected.length + 1).fill(0);
  for (const word of spoken) {
    let prev = 0;
    for (let j = 1; j <= expected.length; j++) {
      const old = scores[j];
      scores[j] =
        word === expected[j - 1] ? prev + 1 : Math.max(old, scores[j - 1]);
      prev = old;
    }
  }
  return (
    scores.at(-1) >= expected.length * (expected.length === 4 ? 0.75 : 0.76) &&
    spoken.slice(-6).some((w) => expected.slice(-3).includes(w))
  );
}

const edition = $("edition");
const language = () => edition?.selectedOptions[0]?.lang || "en-US";
let parts = [],
  wordNodes = [];
function showCaption(cue) {
  const panel = $("caption");
  panel.style.color = cue.audio ? virtualColors[cast.indexOf(cue.actor) % virtualColors.length] : "#fff";
  panel.dataset.yourTurn = String(!cue.audio);
  panel.dataset.listening = String(active);
  panel.prepend($("line"));
  panel.scrollTop = 0;
  $("stage").append(panel);
  parts = lineParts(cue.text);
  wordNodes = [];
  $("line").replaceChildren(
    ...parts.map((part) => {
      if (part.kind !== "word") return document.createTextNode(part.text);
      const span = document.createElement("span");
      span.textContent = part.text;
      wordNodes.push(span);
      return span;
    }),
  );
  if (cue.direction) {
    const note = document.createElement("small");
    note.textContent = cue.direction;
    note.className = "stage-direction";
    $("line").append(note);
  }
}
function markTranscript(text) {
  const { marks } = alignLine(parts, normalize(text));
  wordNodes.forEach((span, i) =>
    span.classList.toggle("match-heard", marks[i] === "heard"),
  );
  return marks.lastIndexOf("heard") + 1;
}
const speechPrompts = {
  en: {
    wait: "Please wait before speaking",
    permission: "Allow microphone access if prompted.",
    preparing: "Preparing speech recognition on this device…",
    ready: "Speak now",
    hint: "Wait for the green “Speak now” message.",
    cancel: "Cancel setup",
  },
  he: {
    wait: "נא להמתין לפני הדיבור",
    permission: "אם תופיע בקשה, יש לאפשר גישה למיקרופון.",
    preparing: "המערכת מכינה את זיהוי הדיבור במכשיר…",
    ready: "אפשר לדבר עכשיו",
    hint: "יש להמתין להודעה הירוקה ״אפשר לדבר עכשיו״.",
    cancel: "ביטול ההכנה",
  },
  de: {
    wait: "Bitte noch nicht sprechen",
    permission: "Erlaube den Mikrofonzugriff, falls du gefragt wirst.",
    preparing: "Die Spracherkennung auf deinem Gerät wird vorbereitet…",
    ready: "Jetzt sprechen",
    hint: "Warte auf den grünen Hinweis „Jetzt sprechen“.",
    cancel: "Abbrechen",
  },
};
const speechNotice = document.createElement("div");
speechNotice.id = "speech-notice";
speechNotice.hidden = true;
speechNotice.setAttribute("role", "status");
speechNotice.setAttribute("aria-atomic", "true");
const speechTitle = document.createElement("strong");
const speechDetail = document.createElement("span");
speechNotice.append(speechTitle, speechDetail);
$("stage").append(speechNotice);
let noticeTimer;
function clearSpeechNotice() {
  clearTimeout(noticeTimer);
  speechNotice.hidden = true;
  $("stage").classList.remove("preparing-speech");
  $("next").disabled = false;
}
function showSpeechNotice(step) {
  clearSpeechNotice();
  const lang = language().split("-")[0];
  const copy = speechPrompts[lang] || speechPrompts.en;
  const waiting = step !== "ready";
  speechNotice.lang = speechPrompts[lang] ? lang : "en";
  speechNotice.dir = lang === "he" ? "rtl" : "ltr";
  speechTitle.textContent = waiting ? copy.wait : copy.ready;
  speechDetail.textContent = waiting ? copy[step] : "";
  speechNotice.hidden = false;
  $("status").textContent = waiting ? copy.hint : "Listening on this device.";
  if (waiting) {
    $("stage").classList.add("preparing-speech");
    $("next").disabled = true;
    $("mic").textContent = copy.cancel;
  } else {
    noticeTimer = setTimeout(clearSpeechNotice, 2500);
  }
}
function stopMic() {
  clearSpeechNotice();
  clearTimeout(finishTimer);
  attempt++;
  micVersion++;
  active = false;
  $("caption").dataset.listening = "false";
  transcript = null;
  provider?.stop();
  provider = null;
  $("mic").disabled = false;
  $("mic").textContent = "Use microphone";
}
function listen() {
  const currentAttempt = ++attempt;
  lastCursor = 0;
  clearTimeout(finishTimer);
  transcript = null;
  provider?.reset();
  if (!active || waitingForShot || !turns[index] || turns[index].audio) return;
  let heard = "", previousPartial = "",
    cue = index,
    version = micVersion;

  function update(part, final) {
    if (currentAttempt !== attempt || index !== cue || !active || version !== micVersion) return;
    const combined = (heard + " " + part).trim();
    if (!part.trim() || (!final && combined === previousPartial)) return;
    previousPartial = final ? "" : combined;
    clearTimeout(finishTimer);
    const cursor = markTranscript(combined);
    if (cursor) perform(cursor / wordNodes.length);
    if (matches(combined, turns[cue].text)) {
      advance();
      return;
    }
    const completed = words(combined).at(-1) === words(turns[cue].text).at(-1);
    const retry = () => {
      if (currentAttempt !== attempt) return;
      markTranscript("");
      $("status").textContent = "Please say the whole line again. Listening…";
      listen();
    };
    if (completed && final) { retry(); return; }
    if (completed) {
      $("status").textContent = "Checking the line…";
      finishTimer = setTimeout(retry, 1600);
    } else $("status").textContent = "Listening — keep speaking.";
    if (final) heard = combined;
  }
  transcript = update;
}
let preparation;
function warmSpeech() {
  if (provider) return preparation;
  const version = ++micVersion;
  function failed(message) {
    if (version !== micVersion) return;
    console.warn("On-device speech", message);
    stopMic();
    $("status").textContent = "Speech unavailable. Retry the microphone or continue manually.";
  }
  provider = new OnDeviceRecognition({
    epoch: () => attempt,
    gate: () => !active || !transcript || playingActions,
    cuePhrases: () => turns[index] ? [turns[index].text] : [],
    level: () => {},
    voiced: () => perform(-1),
    preparing: () => { if (version === micVersion) showSpeechNotice("preparing"); },
    result: ({text, final}, epoch) => {
      if (version === micVersion && epoch === attempt) transcript?.(text, final);
    },
    error: failed,
  }, {language: language(), vadThreshold: 0.002});
  // Decode the bundled model while the visitor chooses a role. No mic yet.
  const current = provider;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error("Speech setup timed out")), 120000);
  });
  preparation = Promise.race([current.prepare(), deadline]).then(() => current, error => {
    if (version === micVersion) failed(error);
    return null;
  }).finally(() => clearTimeout(timer));
  return preparation;
}
async function enable(prepared) {
  if (!prepared && provider) {
    stopMic();
    $("status").textContent = "Read your line, then select “I’ve read my line”.";
    return;
  }
  if (!prepared) warmSpeech();
  const version = micVersion;
  showSpeechNotice("permission");
  try {
    await provider.start();
    if (version !== micVersion) return;
    active = true;
    $("caption").dataset.listening = "true";
    $("mic").disabled = false;
    $("mic").textContent = "Turn off microphone";
    listen();
    showSpeechNotice("ready");
  } catch (error) {
    if (version !== micVersion) return;
    console.warn('On-device speech', error);
    stopMic();
    $("status").textContent = "Speech unavailable. Retry the microphone or continue manually.";
  }
}
function paint(shotPrepared = false) {
  const cue = turns[index];
  $("retry").hidden = true;
  if (!cue) {
    $("stage").querySelectorAll("[data-cue-image]").forEach(img => img.remove());
    stopMic();
    if (frame) frame.style.opacity = "0";
    $("stage").style.removeProperty("background-image");
    $("stage").classList.remove("illustrated-cue");
    document.body.classList.remove("playing");
    if (edition) edition.disabled = false;
    $("intro").append($("caption"));
    delete $("caption").dataset.yourTurn;
    $("role").textContent = "Rehearsal complete";
    $("line").textContent = "Choose another scene to keep rehearsing.";
    $("next").hidden = $("mic").hidden = true;
    $("more").hidden = false;
    $("start").hidden = false;
    $("start").textContent = "Play again";
    intro = slug && latestIntro(slug);
    $("status").textContent = "";
    window.dispatchEvent(new Event("rehearsal-complete"));
    return;
  }
  const human = !cue.audio;
  $("role").textContent =
    (human ? "Your line · " + cue.actor : cue.actor) +
    "  ·  " +
    (index + 1) +
    " / " +
    turns.length;
  showCaption(cue);
  presentStage(cue, shotPrepared);
  $("next").hidden = !human;
  $("mic").hidden = !human;
  $("status").textContent = human
    ? active
      ? "Listening for your line."
      : "Read aloud and continue, or enable your microphone for hands-free play."
    : "Listen to " + cue.actor + ".";
  listen();
  if (!human) playActions(cue);
}
let waitingForShot = false, stageFailed = false;
function prepareShot() {
  if (stageFailed) {
    if (firstShot) { firstShot(); firstShot = null; return; }
    $("status").textContent = "The stage could not load. Select retry to continue here.";
    $("retry").textContent = "Retry stage";
    $("retry").hidden = false;
  } else if (stageReady) {
    watchStage();
    frame.contentWindow.postMessage({type:"prepare-shot", event:turns[index + 1].event}, stageOrigin);
  }
}
function nextCue() {
  // Keep the cover or illustration until the incoming 3D shot has rendered.
  if (!stage.textOnly && (index === -1 || showingStill) && turns[index + 1] && !pictureFor(turns[index + 1])) {
    waitingForShot = true;
    $("next").hidden = $("mic").hidden = true;
    $("status").textContent = "Preparing the 3D stage…";
    listen();
    ensureFrame();
    prepareShot();
    return;
  }
  index++;
  paint();
}
function advance() {
  if (waitingForShot || $("next").disabled) return;
  clearSpeechNotice();
  const cue = turns[index];
  if (!cue?.audio && cue?.actions?.length) playActions(cue);
  else nextCue();
}
let playingActions = false;
async function playActions(cue) {
  if (playingActions) return;
  playingActions = true;
  $("next").hidden = $("mic").hidden = true;
  const clips = [];
  let cancelled = false;
  const run = async (action, index) => {
    if (action.delayMs) await new Promise(resolve => setTimeout(resolve, action.delayMs));
    if (cancelled) return;
    if (action.speech) {
      await window.stagecueSpeak(action.speech, language());
      return;
    }
    if (action.type === "wait") {
      await new Promise(resolve => setTimeout(resolve, action.durationMs));
      return;
    }
    if (action.type === "scenemax") {
      const frames = stage.pictureActions?.[action.event];
      if (showingStill && frames) {
        for (const {image, seconds} of frames) {
          showPicture(image);
          if (seconds) await new Promise(resolve => setTimeout(resolve, seconds * 1000));
        }
      } else frame?.contentWindow.postMessage(action.event, stageOrigin);
      return;
    }
    if (action.image || action.video) {
      const media = document.createElement(action.image ? "img" : "video");
      const path = action.image || action.audio;
      media.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:black;z-index:2";
      $("stage").querySelectorAll("[data-cue-image]").forEach(img => img.remove());
      $("stage").append(media);
      try {
        media.src = offline ? offline.url(path) : path;
        if (action.image) {
          await media.decode();
          if (!action.durationMs || cue.mode === "parallel" || index === cue.actions.length - 1) {
            media.dataset.cueImage = "";
            if (action.durationMs) setTimeout(() => media.remove(), action.durationMs);
          } else await new Promise(resolve => setTimeout(resolve, action.durationMs));
        } else {
          clips.push(media);
          await new Promise((resolve, reject) => {
            media.onended = resolve;
            media.onerror = reject;
            media.play().catch(reject);
          });
        }
      } finally {
        if (!media.hasAttribute("data-cue-image")) media.remove();
      }
      return;
    }
    const clip = new Audio(offline ? offline.url(action.audio) : action.audio);
    clip.volume = action.volume ?? 1;
    clips.push(clip);
    await new Promise((resolve, reject) => {
      clip.onended = resolve;
      clip.onerror = reject;
      clip.play().catch(reject);
    });
  };
  try {
    const actions = cue.actions ?? [{audio:cue.audio}];
    if (cue.mode === "parallel") await Promise.all(actions.map(run));
    else for (const [index, action] of actions.entries()) await run(action, index);
  } catch (error) {
    $("status").textContent = String(error);
    cancelled = true;
    clips.forEach(clip => clip.pause());
    $("retry").hidden = false;
    return;
  } finally {
    playingActions = false;
  }
  nextCue();
}
const retryLabel = $("retry").textContent;
$("retry").onclick = () => {
  $("retry").hidden = true;
  if (waitingForShot) {
    $("retry").textContent = retryLabel;
    frame.remove();
    frame = null;
    retried = stageReady = stageFailed = false;
    nextCue();
    return;
  }
  playActions(turns[index]);
};
export function restartMicrophone() {
  stopMic();
  return enable();
}
$("mic").onclick = () => enable();
$("next").onclick = () => {
  if (turns[index] && !turns[index].audio) advance();
};
// itch.io may lock fullscreen to the embed aspect ratio even with orientation set to Default.
function followDeviceOrientation() {
  if (!matchMedia("(pointer: coarse)").matches) return;
  try { screen.orientation?.unlock?.(); } catch { /* Some browsers manage rotation themselves. */ }
}
window.addEventListener("pageshow", followDeviceOrientation);
document.addEventListener("fullscreenchange", followDeviceOrientation);
async function latestIntro(slug) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch("https://studio.abartza.com/api/itch-scenes/" + encodeURIComponent(slug), {
      cache: "no-store", credentials: "omit", signal: controller.signal,
    });
    if (!response.ok) return;
    const listing = await response.json();
    if (listing?.slug === slug && listing.loadingClipUrl)
      return youtubeEmbed(listing.loadingClipUrl)?.href;
  } catch {
    // An unavailable gallery must never block the bundled rehearsal.
  } finally {
    clearTimeout(timer);
  }
}
function playIntro(clip, begin) {
  const url = new URL(clip);
  for (const [key, value] of Object.entries({
    enablejsapi: "1", origin: location.origin, autoplay: "1", playsinline: "1",
    controls: "0", disablekb: "1", rel: "0", fs: "0", mute: "0", loop: "0",
  })) url.searchParams.set(key, value);
  const video = document.createElement("iframe");
  video.style.cssText = "position:absolute;inset:0;z-index:2;background:black";
  video.title = "Opening video";
  video.allow = "autoplay; encrypted-media";
  video.referrerPolicy = "strict-origin-when-cross-origin";
  video.src = url.href;
  const skip = document.createElement("button");
  skip.id = "skip-intro";
  skip.disabled = true;
  const reveal = setTimeout(() => { skip.disabled = false; }, 5000);
  skip.textContent = ({ es: "Omitir vídeo", he: "דלג על הסרטון", de: "Video überspringen" })[language().split("-")[0]] || "Skip Video";
  $("start").after(skip);
  $("status").textContent = "Loading opening video…";
  const send = message => video.contentWindow?.postMessage(JSON.stringify(message), url.origin);
  const start = Number(url.searchParams.get("start"));
  let duration = 0, previous = 0, finishing = false;
  const timeout = setTimeout(finish, 20000);
  function finish(fade = false) {
    if (finishing) return;
    finishing = true;
    clearTimeout(reveal);
    clearTimeout(timeout);
    window.removeEventListener("message", receive);
    skip.disabled = true;
    function done() {
      video.remove();
      skip.remove();
      begin();
    }
    if (!fade || matchMedia("(prefers-reduced-motion: reduce)").matches) return done();
    send({event: "command", func: "mute", args: []});
    send({event: "command", func: "pauseVideo", args: []});
    video.style.pointerEvents = "none";
    video.style.transition = "opacity 350ms ease-out";
    video.style.opacity = "0";
    setTimeout(done, 350);
  }
  function receive(event) {
    if (event.origin !== url.origin || event.source !== video.contentWindow) return;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    const state = data?.event === "onStateChange" ? data.info : data?.info?.playerState;
    if (data?.event === "onError") return finish();
    if (state === 0) return finish(true);
    // Shorts can wrap directly into buffering at zero without sending ENDED.
    // YouTube sometimes rounds duration up to the next whole second.
    const time = data?.info?.currentTime;
    if (Number.isFinite(data?.info?.duration) && data.info.duration > 0)
      duration = data.info.duration;
    if (Number.isFinite(time)) {
      const span = duration - start;
      const edge = Math.min(1.5, span / 3);
      if (span > 0 && previous >= duration - edge && time <= start + edge)
        return finish(true);
      previous = time;
    }
    if (state === 1 || state === 2 || data?.event === "onAutoplayBlocked") {
      clearTimeout(timeout);
      $("status").textContent = state === 1 ? "" : "Press play or skip the video.";
    }
  }
  video.onload = () => {
    send({ event: "listening", id: "loading-clip" });
    for (const name of ["onStateChange", "onError", "onAutoplayBlocked"])
      send({ event: "command", func: "addEventListener", args: [name] });
  };
  skip.onclick = video.onerror = () => finish();
  window.addEventListener("message", receive);
  $("stage").append(video);
  return () => finish();
}
const slug = document.querySelector('meta[name="stagecue-gallery-slug"]')?.content;
const title = document.querySelector("h1")?.textContent || document.title;
const cover = getComputedStyle($("stage")).backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
let intro = slug && latestIntro(slug);
let firstShot, launch, stageTimer, retried = false;
function refreshLoading() {
  if (!launch?.screen) return;
  launch.screen.update({
    speech: launch.speechReady ? 1 : 0,
    scene: launch.shotReady ? 1 : stageReady ? 0.9 : engineLoaded ? 0.8 : engineProgress * 0.75,
    installed: launch.shotReady,
    downloading: !launch.shotReady && !stageReady && !engineLoaded && engineProgress < 0.85,
    ready: launch.shotReady && launch.speechReady,
    opening: launch.shotReady && launch.speechReady && !stageFailed,
  });
}
let engineLoaded = false, engineProgress = 0;
$("start").onclick = async () => {
  followDeviceOrientation();
  $("start").hidden = $("more").hidden = true;
  if (edition) edition.disabled = true;
  document.body.classList.add("playing");
  index = -1;
  showingStill = false;
  resizeStage();
  launch = {shotReady:false, speechReady:false};
  function uncover() {
    if (!launch || launch.screen) return;
    launch.screen = loadingScreen(language(), title, cover);
    refreshLoading();
  }
  const speech = warmSpeech().then(current => {
    launch.speechReady = true;
    refreshLoading();
    return current;
  });
  const shot = new Promise(resolve => {
    if (stage.textOnly || pictureFor(turns[0])) return resolve();
    firstShot = resolve;
    waitingForShot = true;
    ensureFrame();
    prepareShot();
  }).then(() => {
    launch.shotReady = true;
    refreshLoading();
  });
  const ready = Promise.all([speech, shot]);
  const clip = await Promise.race([intro, ready.then(() => null)]);
  intro = null;
  const finish = clip && !(launch.shotReady && launch.speechReady) ? playIntro(clip, uncover) : null;
  if (!finish) uncover();
  const [prepared] = await ready;
  finish?.();
  if (prepared && !(stageFailed && waitingForShot)) await enable(prepared);
  launch.screen?.close();
  launch = null;
  if (stageFailed && waitingForShot) { stopMic(); return prepareShot(); }
  index = 0;
  paint(!pictureFor(turns[0]));
};
function resizeStage() {
  if (!frame || !mobile) return;
  const host = $("stage").getBoundingClientRect();
  if (!host.height || !host.width) return;
  const width = Math.min(host.width, host.height * 16/9);
  const scale = Math.min(1, 480 / (width * devicePixelRatio));
  frame.style.width = width * scale + "px";
  frame.style.height = width * scale * 9/16 + "px";
  frame.style.transform = "translate(-50%,-50%) scale("+1/scale+")";
}
new ResizeObserver(resizeStage).observe($("stage"));
window.visualViewport?.addEventListener("resize", resizeStage);
function watchStage() {
  clearTimeout(stageTimer);
  // A large embedded stage can still be mounting when the online timeout
  // expires. Restarting it then doubles the graphics and memory workload.
  stageTimer = setTimeout(stageUnavailable, offline ? 180000 : 60000);
}
function stageUnavailable() {
  clearTimeout(stageTimer);
  if (!retried) {
    retried = true;
    frame.remove();
    frame = null;
    stageReady = false;
    engineLoaded = false;
    engineProgress = 0;
    launch?.screen?.update({retrying:true});
    ensureFrame();
    return;
  }
  stageFailed = true;
  if (waitingForShot) prepareShot();
}
function ensureFrame() {
  if (frame) return;
  frame = document.createElement("iframe");
  watchStage();
  frame.title = document.title;
  if (offline) frame.srcdoc = offline.stage;
  else frame.src = "stage.html";
  frame.style.opacity = "0";
  $("stage").prepend(frame);
  resizeStage();
}
function pictureFor(cue) {
  const code = stage.handlers[cue.event] || "";
  return !stage.livePictures && code.match(/UI\.story\.stage\.picture\.image\s*=\s*"([^"]+)"/);
}
function showPicture(image) {
  const path = "game/resources/" + image;
  $("stage").style.backgroundImage = 'url("' + (offline ? offline.url(path) : path) + '")';
}
function presentStage(cue, shotPrepared) {
  if (stage.textOnly) return;
  const picture = pictureFor(cue);
  showingStill = !!picture;
  $("stage").classList.toggle("illustrated-cue", showingStill);
  if (showingStill) {
    showPicture(picture[1]);
    if (frame) frame.style.opacity = "0";
  } else {
    $("stage").style.removeProperty("background-image");
    ensureFrame();
    if (stageReady) frame.style.opacity = "1";
  }
  if (stageReady && !shotPrepared) frame.contentWindow.postMessage(cue.event,stageOrigin);
}
window.addEventListener("message", (e) => {
  if ((!offline && e.origin !== location.origin) || e.source !== frame?.contentWindow) return;
  if (e.data === "engine-loaded") {
    engineLoaded = true;
    refreshLoading();
    watchStage();
  } else if (e.data?.type === "stage-progress") {
    engineProgress = e.data.fraction;
    refreshLoading();
    watchStage();
  } else if (e.data === "stage-ready") {
    clearTimeout(stageTimer);
    stageReady = true;
    if (waitingForShot) prepareShot();
  } else if (waitingForShot && e.data?.type === "shot-ready" && e.data.event === turns[index + 1].event) {
    clearTimeout(stageTimer);
    waitingForShot = false;
    if (firstShot) { firstShot(); firstShot = null; return; }
    index++;
    paint(true);
  } else if (e.data === "stage-unavailable") {
    stageUnavailable();
  }
});
window.addEventListener("pagehide", stopMic);
async function loadSheet() {
  const sheet = edition?.value || "turns.json";
  $("start").disabled = true;
  $("start").textContent = "Play";
  try {
    const response = await readAsset(sheet);
    if (!response.ok) throw Error("Cue sheet unavailable");
    const data = await response.json();
    if (edition && edition.value !== sheet) return;
    stage ??= await (await readAsset("stage.json")).json();
    if (edition && edition.value !== sheet) return;
    turns = data;
    if (provider) stopMic();
    void warmSpeech();
    if (!stage.textOnly && turns.some(cue => !pictureFor(cue))) ensureFrame();
    cast = [...new Set(turns.filter(c=>c.audio).map(c=>c.actor))];
    // Cast dialogue takes the primary color, then narration.
    const narrators = turns.filter(c=>c.audio && ["Announcer","קריינית"].includes(c.actor)).map(c=>c.actor);
    cast = [...cast.filter(a=>!narrators.includes(a)), ...new Set(narrators)];
    $("start").disabled = false;
    $("line").dir = language() === "he-IL" ? "rtl" : "auto";
    $("status").textContent = turns.length + " cues";
  } catch {
    $("status").textContent = "The script could not load. Refresh to try again.";
  }
}
edition?.addEventListener("change", loadSheet);
export const sheetReady = loadSheet();
