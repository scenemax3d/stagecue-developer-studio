import { OnDeviceRecognition as Recognizer } from "../../src/onDeviceRecognition";
import { openMicrophone, microphoneId, selectMicrophone } from "../../src/microphone";

const stop = stream => stream.getTracks().forEach(track => track.stop());
const report = (type, detail) => window.dispatchEvent(new CustomEvent(type, {detail}));

// Some USB cameras open successfully but supply only zero samples. Probe the
// actual processed stream, keeping it open for recognition if it has a signal.
async function hasSignal(stream, signal) {
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    const meter = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(meter);
    const samples = new Float32Array(meter.fftSize);
    for (let i = 0; i < 18; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      signal?.throwIfAborted();
      meter.getFloatTimeDomainData(samples);
      if (samples.some(x => x !== 0)) return true;
    }
    return false;
  } finally {
    await ctx.close();
  }
}

export async function inputs() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(d => d.kind === "audioinput" && d.deviceId &&
    !["default", "communications"].includes(d.deviceId));
}

export { microphoneId, selectMicrophone };

export async function acquire(signal) {
  // A local HTML file keeps the device in the persistent top document.
  // The disposable role and meter frames only own their cloned tracks.
  if (globalThis.stagecueFile?.microphone && window !== window.top) {
    const stream = await window.stagecueFile.microphone();
    if (signal?.aborted) stop(stream);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", () => stop(stream), {once:true});
    return stream;
  }
  async function open(id) {
    signal?.throwIfAborted();
    const stream = await openMicrophone(id);
    if (signal?.aborted) stop(stream);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", () => stop(stream), {once:true});
    return stream;
  }
  const saved = microphoneId();
  if (saved) {
    if ((await inputs()).some(d => d.deviceId === saved)) return open(saved);
    selectMicrophone("");
  }
  let primary;
  try {
    primary = await open("");
  } catch (error) {
    signal?.throwIfAborted();
    if (/denied/i.test(error.message)) throw error;
    for (const device of await inputs()) {
      try { return await open(device.deviceId); } catch { signal?.throwIfAborted(); }
    }
    throw error;
  }
  try {
    const group = primary.getAudioTracks()[0].getSettings().groupId;
    const others = (await inputs()).filter(d => !group || d.groupId !== group);
    if (!others.length || await hasSignal(primary, signal)) return primary;
    for (const device of others) {
      let candidate;
      try {
        candidate = await open(device.deviceId);
        if (await hasSignal(candidate, signal)) {
          stop(primary);
          return candidate;
        }
      } catch { signal?.throwIfAborted(); }
      if (candidate) stop(candidate);
    }
    return primary;
  } catch (error) {
    stop(primary);
    throw error;
  }
}

export class OnDeviceRecognition extends Recognizer {
  constructor(hooks, config) {
    super({...hooks, level: value => report("input-level", value)}, config, acquire);
  }
  async start() {
    await super.start();
    report("input-name", this.inputName);
  }
  stop() {
    super.stop();
    report("input-name", "");
  }
}
