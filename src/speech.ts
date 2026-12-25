import { mobilePlayback } from "./audioOutput";
import type { Action } from "./model";

export { hosted as hostedSpeech } from "./localhost";
type SpeechAction = Extract<Action, { type: "text_to_speech" }>;

async function requestSpeech(
  { text, voice, elevenVoiceId, delivery, speed, pitch }: SpeechAction,
  language: string,
  mode: "prepared" | "live",
  signal?: AbortSignal,
) {
  if (import.meta.env.MODE === "developer") throw Error("Use a device voice or attach a recording.");
  const response = await fetch(import.meta.env.BASE_URL + "api/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, elevenVoiceId, delivery, speed, pitch, language, mode }),
    signal,
  });
  if (!response.ok) {
    const detail = response.headers.get("content-type")?.startsWith("text/plain") && (await response.text()).trim();
    throw new Error(detail || `Speech service returned HTTP ${response.status}.`);
  }
  if (!/^audio\/(wav|mpeg)\b/.test(response.headers.get("content-type") ?? ""))
    throw new Error("Speech service unavailable.");
  return response;
}

export async function synthesizeSpeech(action: SpeechAction, language: string, signal?: AbortSignal) {
  return (await requestSpeech(action, language, "prepared", signal)).blob();
}

export async function liveSpeech(action: SpeechAction, language: string, signal: AbortSignal) {
  const response = await requestSpeech(action, language, "live", signal);
  const mime = "audio/mpeg";
  // Android decodes the bytes in Web Audio; iOS reuses an unlocked media element.
  if (mobilePlayback || !response.body || !response.headers.get("content-type")?.startsWith(mime) ||
      !window.MediaSource?.isTypeSupported(mime)) {
    return new Audio(URL.createObjectURL(await response.blob()));
  }
  const source = new MediaSource();
  const audio = new Audio();
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  source.addEventListener("sourceopen", async () => {
    try {
      const buffer = source.addSourceBuffer(mime);
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        await new Promise<void>((resolve, reject) => {
          function cleanup() {
            buffer.removeEventListener("updateend", finished);
            buffer.removeEventListener("error", failed);
            signal.removeEventListener("abort", failed);
          }
          function finished() { cleanup(); resolve(); }
          function failed() { cleanup(); reject(new Error("Speech stream interrupted.")); }
          buffer.addEventListener("updateend", finished);
          buffer.addEventListener("error", failed);
          signal.addEventListener("abort", failed, { once: true });
          try { buffer.appendBuffer(new Uint8Array(value)); }
          catch (error) { cleanup(); reject(error); }
        });
      }
      if (source.readyState === "open") source.endOfStream();
    } catch {
      if (source.readyState === "open" && !source.sourceBuffers[0]?.updating)
        source.endOfStream("network");
    } finally {
      stop();
      signal.removeEventListener("abort", stop);
    }
  }, { once: true });
  audio.preload = "auto";
  audio.src = URL.createObjectURL(source);
  return audio;
}
