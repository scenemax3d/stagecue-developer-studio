import { SpeechPerformance } from "./speechPerformance";
import { watchDialogue } from "./cast";
import type { Show, Turn } from "./model";
import { Engine, spokenText, type Hyp, type Phase } from "./engine";
import {
  studioRecognition,
  type DownloadProgress,
  multilingualEdition,
  BrowserSpeechRecognitionProvider,
  MockRecognitionProvider,
  type RecognitionProvider,
  RecognitionConnectionError,
} from "./providers";
import { hosted } from "./localhost";
import { Playback, UnplayableMediaError } from "./playback";
import { broadcast } from "./scenemax";
export const names = {
  "local-hebrew-asr": multilingualEdition ? "Local speech recognition" : "Local Hebrew ASR",
  browser: "Browser speech",
  mock: "Simulator",
};
type Row = { time: string; detail: string };
export class Session {
  e: Engine;
  player: Playback;
  readonly speechPerformance = new SpeechPerformance();
  provider?: RecognitionProvider;
  mode: Show["recognition"]["provider"];
  watch = false;
  mic = false;
  download?: DownloadProgress;
  speechSetup = "";
  get inputName(){return this.provider?.inputName || "";}
  busy = false;
  level = 0;
  error = "";
  logs: Row[] = [];
  timings: {
    endpoint?: number;
    decodeMs?: number;
    silenceMs?: number;
    asr: number;
    decision: number;
    dispatch: number;
    onset?: number;
  }[] = [];
  samples: {
    text: string;
    score: number;
    current: number;
    context: number;
    reason: string;
  }[] = [];
  private entry?: { event: string; ctrl: AbortController };
  // This release includes the chart room as an auxiliary scene. Its camera
  // pictures and participant holds are already supplied by the cue actions.
  get recordedScenery() {
    if (this.show.sceneMax?.projectGuid === "stagecue-exodus-memory" && this.show.version === "6.10")
      return this.show.states.some(turn => turn.id === "opening" && turn.actions.some(a => a.type === "play_video"));

    return this.show.sceneMax?.projectGuid === "stagecue-titanic-fifth" &&
      this.show.version === "1.9" &&
      this.show.states.some(turn => turn.id === "plan" && turn.actions.some(a => a.type === "play_video"));
  }
  private enterScene(turn: Turn) {
    const event = turn.sceneEntryEvent;
    if (!event || !this.show.sceneMax || this.recordedScenery || this.entry?.event === event) return;
    this.entry?.ctrl.abort();
    const ctrl = new AbortController();
    this.entry = { event, ctrl };
    void broadcast(this.show.sceneMax, event, "", ctrl.signal)
      .then(() => { if (!ctrl.signal.aborted) this.log("SceneMax · " + event); })
      .catch((error) => {
        if (ctrl.signal.aborted) return;
        this.entry = undefined;
        this.log(String(error));
      });
  }
  syncScene() {
    this.entry?.ctrl.abort();
    this.entry = undefined;
    this.enterScene(this.e.turn);
  }
  private queued?: Hyp;
  private receive?: (h: Hyp, ep: number) => void;
  private seq = 0;
  private ctrl?: AbortController;
  private beforePause: Phase = "LISTENING";
  private listeningToneEpoch = -1;
  private pendingChecks = new Set<string>();
  private cueMicrophone() {
    if (!this.mic || this.listeningToneEpoch === this.e.epoch) return;
    this.listeningToneEpoch = this.e.epoch;
    this.player.playListeningTone();
  }
  private lineEndTimer?: ReturnType<typeof setTimeout>;
  private lineEndKey = "";
  private retryTimer?: ReturnType<typeof setTimeout>;
  private reconnectDeadline?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private retryCue = "";
  get reconnecting() { return this.retryTimer !== undefined; }
  private get checkpointKey() {
    return "stagecue.resume." + JSON.stringify([this.show.showId, this.show.version, this.show.language]);
  }
  private checkpoint(id?: string) {
    try {
      if (id) sessionStorage.setItem(this.checkpointKey, id);
      else sessionStorage.removeItem(this.checkpointKey);
      if (id && this.watch) sessionStorage.setItem(this.checkpointKey + ".watch", "1");
      else sessionStorage.removeItem(this.checkpointKey + ".watch");
    } catch { /* Rehearsal still works when storage is unavailable. */ }
  }
  private load: Promise<void>;
  constructor(
    public show: Show,
    private draw: () => void,
    restoreAfterReload = false,
  ) {
    this.mode = show.recognition.provider;
    this.e = new Engine(show);
    if (restoreAfterReload) {
      try {
        const saved = sessionStorage.getItem(this.checkpointKey);
        if (show.states.some(t => t.id === saved)) {
          this.e.id = saved!;
          this.watch = sessionStorage.getItem(this.checkpointKey + ".watch") === "1";
        }
      } catch { /* Storage is optional. */ }
    } else {
      this.checkpoint();
    }
    this.player = new Playback(show, draw, (s) => this.log(s));
    this.load = this.player.preload();
    this.load.catch((e) => this.fail(String(e)));
  }
  log(detail: string) {
    this.logs.unshift({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      detail,
    });
    this.logs = this.logs.slice(0, 80);
    this.draw();
  }
  fail(s: string, retryable = false) {
    const id = this.e.id;
    const retry = retryable && this.e.phase !== "PAUSED" && this.failures < 2;
    this.cancel();
    this.error = s;
    this.e.phase = "ERROR";
    this.e.armed = false;
    if (retry) {
      this.failures++;
      this.retryTimer = setTimeout(() => void this.start(id, true), this.failures * 1000);
    }
    this.log(s);
  }
  private cancel() {
    this.speechPerformance.reset();
    clearTimeout(this.lineEndTimer);
    this.lineEndKey = "";
    clearTimeout(this.retryTimer);
    clearTimeout(this.reconnectDeadline);
    this.retryTimer = undefined;
    this.player.stopTones();
    this.listeningToneEpoch = -1;
    this.pendingChecks.clear();
    this.entry?.ctrl.abort();
    this.entry = undefined;
    this.queued = undefined;
    this.seq++;
    this.ctrl?.abort();
    this.ctrl = undefined;
    this.player.paused = false;
    this.player.reset();
    this.provider?.stop();
    this.provider = undefined;
    this.download = undefined;
    this.speechSetup = "";
    this.busy = this.mic = false;
    this.level = 0;
  }
  stop() {
    this.checkpoint();
    this.cancel();
    this.e.stop();
    this.error = "";
    this.log("Rehearsal stopped");
  }
  dispose() {
    this.cancel();
    this.player.dispose();
  }
  async start(id = this.e.id, recovering = false, restart = false, sceneReady?: Promise<void>) {
    if (!recovering) this.failures = 0;
    this.retryCue = id;
    this.checkpoint(id);
    this.cancel();
    // Unlock audio during the Play gesture, before microphone permission and loading.
    if (!recovering) this.player.prepareCueMedia(this.watch);
    try { this.player.prepareTones(); } catch { /* Feedback audio is optional. */ }
    const seq = this.seq;
    this.e.stop();
    this.e.enter(id);
    this.e.armed = false;
    this.error = "";
    this.busy = true;
    if (!this.watch && this.mode !== "mock") this.speechSetup = "Opening microphone…";
    this.draw();
    const cfg = { ...this.show.recognition, language: this.show.language },
      h = {
        download: (progress?:DownloadProgress) => {
          if (seq !== this.seq) return;
          this.download = progress;
          this.draw();
        },
        preparing: () => {
          if (seq !== this.seq) return;
          this.speechSetup = hosted ? "Preparing on-device speech recognition…" : "Preparing speech recognition…";
          this.draw();
        },
        browserListening: (ready: boolean) => {
          if (seq !== this.seq) return;
          this.mic = ready;
          this.speechSetup = ready ? "" : "Preparing speech recognition…";
          if (ready && !this.busy && this.e.armed && this.e.phase === "LISTENING" && this.e.turn.kind === "human_line") this.cueMicrophone();
          this.draw();
        },
        epoch: () =>
          this.e.epoch +
          Number(
            !cfg.gateMicDuringPlayback &&
              this.e.phase === "WAITING_FOR_PLAYBACK",
          ),
        expectsContinuation: (text: string) => this.e.expectsContinuation(text),
        cuePhrases: () => {
          const turn = this.e.turn;
          if (!this.e.armed || turn.kind !== "human_line") return [];
          return [spokenText(turn), ...turn.alternatives.map(expectedText =>
            spokenText({ ...turn, expectedText }),
          )];
        },
        spokenWordCount: () => this.e.spokenWordCount,
        midLongLine: () => (this.e.feedback?.marks.length ?? 0) >= 8 && this.e.speechCursor < 0.8,
        toneAudible: () => this.player.toneAudible,
        checking: (ep: number, id: string) => {
          if (seq !== this.seq || ep !== this.e.epoch || !this.e.armed || this.e.turn.kind !== "human_line") return;
          this.pendingChecks.add(id);
          this.e.phase = "CANDIDATE";
          this.draw();
        },
        gate: () =>
          this.busy ||
          this.e.phase === "PAUSED" ||
          (!this.e.armed && cfg.gateMicDuringPlayback),
        voiced: (ep: number, now: number) => {
          if (seq !== this.seq || ep !== this.e.epoch || !this.e.armed || !this.speechPerformance.send) return;
          const t = this.e.turn;
          if (t.kind === "human_line" && !this.watch) this.speechPerformance.follow(t, this.show.language, -1, now);
        },
        level: (v: number) => {
          this.level = v;
          this.draw();
        },
        error: (s: string, retryable = false) => {
          if (seq === this.seq) this.fail(s, retryable);
        },
        result: (event: Hyp, ep: number) => {
          if (seq !== this.seq) return;
          if (
            !cfg.gateMicDuringPlayback &&
            this.e.phase === "WAITING_FOR_PLAYBACK" &&
            ep === this.e.epoch + 1 &&
            event.final
          ) {
            this.queued = event;
            return;
          }
          if (ep !== this.e.epoch || !this.e.armed || this.e.turn.kind !== "human_line") return;
          if (event.final) this.pendingChecks.delete(event.id);
          if (this.e.seen.has(event.id)) return;
          if (!event.text.trim()) {
            if (event.final && !this.pendingChecks.size) {
              this.e.phase = "LISTENING";
              if (!this.e.feedback?.marks.includes("heard")) this.e.retryLine(event.id);
              this.draw();
            }
            return;
          }
          const fired = this.e.accept(event, ep);
          const ending = !fired && this.e.reason === "Below cue threshold" && this.e.feedback?.marks.at(-1) === "heard";
          const key = JSON.stringify([ep, event.id, event.text]);
          if (!ending || event.final || key !== this.lineEndKey) {
            clearTimeout(this.lineEndTimer);
            this.lineEndKey = ending ? key : "";
            if (ending) {
              const repeat = () => {
                if (seq !== this.seq || ep !== this.e.epoch || !this.e.armed || this.lineEndKey !== key) return;
                this.e.retryLine(event.id);
                this.speechPerformance.reset();
                this.pendingChecks.delete(event.id);
                this.lineEndKey = "";
                this.draw();
              };
              if (event.final) repeat();
              else this.lineEndTimer = setTimeout(repeat, 1600);
            }
          }
          if (!this.watch) this.speechPerformance.follow(this.e.turn, this.show.language, this.e.speechCursor);
          if (!fired && event.final && this.e.score === 0 && !this.pendingChecks.size) {
            this.e.retryLine(event.id);
          }
          if (!fired) {
            this.e.phase = this.pendingChecks.size ? "CANDIDATE" : "LISTENING";
          }
          this.samples.unshift({
            text: event.text,
            score: this.e.score,
            current: this.e.current,
            context: this.e.context,
            reason: this.e.reason,
          });
          this.samples = this.samples.slice(0, 60);
          this.draw();
          if (fired) void this.execute(this.e.turn, false, event);
        },
      };
    this.receive = h.result;
    const p: RecognitionProvider | undefined = this.provider = this.watch ? undefined :
      this.mode === "mock"
        ? new MockRecognitionProvider(h)
        : this.mode === "browser"
          ? new BrowserSpeechRecognitionProvider(h, cfg)
          : studioRecognition(h, cfg);
    try {
      if (sceneReady) {
        const preparing = p?.prepare?.();
        // Start the decoder while SceneMax loads. start() awaits the same
        // promise and reports any error once the intro has closed.
        void preparing?.catch(() => {});
        this.speechSetup = "Preparing adventure...";
        this.draw();
        await sceneReady;
        if (seq !== this.seq) return;
        if (p && this.mode !== "mock") this.speechSetup = "Opening microphone…";
        this.draw();
      }
      if (recovering && p) {
        this.reconnectDeadline = setTimeout(() => {
          if (seq === this.seq) this.fail("Microphone reconnection timed out.", true);
        }, hosted ? 25000 : 16000);
      }
      await Promise.all([p?.start().then(() => {
        if (seq === this.seq && this.mode !== "browser") {
          this.speechSetup = "";
          this.draw();
        }
      }), this.load]);
      if (this.seq !== seq) {
        p?.stop();
        return;
      }
      clearTimeout(this.reconnectDeadline);
      if (this.mode !== "browser") {
        this.mic = !!p && this.mode !== "mock";
        this.speechSetup = "";
      }
      this.busy = false;
      this.e.armed = true;
      this.log(this.watch ? "Watch scene" : "Rehearsal started · " + names[this.mode]);
      this.auto();
    } catch (e) {
      if (this.seq === seq)
        this.fail(e instanceof Error ? e.message : String(e), e instanceof RecognitionConnectionError);
    }
  }
  simulate(text: string) {
    if (this.provider instanceof MockRecognitionProvider)
      this.provider.simulate(text);
  }
  auto(trigger?: Hyp) {
    this.checkpoint(this.e.id);
    if (this.retryCue !== this.e.id) { this.failures = 0; this.retryCue = this.e.id; }
    void this.player.prepareUpcoming(this.e.id);
    this.enterScene(this.e.turn);
    if (this.e.turn.kind === "human_line" && this.e.armed && this.e.phase === "LISTENING")
      this.cueMicrophone();
    if ((this.watch || this.e.turn.kind === "virtual_line") && this.e.fire())
      void this.execute(this.e.turn, false, trigger);
  }
  advance() {
    if (this.e.fire()) void this.execute(this.e.turn);
  }
  replay() {
    this.speechPerformance.reset();
    if (this.e.last && this.e.armed) {
      this.e.armed = false;
      this.e.epoch++;
      this.e.serial++;
      this.enterScene(this.e.last);
      void this.execute(this.e.last, true);
    }
  }
  async execute(t: Turn, replay = false, h?: Hyp) {
    this.pendingChecks.clear();
    const epoch = this.e.epoch,
      ctrl = (this.ctrl = new AbortController()),
      now = performance.now();
    const time = {
      endpoint: h?.endpoint,
      decodeMs: h?.decodeMs,
      silenceMs: h?.silenceMs,
      asr: h?.at ?? now,
      decision: now,
      dispatch: performance.now(),
      onset: undefined as number | undefined,
    };
    this.timings.push(time);
    if (this.timings.length > 100) this.timings.shift();
    this.e.phase = "WAITING_FOR_PLAYBACK";
    if (!this.show.recognition.gateMicDuringPlayback) this.provider?.reset();
    this.log(
      (replay ? "Replay " : "Cue fired · ") + t.id + " #" + this.e.serial,
    );
    try {
      const onset = () => {
        if (time.onset === undefined) {
          time.onset = performance.now();
          if (hosted && time.endpoint !== undefined) {
            performance.clearMeasures("stagecue-cue-latency");
            performance.measure("stagecue-cue-latency", {start: time.endpoint, end: time.onset});
          }
        }
        this.draw();
      };
      if (this.watch && t.kind === "human_line") {
        const voice = !multilingualEdition && /^he\b/i.test(this.show.language) ? "noa" : "windows";
        await this.player.run(watchDialogue(this.show, t, voice), ctrl.signal, onset);
      }
      await this.player.run(t.actions, ctrl.signal, onset, t.actionMode);
      if (ctrl.signal.aborted) return;
      this.speechPerformance.reset();
      if (replay) this.e.enter(this.e.id);
      else this.e.complete(epoch);
      if (this.show.recognition.gateMicDuringPlayback) this.provider?.reset();
      const queued = this.queued;
      this.queued = undefined;
      if (
        !replay &&
        queued &&
        this.e.armed &&
        this.e.turn.kind === "human_line"
      )
        this.receive?.(queued, this.e.epoch);
      if ((this.e.phase as Phase) === "FINISHED") {
        this.checkpoint();
        this.provider?.stop();
        this.mic = false;
        this.log("Adventure complete");
      } else {
        this.draw();
        // A human line can hand playback to the next virtual line.
        this.auto(!replay && time.onset === undefined ? h : undefined);
      }
    } catch (e) {
      if (!ctrl.signal.aborted) this.fail(String(e), !(e instanceof UnplayableMediaError) && !(e instanceof DOMException && e.name === "NotAllowedError"));
    }
  }
  pause() {
    this.speechPerformance.reset();
    if (this.e.phase === "PAUSED") {
      this.player.setPaused(false);
      if (this.beforePause === "WAITING_FOR_PLAYBACK") {
        this.e.phase = this.beforePause;
      } else {
        this.e.enter(this.e.id);
        this.provider?.reset();
        if (this.e.turn.kind === "human_line") this.cueMicrophone();
      }
      this.log("Resumed");
      return;
    }
    this.queued = undefined;
    this.pendingChecks.clear();
    this.beforePause = this.e.phase;
    this.player.setPaused(true);
    if (this.beforePause === "WAITING_FOR_PLAYBACK") this.e.phase = "PAUSED";
    else this.e.pause();
    this.provider?.reset();
    this.log("Paused");
  }
  jump(id: string) {
    this.speechPerformance.reset();
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.checkpoint(id);
    this.error = "";
    this.queued = undefined;
    this.pendingChecks.clear();
    this.ctrl?.abort();
    this.player.paused = false;
    this.player.reset();
    const idle = ["IDLE", "FINISHED", "ERROR"].includes(this.e.phase);
    this.e.jump(id);
    this.provider?.reset();
    if (idle) {
      this.e.phase = "IDLE";
      this.e.armed = false;
    }
    this.log("Selected " + id);
    if (!idle) this.auto();
  }
}
