import { installed } from "./localhost";

const deviceKey = "stagecue.microphone";
export const microphoneId = () => localStorage.getItem(deviceKey) || "";
export function subscribeMicrophone(notify: () => void) {
  window.addEventListener(deviceKey, notify);
  window.addEventListener("storage", notify);
  return () => { window.removeEventListener(deviceKey, notify); window.removeEventListener("storage", notify); };
}
export function selectMicrophone(id: string) {
  if (id) localStorage.setItem(deviceKey, id);
  else localStorage.removeItem(deviceKey);
  window.dispatchEvent(new Event(deviceKey));
}
export function inputThreshold(scriptThreshold: number) {
  return localStorage.getItem("stagecue.quietMic") === "1"
    ? Math.min(scriptThreshold, 0.003)
    : scriptThreshold;
}
export function microphonePermissionMessage() {
  if (/Android/i.test(navigator.userAgent))
    return "Microphone access denied. Allow the microphone for this site in your browser settings. In Android Settings, open Apps, choose your browser, then Permissions and Microphone. Allow access and retry.";
  if (installed)
    return "Microphone permission denied. Allow microphone access for Stagecue and enable desktop app access in Windows microphone privacy settings.";
  return "Microphone access denied. Allow microphone access for this site in your browser settings and for your browser in device settings, then retry.";
}
// Transfer the optional voice check to recognition without a second request.
let preview: Promise<MediaStream> | undefined;
export function previewMicrophone() {
  return preview ??= openMicrophone();
}
export function releasePreview() {
  const pending = preview;
  preview = undefined;
  void pending?.then(stream => stream.getTracks().forEach(t => t.stop()), () => {});
}
export async function adventureMicrophone() {
  const pending = preview;
  preview = undefined;
  if (pending) {
    const stream = await pending;
    if (stream.active) return stream;
  }
  return openMicrophone();
}
export async function openMicrophone(id = import.meta.env?.MODE === "itch" ? "" : microphoneId()) {
  if (!navigator.mediaDevices?.getUserMedia) throw Error("The microphone list is unavailable.");
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(id ? { deviceId: { exact: id } } : {}),
        channelCount: 1,
        // Chrome on Android switches the volume keys to call volume with
        // echo cancellation enabled. Dialogue uses the media stream.
        echoCancellation: !/Android/i.test(navigator.userAgent),
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (e) {
    if (e instanceof DOMException) {
      if (e.name === "OverconstrainedError" || e.name === "NotFoundError")
        throw Error(
          "Microphone unavailable. Choose a connected microphone or System default.",
        );
      if (e.name === "NotAllowedError")
        throw Error(microphonePermissionMessage());
      if (e.name === "NotReadableError")
        throw Error(
          "Windows could not open the microphone. Check its connection or select another input.",
        );
    }
    throw e;
  }
}
