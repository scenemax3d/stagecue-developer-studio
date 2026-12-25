import { developer } from "./localhost";
import {OnDeviceRecognition} from "./onDeviceRecognition";
import {openMicrophone,inputThreshold,microphonePermissionMessage} from "./microphone";
import {hosted, installed, localAsr} from "./localhost";
import type { Hyp } from "./engine";
import type { Show } from "./model";
export const multilingualEdition = developer || hosted || import.meta.env.VITE_STAGECUE_EDITION === "multilingual";
export type Config = Pick<Show["recognition"], "vadThreshold" | "endpointSilenceMs"> & { language: string };
export type DownloadProgress = {loaded:number; total:number};
export type Hooks = {
  download?: (progress?:DownloadProgress) => void;
  result: (h: Hyp, epoch: number) => void;
  error: (s: string, retryable?: boolean) => void;
  epoch: () => number;
  gate: () => boolean;
  expectsContinuation: (text: string) => boolean;
  cuePhrases?: () => string[];
  spokenWordCount?: () => number;
  midLongLine?: () => boolean;
  level: (v: number) => void;
  voiced?: (epoch: number, now: number) => void;
  preparing?: () => void;
  browserListening?: (ready: boolean) => void;
  transcribing?: () => void;
  checking?: (epoch: number, id: string) => void;
  toneAudible?: () => boolean;
};
export class RecognitionConnectionError extends Error {}
export interface RecognitionProvider {
  readonly inputName?:string;
  prepare?(): Promise<void>;
  start(): Promise<void>;
  stop(): void;
  reset(): void;
}
export class MockRecognitionProvider implements RecognitionProvider {
  constructor(private h: Hooks) {}
  async start() {}
  stop() {}
  reset() {}
  simulate(text: string) {
    const id = crypto.randomUUID(),
      ep = this.h.epoch(),
      at = performance.now();
    this.h.result(
      { id, text: text.split(" ").slice(0, -1).join(" "), final: false, at },
      ep,
    );
    this.h.result({ id, text, final: true, at: performance.now() }, ep);
  }
}
export class BrowserSpeechRecognitionProvider implements RecognitionProvider {
  get inputName() { return "browser microphone"; }
  rec: any;
  private finishStartup?: () => void;
  active = false;
  constructor(
    private h: Hooks,
    private cfg: Config,
    private requireLocal = false,
  ) {}
  async start() {
    const w = window as any;
    const R = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (this.requireLocal && (!R || !("processLocally" in R.prototype)))
      throw Error("No on-device speech model is available for this language in this browser. Choose Browser speech or advance cues manually.");
    if (!R)
      throw Error(
        hosted ? "Browser speech recognition is unavailable. Choose Stagecue speech recognition or Simulator." : multilingualEdition ? "Browser speech recognition is unavailable. Choose Local speech recognition or Simulator." : "Browser speech recognition is unavailable. Choose Local Hebrew ASR or Simulator.",
      );
    this.active = true;
    const started = new Promise<void>(resolve => { this.finishStartup = resolve; });
    const begin = () => {
      if (!this.active) return;
      const rec = (this.rec = new R()),
        session = crypto.randomUUID(),
        ep = this.h.epoch();
      rec.lang = this.cfg.language;
      if (this.requireLocal) rec.processLocally = true;
      rec.continuous = true;
      rec.interimResults = true;
      rec.onstart = () => {
        if (!this.active || rec !== this.rec) return;
        this.h.browserListening?.(true);
        this.finishStartup?.();
        this.finishStartup = undefined;
      };
      rec.onresult = (event: any) => {
        if (rec !== this.rec || this.h.gate()) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          this.h.result(
            {
              id: session + "-" + i,
              text: result[0].transcript,
              final: result.isFinal,
              at: performance.now(),
            },
            ep,
          );
        }
      };
      rec.onerror = (e: any) => {
        if (
          rec === this.rec &&
          this.active &&
          !["no-speech", "aborted"].includes(e.error)
        ) {
          this.active = false;
          this.h.error(e.error === "not-allowed" ? microphonePermissionMessage() : "Browser microphone: " + e.error, e.error === "network");
        }
      };
      rec.onend = () => {
        if (this.active && rec === this.rec) {
          this.h.browserListening?.(false);
          begin();
        }
      };
      rec.start();
    };
    begin();
    await started;
  }
  reset() {
    this.h.browserListening?.(false);
    this.rec?.abort();
  }
  stop() {
    this.active = false;
    this.finishStartup?.();
    this.finishStartup = undefined;
    this.rec?.abort();
    this.rec = null;
  }
}
export class LocalHebrewASRProvider implements RecognitionProvider {
  private ws?: WebSocket;
  private ctx?: AudioContext;
  get inputName(){return this.stream?.getAudioTracks()[0]?.label || "";}
  private stream?: MediaStream;
  private node?: AudioWorkletNode;
  private stopped = false;
  private resetCapture = () => {};
  constructor(
    private h: Hooks,
    private cfg: Config,
  ) {}
  async start() {
    const stream = await openMicrophone();
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.h.preparing?.();
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    track.onended = () => {if (!this.stopped) this.h.error("Microphone disconnected. Choose a microphone in General settings, then retry this cue.");};
    let streaming = false;
    const ws = (this.ws = new WebSocket(localAsr));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new RecognitionConnectionError(hosted ? "Speech recognition took too long to connect. Try starting rehearsal again." : "Local ASR connection timed out.")),
        hosted ? 15000 : 8000,
      );
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: "start",
            language: this.cfg.language,
            sampleRate: 16000,
            wordFeedback: true,
          }),
        );
      ws.onmessage = (e) => {
        const ready = JSON.parse(e.data);
        if (ready.type === "error") {
          clearTimeout(timer);
          reject(Error(ready.message));
        } else if (ready.type === "ready") {
          streaming = ready.streaming === true;
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = ws.onclose = () => {
        clearTimeout(timer);
        reject(
          new RecognitionConnectionError(
            hosted ? "Speech recognition could not connect. Try again in a moment." : "Local ASR is offline. Start the service or choose another input.",
          ),
        );
      };
    });
    if (this.stopped) return;
    ws.onclose = () => {
      if (!this.stopped)
        this.h.error(
          "Speech recognition disconnected.", true,
        );
    };
    const ctx = (this.ctx = new AudioContext({ sampleRate: 16000 }));
    await ctx.resume();
    if (this.stopped) return;
    const vadThreshold=inputThreshold(this.cfg.vadThreshold);
    await ctx.audioWorklet.addModule("/capture.js");
    if (this.stopped) return;
    const node = (this.node = new AudioWorkletNode(ctx, "cue-capture"));
    ctx.createMediaStreamSource(stream).connect(node);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination);
    let pre: Float32Array[] = [];
    const calibration: number[] = [];
    let noiseFloor = 0.0005;
    let inputGain = 1;
    let utteranceThreshold = vadThreshold;
    let lastVoiced = -Infinity;
    let continuousFeedback = false;
    let quiet = 0,
      count = 0,
      ep = this.h.epoch(),
      uid = "",
      probed = false,
      probeSilenceMs = 128;
    const pending = new Map<
      string,
      {
        deadline?: ReturnType<typeof setTimeout>;
        ep: number;
        end: number;
        probe: number;
        sent: number;
        probeSent: number;
        prefix: boolean;
      }
    >();
    const send = (type: string, probe?: number) =>
      ws.send(JSON.stringify({ type, utteranceId: uid, probe }));
    const pcm = (f: Float32Array) =>
      ws.send(
        Int16Array.from(f, (x) =>
          Math.round(Math.max(-1, Math.min(1, x * inputGain)) * 32767),
        ),
      );
    const clear = () => {
      pre = [];
      quiet = 0;
      count = 0;
      uid = "";
      probed = false;
    };
    this.resetCapture = () => {
      clear();
      for (const item of pending.values()) clearTimeout(item.deadline);
      pending.clear();
      ep = this.h.epoch();
    };
    node.port.onmessage = ({ data: f }: { data: Float32Array }) => {
      if (this.stopped || ws.readyState !== 1) return;
      if (ep !== this.h.epoch() || this.h.gate()) {
        this.resetCapture();
        return;
      }
      if (ws.bufferedAmount > 512 * 1024) {
        this.h.error("The connection is too slow to send microphone audio.", true);
        return;
      }
      const level = Math.sqrt(f.reduce((a, x) => a + x * x, 0) / f.length);
      const now = performance.now();
      this.h.level(level);
      if (!uid) {
        // Keep the speaker's brief feedback tone out of the next mic pre-roll.
        if (this.h.toneAudible?.()) { pre = []; return; }
        // Estimate the room level between utterances. In a quiet room, speech
        // can be intelligible well below the fixed script threshold.
        if (multilingualEdition && calibration.length < 6 && level < vadThreshold) {
          calibration.push(level);
          pre.push(f);
          if (calibration.length === 6) noiseFloor = [...calibration].sort((a, b) => a - b)[1];
          return;
        }
        utteranceThreshold = !multilingualEdition ? vadThreshold : Math.min(vadThreshold, Math.max(0.0015, noiseFloor * 3));
        if (level < utteranceThreshold || pending.size >= 2) {
          if (level < utteranceThreshold) noiseFloor += 0.08 * (level - noiseFloor);
          pre.push(f);
          if (pre.length > 6) pre.shift();
          return;
        }
        // Bring quiet microphones into the streaming decoder's normal PCM range.
        // Use one gain for the full line, including its pre-roll.
        inputGain = multilingualEdition && streaming && level < 0.01
          ? Math.min(48, 0.035 / level) : 1;
        uid = crypto.randomUUID();
        const words = this.h.spokenWordCount?.() ?? 0;
        probeSilenceMs = words > 0 && words <= 3 ? 64 : 128;
        // Vosk emits live words while consuming PCM, including silence. Its
        // provisional FinalResult destroys decoder state and forces a replay
        // on resume. Let long lines stream until a real utterance boundary.
        continuousFeedback = streaming && /^(en|de|es)(-|$)/i.test(this.cfg.language) && words >= 8;
        pending.set(uid, {
          ep,
          end: now,
          probe: 0,
          sent: 0,
          probeSent: 0,
          prefix: false,
        });
        send("begin");
        pre.forEach(pcm);
        pre = [];
      }
      const entry = pending.get(uid)!;
      if (level >= (multilingualEdition ? utteranceThreshold * 0.65 : utteranceThreshold)) {
        entry.end = now;
        quiet = 0;
        if (probed) {
          entry.probe++;
          send("resume");
          probed = false;
        }
      } else quiet += f.length / 16;
      pcm(f);
      count++;
      const midLine = entry.prefix && this.h.midLongLine?.();
      const silenceLimit = continuousFeedback
        ? Math.max(midLine ? 960 : 0, this.cfg.endpointSilenceMs)
        : entry.prefix
        ? Math.max(1500, this.cfg.endpointSilenceMs)
        : streaming ? this.cfg.endpointSilenceMs : Math.max(800, this.cfg.endpointSilenceMs);
      // Mid-line breaths can force the decoder to replay the whole utterance.
      // Keep early checks fast near the ending and for short or unknown lines.
      if (quiet >= silenceLimit || count >= 850) {
        if (!streaming) this.h.transcribing?.();
        entry.sent = now;
        entry.deadline = setTimeout(() => this.h.error("Speech recognition did not answer the submitted line.", true), 15000);
        send("endpoint");
        this.h.checking?.(entry.ep, uid);
        clear();
      } else if (streaming && !continuousFeedback && !probed && quiet >= (midLine ? 960 : probeSilenceMs)) {
        entry.probeSent = now;
        probed = true;
        send("probe", ++entry.probe);
      }
      // The PCM frame and all recognition commands have already been sent.
      if (uid && quiet === 0 && now - lastVoiced >= 180) {
        lastVoiced = now;
        this.h.voiced?.(ep, now);
      }
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "error") {
        this.h.error(msg.message);
        return;
      }
      const p = pending.get(msg.utteranceId);
      if (!p || (msg.type === "partial" && msg.probe !== p.probe)) return;
      if (msg.type === "partial" || msg.type === "progress")
        p.prefix = this.h.expectsContinuation(msg.text);
      if (msg.type === "final") {
        clearTimeout(p.deadline);
        pending.delete(msg.utteranceId);
      }
      this.h.result(
        {
          id: msg.utteranceId,
          text: msg.text,
          at: performance.now(),
          endpoint: p.end,
          earlyProbe: msg.type === "partial",
          feedbackOnly: msg.type === "progress",
          silenceMs: (msg.type === "partial" ? p.probeSent : p.sent) - p.end,
          decodeMs: msg.decodeMs,
          final: msg.type === "final",
        },
        p.ep,
      );
    };
  }
  reset() {
    this.resetCapture();
  }
  stop() {
    this.stopped = true;
    this.resetCapture();
    if (this.node) this.node.port.onmessage = null;
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.ctx && this.ctx.state !== "closed") void this.ctx.close();
    this.ws?.close();
  }
}

export function studioRecognition(h:Hooks, cfg:Config) {
  if (developer) return new OnDeviceRecognition(h,cfg);
  if (!hosted) {
    const supported = multilingualEdition ? /^(en|de|es)(-|$)/i : /^he(-|$)/i;
    if (installed && supported.test(cfg.language)) return new OnDeviceRecognition(h,cfg);
    return new LocalHebrewASRProvider(h,cfg);
  }
  if (/^(en|de|es|he)(-|$)/i.test(cfg.language)) return new OnDeviceRecognition(h,cfg);
  return new BrowserSpeechRecognitionProvider(h,cfg,true);
}
