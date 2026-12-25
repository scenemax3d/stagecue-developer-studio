import { developer } from "./localhost";
import { appleMobilePlayback, mobilePlayback, routeMedia, releaseMedia, selectedOutput } from "./audioOutput";
import type { Action, Show, Turn } from "./model";
import { mediaUrl } from "./storage";
import { youtubeEmbed } from "./youtube";
import { speakLocal } from "./speakLocal";
import { hostedSpeech, liveSpeech } from "./speech";
import { castSpeech } from "./cast";
import { spokenText } from "./engine";
import { broadcast } from "./scenemax";
type CueTimer = { label: string; total: number; remaining: number };

export interface ActionExecutor {
  run(
    actions: Action[],
    signal: AbortSignal,
    onset: () => void,
    mode?: Turn["actionMode"],
  ): Promise<void>;
}
export class UnplayableMediaError extends Error {}

export class Playback implements ActionExecutor {
  urls = new Map<string, string>();
  cache = new Map<string, HTMLMediaElement>();
  private loadingAssets = new Map<string, Promise<void>>();
  volume = mobilePlayback ? Math.min(1, Math.max(0, Number(localStorage.getItem("stagecue.volume") ?? 1))) : 1;
  muted = mobilePlayback && localStorage.getItem("stagecue.muted") === "true";
  private lastAudible = this.volume || 0.25;
  get silent() { return this.muted || this.volume === 0; }
  private mobileChannels = new Map<"audio" | "video", HTMLMediaElement[]>();
  private reserved = new Set<HTMLMediaElement>();

  prepareCueMedia(watch = false) {
    if (!mobilePlayback) return;
    for (const kind of ["audio", "video"] as const) {
      const pool = this.mobileChannels.get(kind) ?? [];
      let capacity = watch && kind === "audio" ? 1 : 0;
      for (const turn of this.show.states) {
        let count = 0;
        for (const action of turn.actions) {
          const needed = kind === "video" ? action.type === "play_video" :
            action.type === "play_audio" || action.type === "text_to_speech" ||
            (action.type === "play_video" && !!action.soundtrackAssetId);
          if (needed) count = turn.actionMode === "parallel" ? count + 1 : 1;
        }
        capacity = Math.max(capacity, count);
      }
      while (pool.length < capacity) pool.push(document.createElement(kind));
      this.mobileChannels.set(kind, pool);
      for (const media of pool) {
        if (media instanceof HTMLVideoElement) media.playsInline = true;
        // Play a short silent PCM recording during the tap, before loading the cue.
        media.muted = false;
        media.src = "data:audio/wav;base64,UklGRkQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";
        void media.play().catch(() => {});
      }
    }
  }
  private reserveChannel(source: HTMLMediaElement) {
    const kind = source instanceof HTMLVideoElement ? "video" : "audio";
    const media = this.mobileChannels.get(kind)?.find(channel => !this.reserved.has(channel));
    if (media) {
      media.src = source.src;
      this.reserved.add(media);
    }
    return media;
  }
  private toneContext?: AudioContext;
  private toneOutput?: GainNode;
  private toneEnd = 0;
  prepareTones() {
    if (!window.AudioContext) return;
    const ctx = this.toneContext ??= new AudioContext();
    if (!this.toneOutput) {
      this.toneOutput = ctx.createGain();
      this.toneOutput.connect(ctx.destination);
    }
    this.toneOutput.gain.value = this.silent ? 0 : this.volume;
    const output = ctx as AudioContext & { setSinkId?(id: string): Promise<void> };
    void output.setSinkId?.(selectedOutput()).catch(() => {});
    void ctx.resume().catch(() => {});
  }
  // Mix dialogue with the video's soundtrack without competing for iOS media playback.
  private async playVoice(url: string, signal: AbortSignal, onset: () => void, level = 1) {
    const ctx = this.toneContext!, output = this.toneOutput!;
    const response = await fetch(url, {signal});
    if (!response.ok) throw Error("Cannot load dialogue recording.");
    const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
    signal.throwIfAborted();
    const voice = ctx.createBufferSource();
    voice.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = level;
    voice.connect(gain).connect(output);
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = () => { voice.stop(); reject(signal.reason); };
        voice.onended = () => { signal.removeEventListener("abort", stop); resolve(); };
        voice.start();
        signal.addEventListener("abort", stop, {once:true});
        onset();
      });
    } finally {
      voice.disconnect();
      gain.disconnect();
    }
  }
  playListeningTone() {
    const ctx = this.toneContext;
    if (!ctx || ctx.state !== "running" || !this.toneOutput || this.silent) return;
    const start = Math.max(ctx.currentTime, this.toneEnd);
    const end = start + 0.075;
    const oscillator = ctx.createOscillator(), envelope = ctx.createGain();
    oscillator.frequency.value = 880;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(0.09, start + 0.009);
    envelope.gain.linearRampToValueAtTime(0, end);
    oscillator.connect(envelope).connect(this.toneOutput);
    oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    oscillator.start(start);
    oscillator.stop(end);
    this.toneEnd = end + 0.045;
  }
  get toneAudible() {
    return !this.silent && !!this.toneContext && this.toneContext.currentTime < this.toneEnd;
  }
  stopTones() {
    this.toneOutput?.disconnect();
    this.toneOutput = undefined;
    if (this.toneContext) void this.toneContext.close().catch(() => {});
    this.toneContext = undefined;
    this.toneEnd = 0;
  }
  toggleMute() {
    if (this.silent) this.setLevel(this.volume || this.lastAudible, false);
    else this.setLevel(this.volume, true);
  }
  private channels = new Map<HTMLMediaElement, {level: number; silent: boolean}>();
  private applyLevel(media: HTMLMediaElement, level: number, silent: boolean) {
    media.volume = level * this.volume;
    media.muted = silent || this.muted || this.volume === 0;
  }
  setLevel(volume: number, muted: boolean) {
    if (volume > 0) this.lastAudible = volume;
    this.volume = volume;
    this.muted = muted;
    if (this.toneOutput) this.toneOutput.gain.value = this.silent ? 0 : volume;
    localStorage.setItem("stagecue.volume", String(volume));
    localStorage.setItem("stagecue.muted", String(muted));
    for (const [media, channel] of this.channels) this.applyLevel(media, channel.level, channel.silent);
    this.stage?.querySelectorAll("iframe").forEach(frame => this.youtubeLevel(frame));
    this.update();
  }
  private youtubeLevel(frame: HTMLIFrameElement) {
    const command = (func: string, args: number[] = []) => frame.contentWindow?.postMessage(
      JSON.stringify({event:"command", func, args}), "https://www.youtube.com");
    command("setVolume", [Math.round(100 * this.volume)]);
    command(this.muted || !this.volume ? "mute" : "unMute");
  }
  paused = false;
  disposed = false;
  stage?: HTMLElement;
  private speech = new Map<string, HTMLAudioElement>();
  private speechLifetime = new AbortController();
  private rendering = new Map<string, Promise<HTMLAudioElement>>();
  private active = new Set<HTMLMediaElement>();
  private timers = new Set<CueTimer>();
  countdown() {
    let longest: CueTimer | undefined;
    for (const timer of this.timers) {
      if (!longest || timer.remaining > longest.remaining) longest = timer;
    }
    return longest;
  }
  private visualLifetime = new AbortController();
  private network = new AbortController();
  private pending = new Set<Promise<void>>();
  constructor(
    private show: Show,
    private update: () => void,
    private notice: (s: string) => void,
    private resolveMedia = mediaUrl,
  ) {}
  private prepareSpeech(action: Extract<Action, {type: "text_to_speech"}>) {
    const key = JSON.stringify([action.voice, action.elevenVoiceId, action.delivery, action.text, action.speed ?? 1, action.pitch ?? 0]);
    const audio = this.speech.get(key);
    if (audio && !audio.error) {
      this.speech.delete(key);
      this.speech.set(key, audio);
      return Promise.resolve(audio);
    }
    if (audio) { this.speech.delete(key); URL.revokeObjectURL(audio.src); }
    const pending = this.rendering.get(key);
    if (pending) return pending;
    const task = liveSpeech(action, this.show.language, this.speechLifetime.signal).then(audio => {
      if (this.disposed) {
        URL.revokeObjectURL(audio.src);
        this.speechLifetime.signal.throwIfAborted();
      }
      audio.preload = "auto";
      this.speech.set(key, audio);
      return audio;
    }).finally(() => this.rendering.delete(key));
    this.rendering.set(key, task);
    return task;
  }
  async prepareUpcoming(id: string) {
    if (!hostedSpeech) return;
    const visited = new Set<string>();
    let count = 0;
    let next: string | null = id;
    while (next && !visited.has(next) && visited.size < 12 && count < 2 && !this.disposed) {
      visited.add(next);
      const turn: Turn | undefined = this.show.states.find(turn => turn.id === next);
      if (!turn) return;
      for (const action of turn.actions) {
        if (action.type !== "text_to_speech" || action.assetId) continue;
        try {
          await this.prepareSpeech(castSpeech(this.show, turn, action));
        } catch {
          // The actual cue retries transient failures and displays any error.
          return;
        }
        if (++count >= 2 || this.disposed) return;
      }
      next = turn.nextStateId;
    }
  }
  async preload() {
    void this.prepareUpcoming(this.show.startStateId);
  }
  private async ensureAsset(id: string) {
    const cached = this.urls.get(id);
    if (cached) {
      this.urls.delete(id);
      this.urls.set(id, cached);
      return;
    }
    const pending = this.loadingAssets.get(id);
    if (pending) return pending;
    const a = this.show.assets.find(asset => asset.id === id);
    if (!a) return;
    const load = (async () => {
      const url = await this.resolveMedia(this.show, a);
      if (this.disposed) {
        if (url.startsWith("blob:")) URL.revokeObjectURL(url);
        return;
      }
      this.urls.set(a.id, url);
      if (a.type !== "image") {
        const m = document.createElement(a.type);
        if (m instanceof HTMLVideoElement) m.playsInline = true;
        m.preload = "none";
        m.src = url;
        this.cache.set(a.id, m);
      }
    })();
    this.loadingAssets.set(id, load);
    try { await load; } finally { this.loadingAssets.delete(id); }
  }
  reset() {
    this.timers.clear();
    this.visualLifetime.abort();
    this.network.abort();
    this.network = new AbortController();
    this.stage?.replaceChildren();
    this.stage = undefined;
    this.paused = false;
  }
  private trimMedia() {
    const visible = new Set(Array.from(this.stage?.querySelectorAll("[src]") ?? [],
      el => el.getAttribute("src")));
    for (const [id, url] of this.urls) {
      const media = this.cache.get(id);
      if ((this.urls.size <= 8 && !media?.error) || visible.has(url) || (media && this.active.has(media))) continue;
      if (media) { media.removeAttribute("src"); media.load(); }
      this.cache.delete(id);
      this.urls.delete(id);
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
    for (const [key, audio] of this.speech) {
      if (this.speech.size <= 6) break;
      if (this.active.has(audio)) continue;
      const url = audio.src;
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
      this.speech.delete(key);
    }
  }
  dispose() {
    this.disposed = true;
    for (const pool of this.mobileChannels.values()) {
      for (const media of pool) {
        media.pause();
        media.removeAttribute("src");
        media.load();
      }
    }
    this.mobileChannels.clear();
    this.speechLifetime.abort();
    this.reset();
    this.cache.forEach((m) => {
      m.pause();
      m.removeAttribute("src");
      m.load();
    });
    this.speech.forEach(m => {
      const url = m.src;
      m.pause();
      m.removeAttribute("src");
      m.load();
      URL.revokeObjectURL(url);
    });
    this.speech.clear();
    this.urls.forEach((u) => {
      if (u.startsWith("blob:")) URL.revokeObjectURL(u);
    });
    this.cache.clear();
    this.urls.clear();
  }
  setPaused(v: boolean) {
    this.paused = v;
    if (mobilePlayback && this.toneContext) {
      void (v ? this.toneContext.suspend() : this.toneContext.resume()).catch(() => {});
    }
    for (const m of this.active) {
      if (v) m.pause();
      else this.play(m);
    }
    this.stage
      ?.querySelectorAll("iframe")
      .forEach((f) =>
        f.contentWindow?.postMessage(
          JSON.stringify({
            event: "command",
            func: v ? "pauseVideo" : "playVideo",
            args: [],
          }),
          "https://www.youtube.com",
        ),
      );
  }
  private play(m: HTMLMediaElement) {
    m.play().catch((e) => {
      if (e.name !== "AbortError" && this.active.has(m))
        m.dispatchEvent(new ErrorEvent("error", {error: e}));
    });
  }
  private async wait(ms: number, signal: AbortSignal, tick?: (remaining: number) => void) {
    let last = performance.now();
    while (ms > 0 || this.paused) {
      signal.throwIfAborted();
      await new Promise((r) => setTimeout(r, Math.min(30, Math.max(5, ms))));
      const now = performance.now();
      if (!this.paused) {
        ms -= now - last;
        tick?.(ms);
      }
      last = now;
    }
    signal.throwIfAborted();
  }
  private async timedWait(ms: number, signal: AbortSignal, label: string) {
    if (!ms) return this.wait(0, signal);
    const timer = { label, total: ms, remaining: ms };
    this.timers.add(timer);
    this.update();
    try {
      await this.wait(ms, signal, remaining => {
        if (Math.ceil(remaining / 100) !== Math.ceil(timer.remaining / 100)) {
          timer.remaining = Math.max(0, remaining);
          this.update();
        }
      });
    } finally {
      this.timers.delete(timer);
      this.update();
    }
  }
  async settleNetwork() {
    await Promise.all(this.pending);
  }
  async run(
    actions: Action[],
    signal: AbortSignal,
    onset: () => void,
    mode: Turn["actionMode"] = "sequential",
  ) {
    const turn = this.show.states.find(state => state.actions === actions);
    const local = new AbortController();
    const abort = () => local.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    const token = local.signal;
    // On Android the first video/bed can acquire audio focus after narration
    // has started. Let the opening output start before speaking its first word.
    const openingVideo = mobilePlayback && !appleMobilePlayback && mode === "parallel" &&
      turn?.id === this.show.startStateId &&
      actions.find(action => action.type === "play_video" && !action.delayMs);
    let openingReady: (() => void) | undefined;
    const openingStarted = openingVideo && new Promise<void>(resolve => {
      openingReady = resolve;
      token.addEventListener("abort", () => resolve(), {once: true});
    });
    let group: HTMLElement | undefined;
    const present = (el: HTMLElement) => {
      if (!group || mode !== "parallel") {
        this.visualLifetime.abort();
        this.visualLifetime = new AbortController();
        this.stage?.replaceChildren();
        group = document.createElement("div");
        group.className = "cue-outputs";
      }
      this.stage = group;
      group.append(el);
      this.update();
    };
    const execute = async (action: Action, index: number): Promise<void> => {
      const a = turn && action.type === "text_to_speech" ? castSpeech(this.show, turn, action) : action;
      await this.timedWait("delayMs" in a ? (a.delayMs ?? 0) : 0, token, "Media delay");
      if (a.type === "wait") return this.timedWait(a.durationMs, token, "Timed wait");
      if (a.type === "emit_ws") {
        this.notice(
          "Legacy WebSocket action is disabled. Use a SceneMax broadcast action.",
        );
        return;
      }
      if (a.type === "scenemax") {
        if (!this.show.sceneMax)
          throw Error("Configure the SceneMax connection");
        const net = AbortSignal.any([signal,token,this.network.signal]);
        const task = broadcast(this.show.sceneMax, a.event, a.message, net)
          .then(() => this.notice("SceneMax broadcast sent · " + a.event))
          .catch((e) => {
            if (!net.aborted) this.notice(String(e));
          });
        this.pending.add(task);
        void task.finally(() => this.pending.delete(task));
        return;
      }
      if (a.type === "youtube") {
        if (developer) throw Error("Use a local video instead of a YouTube link.");
        const url = youtubeEmbed(a.url);
        if (!url) throw Error("Invalid YouTube link");
        url.searchParams.set("autoplay", "1");
        url.searchParams.set("enablejsapi", "1");
        url.searchParams.set("origin", location.origin);
        url.searchParams.set("playsinline", "1");
        const frame = document.createElement("iframe");
        frame.title = "YouTube clip";
        frame.allow = "autoplay; fullscreen; encrypted-media";
        frame.allowFullscreen = true;
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        url.searchParams.set("mute", "1");
        const lifetimeReady = (ev: MessageEvent) => {
          if (ev.origin !== "https://www.youtube.com" || ev.source !== frame.contentWindow) return;
          let event;
          try { event = JSON.parse(ev.data).event; } catch { return; }
          if (event === "onReady" || event === "initialDelivery") this.youtubeLevel(frame);
        };
        frame.addEventListener("load", () => frame.contentWindow?.postMessage(
          JSON.stringify({event:"listening", id:frame.id}), "https://www.youtube.com"));
        frame.src = url.href;
        present(frame);
        window.addEventListener("message", lifetimeReady, {signal:this.visualLifetime.signal});
        return;
      }
      if (a.type === "show_image") {
        await this.ensureAsset(a.assetId);
        token.throwIfAborted();
        const url = this.urls.get(a.assetId);
        if (!url) throw Error("Missing media: " + a.assetId);
        const img = new Image();
        img.alt = a.assetId;
        img.src = url;
        await img.decode();
        token.throwIfAborted();
        present(img);
        onset();
        if (a.durationMs) {
          const hide = () => {
            img.remove();
            if (this.stage === group && !group?.childElementCount) this.stage = undefined;
            this.update();
          };
          if (mode === "sequential" && index < actions.length - 1) {
            // Preserve timing between explicitly sequenced actions in this cue.
            await this.timedWait(a.durationMs, token, "Image display");
            hide();
          } else {
            // The image owns the remaining display time; the actor can continue.
            const lifetime = this.visualLifetime.signal;
            void this.wait(a.durationMs, lifetime).then(hide, () => {});
          }
        }
        return;
      }
      // Legacy scripted partner lines sometimes store their dialogue only on the turn.
      const missingRecording = (): Action | undefined => {
        if (a.type === "text_to_speech" && a.assetId) return { ...a, assetId: undefined };
        if (a.type !== "play_audio") return;
        if (!turn?.scriptedTurn || turn.kind !== "virtual_line" ||
            actions.filter(item => ["play_audio", "text_to_speech", "play_video"].includes(item.type)).length !== 1) return;
        const text = spokenText(turn);
        if (text) return { type: "text_to_speech", voice: "windows", text };
      };
      const dubId = a.type === "play_video" && a.soundtrackAssetId;
      await Promise.all([a.assetId && this.ensureAsset(a.assetId), dubId && this.ensureAsset(dubId)]);
      token.throwIfAborted();
      let original = a.assetId ? this.cache.get(a.assetId) : undefined;
      if (a.type === "play_audio" && (!original || original.error)) {
        const fallback = missingRecording();
        if (fallback) return execute(fallback, index);
      }
      if (a.type === "text_to_speech" && (!original || original.error)) {
        if (developer) return speakLocal(a, this.show.language, token);
        const key = JSON.stringify([a.voice, a.elevenVoiceId, a.delivery, a.text, a.speed ?? 1, a.pitch ?? 0]);
        original = this.speech.get(key);
        if (!original || original.error) {
          const preparing = { label: "Preparing speech", total: 0, remaining: 0 };
          this.timers.add(preparing);
          this.update();
          try {
            original = await this.prepareSpeech(a);
          } finally {
            this.timers.delete(preparing);
            this.update();
          }
          token.throwIfAborted();
        }
        await this.wait(0, token);
      }
      if (!original) throw Error("Missing media: " + a.assetId);
      if (openingStarted && a.type === "text_to_speech") {
        await openingStarted;
        await this.wait(0, token);
      }
      // Android in-app browsers can deny play() on a new element between spoken turns.
      // Use the audio context activated by the player's original Play gesture.
      const bufferedDialogue = mobilePlayback && !appleMobilePlayback &&
        (a.type === "text_to_speech" || a.type === "play_audio");
      if ((bufferedDialogue || (appleMobilePlayback && mode === "parallel" && a.type === "text_to_speech")) &&
          this.toneContext?.state === "running" && this.toneOutput) {
        return this.playVoice(original.src, token, onset, a.type === "play_audio" ? a.volume ?? 1 : 1);
      }
      const overlappingSpeech = a.type === "text_to_speech" && this.active.has(original) && original !== this.cache.get(a.assetId ?? "");
      const soundtrack = dubId ? this.cache.get(dubId) : undefined;
      if (dubId && !soundtrack) throw Error("Missing soundtrack: " + dubId);
      const reusable = this.reserveChannel(original);
      const m = reusable ?? (overlappingSpeech
        ? await liveSpeech(a, this.show.language, token)
        : a.type === "play_video" || this.active.has(original)
        ? (original.cloneNode(true) as HTMLMediaElement)
        : original);
      const dubChannel = soundtrack && this.reserveChannel(soundtrack);
      const dub = dubChannel ?? soundtrack?.cloneNode(true) as HTMLMediaElement | undefined;
      try {
        m.currentTime = 0;
        const level = a.type === "play_audio" ? (a.volume ?? 1) : 1;
        if (a.type === "play_video") present(m);
        await routeMedia(m);
        if (dub) {
          try { await routeMedia(dub); } catch (error) { releaseMedia(m); throw error; }
        }
        if (token.aborted) { releaseMedia(m); if (dub) releaseMedia(dub); token.throwIfAborted(); }
        this.channels.set(m, {level, silent:!!dub});
        this.applyLevel(m, level, !!dub);
        if (dub) {
          this.channels.set(dub, {level:1, silent:false});
          this.applyLevel(dub, 1, false);
        }
        this.active.add(m);
        try {
          await new Promise<void>((resolve, reject) => {
            let progressTimer: ReturnType<typeof setInterval> | undefined;
            const cleanup = () => {
              clearInterval(progressTimer);
              dubEvents.abort();
              if (dub) { dub.pause(); releaseMedia(dub); }
              this.channels.delete(m);
              if (dub) this.channels.delete(dub);
              this.active.delete(m);
              if (overlappingSpeech && !reusable) URL.revokeObjectURL(m.src);
              releaseMedia(m);
              m.removeEventListener("ended", ended);
              m.removeEventListener("error", error);
              m.removeEventListener("playing", onset);
              token.removeEventListener("abort", cancel);
            };
            const ended = () => {
                cleanup();
                resolve();
              },
              error = (event?: Event) => {
                const cause = event instanceof ErrorEvent ? event.error : undefined;
                const code = dub?.error?.code ?? m.error?.code;
                const permanent = code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ||
                  cause?.name === "NotSupportedError" || cause?.name === "NotAllowedError";
                const Failure = permanent ? UnplayableMediaError : Error;
                m.pause();
                cleanup();
                if (cause?.name === "NotAllowedError") {
                  reject(new Failure("Tap Retry to allow playback for this cue."));
                  return;
                }
                reject(new Failure(a.assetId ? "Cannot play " + a.assetId + ". Check its media file." : "Cannot play synthesized speech."));
              },
              cancel = () => {
                m.pause();
                cleanup();
                reject(new DOMException("Stopped", "AbortError"));
              };
            m.addEventListener("ended", ended);
            const dubEvents = new AbortController();
            if (dub) {
              const options = {signal:dubEvents.signal};
              if (a === openingVideo && openingReady)
                dub.addEventListener("playing", openingReady, {...options, once:true});
              const align = () => {
                dub.playbackRate = m.playbackRate;
                if (Math.abs(dub.currentTime - m.currentTime) > .15) dub.currentTime = m.currentTime;
              };
              m.addEventListener("playing", () => {
                align(); dub.play().catch(e => { if (!options.signal.aborted && e.name !== "AbortError") error(new ErrorEvent("error", {error: e})); });
              }, options);
              for (const event of ["pause","waiting","seeking"]) m.addEventListener(event, () => dub.pause(), options);
              for (const event of ["timeupdate","ratechange"]) m.addEventListener(event, align, options);
              dub.addEventListener("error", error, options);
            }
            if (!dub && a === openingVideo && openingReady)
              m.addEventListener("playing", openingReady, {signal:dubEvents.signal, once:true});
            m.addEventListener("error", error);
            m.addEventListener("playing", onset, { once: true });
            token.addEventListener("abort", cancel, { once: true });
            if (mobilePlayback) {
              // Mobile browsers can interrupt play() during a DOM move or omit the ended event.
              // Consult the media clock before resuming or completing an interrupted take.
              let position = -1, lastProgress = performance.now(), retried = false;
              progressTimer = setInterval(() => {
                if (this.paused || document.hidden) { lastProgress = performance.now(); return; }
                if (m.ended) { ended(); return; }
                if (m.currentTime !== position) {
                  position = m.currentTime;
                  lastProgress = performance.now();
                  retried = false;
                } else if (m.paused && !retried) {
                  retried = true;
                  this.play(m);
                } else if (performance.now() - lastProgress > 12000) {
                  error();
                }
              }, 300);
            }
            this.play(m);
          });
        } catch (error) {
          if (!token.aborted && a.assetId && original === this.cache.get(a.assetId) && m.error) {
            const fallback = missingRecording();
            if (fallback) return execute(fallback, index);
          }
          throw error;
        }
      } finally {
        if (reusable) this.reserved.delete(reusable);
        if (dubChannel) this.reserved.delete(dubChannel);
      }
    };
    try {
      if (mode === "parallel") await Promise.all(actions.map(execute));
      else for (const [index, action] of actions.entries()) await execute(action, index);
    } catch (e) {
      local.abort();
      throw e;
    } finally {
      signal.removeEventListener("abort", abort);
      if (!signal.aborted) this.trimMedia();
    }
  }
}
