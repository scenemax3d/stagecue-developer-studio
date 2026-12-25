import { installed } from "./localhost";
import { prepareSpeech } from "./speechCache";
import type { Model } from "vosk-browser/dist/model";
import { adventureMicrophone, inputThreshold } from "./microphone";
import type { Config, Hooks, RecognitionProvider } from "./providers";

const embedded = import.meta.env?.MODE === "itch";
function speechAsset(file: string) {
  const local = (globalThis as {stagecueFile?: {url(path:string):string}}).stagecueFile;
  if (local) return local.url("speech-models/v1/" + file);
  return embedded ? new URL("./speech-models/v1/" + file, import.meta.url).href : import.meta.env.BASE_URL + "speech-models/v1/" + file;
}
type Vosk = { Model: typeof Model };
declare global {
  interface Window {
    Vosk: Vosk;
  }
}
let library: Promise<Vosk> | undefined;
function loadVosk() {
  return (library ??= new Promise<Vosk>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = speechAsset(import.meta.env?.MODE === "developer" ? "vosk-local.js" : "vosk.js");
    tag.onload = () => resolve(window.Vosk);
    tag.onerror = () => {
      library = undefined;
      tag.remove();
      reject(Error("Could not load on-device speech recognition."));
    };
    document.head.append(tag);
  }));
}

interface Decoder {
  accept(samples: Float32Array): void;
  reset(): void;
  close(): void;
}

// Keep the search small without forcing a complete scripted sentence.
// Single words permit restarts, pairs give context, and [unk] lets Vosk
// reject unrelated speech. Never join the end of one reading to another.
export function mobileGrammar(phrases: string[]) {
  const readings = phrases.map(text => text.normalize("NFKD").toLowerCase()
    .replace(/\p{M}/gu, "").replace(/\u2019/g, "'"));
  if (readings.some(text => /\p{N}|(?![a-z])\p{L}/u.test(text))) return;
  const lines = readings.map(text => text.match(/[a-z]+(?:'[a-z]+)*/g) ?? []);
  if ((lines[0]?.length ?? 0) < 8) return;
  const terms = new Set(lines.flat());
  for (const words of lines) {
    for (let i = 1; i < words.length; i++) terms.add(words[i - 1] + " " + words[i]);
  }
  return JSON.stringify([...terms, "[unk]"]);
}

async function createDecoder(
  language: string,
  result: (text: string, final: boolean) => void,
  error: (message: string) => void,
  phrases: Hooks["cuePhrases"],
  signal: AbortSignal,
): Promise<Decoder> {
  if (language === "he") {
    const worker = new Worker(speechAsset("hebrew-asr-worker.mjs"), {
      type: "module",
    });
    let generation = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        signal.throwIfAborted();
        worker.onerror = (e) => reject(Error(e.message));
        worker.onmessage = ({ data }) =>
          data.type === "ready" ? resolve() : reject(Error(data.message));
        const files = (globalThis as {stagecueFile?:{blob:(url:string)=>Blob}}).stagecueFile;
        const local = files && Object.fromEntries(["encoder.int8.onnx","decoder.int8.onnx","joiner.int8.onnx","tokens.txt","asr.wasm"].map(name => [name,files.blob(speechAsset("he/"+name))]));
        worker.postMessage({ type: "load", local });
      });
    } catch (cause) {
      worker.terminate();
      throw cause;
    }
    worker.onerror = (e) => error(e.message);
    worker.onmessage = ({ data }) => {
      if (data.type === "error") error(data.message);
      else if (data.generation === generation) result(data.text, data.final);
    };
    return {
      reset() {
        worker.postMessage({ type: "reset", generation: ++generation });
      },
      accept(samples) {
        worker.postMessage({ generation, samples }, [
          samples.buffer as ArrayBuffer,
        ]);
      },
      close() {
        worker.terminate();
      },
    };
  }
  if (!["en", "de", "es"].includes(language))
    throw Error(
      "This language has no installed Stagecue speech model. Advance cues manually or choose the simulator.",
    );
  const vosk = await loadVosk();
  signal.throwIfAborted();
  const model = new vosk.Model(
    new URL(speechAsset(language + (embedded ? ".tgz" : ".tar.gz")), location.href).href,
    -1,
  );
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      model.on("load", (msg) =>
        msg.event === "load" && msg.result
          ? resolve()
          : reject(Error("Could not load the speech model.")),
      );
      model.on("error", (msg) =>
        reject(
          Error(msg.event === "error" ? msg.error : "Speech model failed."),
        ),
      );
    });
  } catch (cause) {
    model.terminate();
    throw cause;
  }
  let rec: InstanceType<Model["KaldiRecognizer"]> | undefined;
  return {
    reset() {
      rec?.remove();
      rec = undefined;
    },
    accept(samples) {
      if (!rec) {
        const grammar = phrases && mobileGrammar(phrases());
        const current = (rec = new model.KaldiRecognizer(16000, grammar));
        current.on("result", (m) => {
          if (current === rec && m.event === "result")
            result(m.result.text, true);
        });
        current.on("partialresult", (m) => {
          if (current === rec && m.event === "partialresult")
            result(m.result.partial, false);
        });
        current.on("error", (m) => {
          if (current === rec && m.event === "error") error(m.error);
        });
      }
      rec.acceptWaveformFloat(samples, 16000);
    },
    close() {
      rec?.remove();
      rec = undefined;
      model.terminate();
    },
  };
}

export class OnDeviceRecognition implements RecognitionProvider {
  private capture?: MediaStream;
  private ctx?: AudioContext;
  private node?: AudioWorkletNode;
  private decoder?: Decoder;
  private abort = new AbortController();
  private epoch = -1;
  private utterance = "";
  private previous = "";
  private lastSpeech = 0;
  private lastFinalSpeech = 0;
  private pre: Float32Array[] = [];
  get inputName() {
    return this.capture?.getAudioTracks()[0]?.label || "";
  }
  constructor(
    private h: Hooks,
    private cfg: Config,
    private acquireMicrophone = adventureMicrophone,
  ) {}
  private preparation?: Promise<void>;
  prepare() {
    return this.preparation ??= this.prepareDecoder();
  }
  private async prepareDecoder() {
    const language = this.cfg.language.split("-")[0].toLowerCase();
    if (!embedded && !installed) await prepareSpeech(language, this.h.download, this.abort.signal);
    this.abort.signal.throwIfAborted();
    this.decoder = await createDecoder(
      language,
      (text, final) => {
        if (!this.utterance || this.h.gate() || this.epoch !== this.h.epoch())
          return;
        const id = this.utterance;
        if (final) {
          if (!text && this.lastSpeech === this.lastFinalSpeech) return;
          this.lastFinalSpeech = this.lastSpeech;
          this.utterance = crypto.randomUUID();
          this.previous = "";
        } else if (!text || text === this.previous) return;
        else this.previous = text;
        this.h.result(
          {
            id,
            text,
            final,
            feedbackOnly: !final,
            at: performance.now(),
            endpoint: this.lastSpeech,
          },
          this.epoch,
        );
      },
      (message) => this.h.error(message, true),
      language === "en" && matchMedia("(pointer: coarse)").matches
        ? this.h.cuePhrases
        : undefined,
      this.abort.signal,
    );
    this.abort.signal.throwIfAborted();
  }
  async start() {
    try {
      const mic = await this.acquireMicrophone();
      if (this.abort.signal.aborted) {
        mic.getTracks().forEach((track) => track.stop());
        return;
      }
      this.capture = mic;
      mic.getAudioTracks()[0].onended = () =>
        this.h.error(
          "Microphone disconnected. Choose a microphone in General settings, then retry this cue.",
          true,
        );
      this.h.preparing?.();
      this.ctx = new AudioContext({ sampleRate: 16000 });
      // Some browsers leave resume() pending when a cross-origin navigation
      // consumes the Play gesture. Offer the existing tap-to-retry action.
      const context = this.ctx;
      const resume = context.resume();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const running = embedded ? resume : Promise.race([
        resume,
        new Promise<void>((_, reject) => {
          timeout = setTimeout(() => {
            if (context.state === "suspended")
              reject(Error("Tap Retry to allow playback for this cue."));
          }, 4000);
        }),
      ]);
      try {
        await Promise.all([running, this.prepare()]);
      } finally {
        clearTimeout(timeout);
      }
      this.abort.signal.throwIfAborted();
      await this.ctx.audioWorklet.addModule(speechAsset("capture.js"));
      this.abort.signal.throwIfAborted();
      this.node = new AudioWorkletNode(this.ctx, "cue-capture");
      this.ctx.createMediaStreamSource(mic).connect(this.node);
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      this.node.connect(mute).connect(this.ctx.destination);
      const threshold = embedded ? 0.002 : Math.min(inputThreshold(this.cfg.vadThreshold), 0.002);
      let lastVoiced = -Infinity;
      let lastMeter = -Infinity;
      this.node.port.onmessage = ({
        data: samples,
      }: {
        data: Float32Array;
      }) => {
        const ep = this.h.epoch();
        const gated = this.h.gate();
        if (gated || ep !== this.epoch) this.reset();
        if (gated || this.h.toneAudible?.()) return;
        this.epoch = ep;
        const level = Math.sqrt(
          samples.reduce((sum, x) => sum + x * x, 0) / samples.length,
        );
        const now = performance.now();
        if (now - lastMeter >= 100) {
          this.h.level(level);
          lastMeter = now;
        }
        if (level >= threshold) this.lastSpeech = now;
        if (level >= threshold && now - lastVoiced >= 180) {
          lastVoiced = now;
          this.h.voiced?.(ep, now);
        }
        // After a long silence the decoder has enough audio to finalize.
        // Keep a short pre-roll for when the actor starts speaking again.
        if (
          level < threshold &&
          (!this.utterance || now - this.lastSpeech > 3000)
        ) {
          this.pre.push(samples);
          if (this.pre.length > 6) this.pre.shift();
          return;
        }
        this.utterance ||= crypto.randomUUID();
        if (this.pre.length) {
          this.pre.forEach((frame) => this.decoder?.accept(frame));
          this.pre = [];
        }
        this.decoder?.accept(samples);
      };
    } catch (cause) {
      this.stop();
      throw cause;
    }
  }
  reset() {
    if (this.utterance || this.epoch !== -1) this.decoder?.reset();
    this.epoch = -1;
    this.utterance = this.previous = "";
    this.pre = [];
  }
  stop() {
    this.abort.abort();
    this.reset();
    this.decoder?.close();
    this.decoder = undefined;
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    this.capture?.getTracks().forEach((track) => track.stop());
    if (this.ctx && this.ctx.state !== "closed") void this.ctx.close();
  }
}
