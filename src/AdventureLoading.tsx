import { useEffect, useRef, useState } from "react";
import { Mic, Star, X } from "lucide-react";
import { previewMicrophone, releasePreview } from "./microphone";
import { language, tr } from "./language";
import { VoiceChallenges } from "./voiceChallenges";
import "./adventureLoading.css";

export interface LoadingState {
  reset?: boolean;
  title?: string;
  art?: string;
  scene?: number;
  speech?: number;
  remaining?: number;
  downloading?: boolean;
  runtime?: boolean;
  installed?: boolean;
  ready?: boolean;
  retrying?: boolean;
  opening?: boolean;
}
export type LoadingUpdate = (state: LoadingState | null) => void;

function VoiceStars({ ready }: { ready: boolean }) {
  const [mode, setMode] = useState<"idle" | "asking" | "live" | "off">("idle");
  const [game] = useState(() => new VoiceChallenges());
  const [, refresh] = useState("");
  const stars = game.count % 3 || (game.celebrating ? 3 : 0);
  const bar = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const context = useRef<AudioContext | undefined>(undefined);
  useEffect(
    () => () => {
      alive.current = false;
      void context.current?.close();
      releasePreview();
    },
    [],
  );
  async function listen() {
    setMode("asking");
    try {
      const ctx = (context.current = new AudioContext());
      const [stream] = await Promise.all([previewMicrophone(), ctx.resume()]);
      if (!alive.current) return;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let previous = performance.now(),
        volume = 0,
        last = "",
        reported = 0;
      setMode("live");
      function frame(now: number) {
        if (!alive.current) return;
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(
          samples.reduce((v, x) => v + x * x, 0) / samples.length,
        );
        game.sample(rms, now - previous);
        previous = now;
        volume = Math.max(game.level(rms), volume * 0.82);
        meter.current?.style.setProperty("--voice", String(volume));
        if (now - reported > 120) {
          bar.current?.setAttribute(
            "aria-valuenow",
            String(Math.round(volume * 100)),
          );
          reported = now;
        }
        const key = [game.index, game.count, game.celebrating, game.hint].join(
          "-",
        );
        if (last !== key) {
          last = key;
          refresh(key);
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    } catch {
      if (!alive.current) return;
      releasePreview();
      if (alive.current) setMode("off");
    }
  }
  if (ready && mode === "idle") return null;
  return (
    <div className="voice-stars" data-mode={mode} ref={meter}>
      <div className="voice-row">
        <div className="voice-sky" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <Star key={i} className={stars > i ? "lit" : ""} />
          ))}
        </div>
        {mode === "live" && (
          <output className="star-score" aria-live="polite">
            {tr("{n} points").replace("{n}", String(game.count * 10))}
          </output>
        )}
      </div>
      {mode === "idle" ? (
        <>
          <p>{tr("How many stars can your voice light up?")}</p>
          <button onClick={listen}>
            <Mic size={18} />
            {tr("Try the mic")}
          </button>
        </>
      ) : mode === "live" ? (
        <>
          <p role="status">
            {game.celebrating ? (
              <span key={game.count} className="star-praise">
                {tr(game.task.praise)} <bdi>+10</bdi>
              </span>
            ) : (
              tr(game.task.prompt)
            )}
          </p>
          <div className="voice-gauge">
            <Mic size={19} aria-hidden="true" />
            <div
              className="voice-meter"
              ref={bar}
              dir="ltr"
              role="meter"
              aria-label={tr("Voice volume")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
            >
              <div
                className="voice-target"
                style={{
                  left: game.level(game.target.min) * 100 + "%",
                  right: (1 - game.level(game.target.max)) * 100 + "%",
                }}
              />
              <div className="voice-fill" />
            </div>
          </div>
          <small>
            {game.hint
              ? tr(game.hint)
              : game.celebrating
                ? tr("Star earned!")
                : tr("Aim for the glowing zone.")}
          </small>
        </>
      ) : (
        <p role="status">
          {tr(
            mode === "asking"
              ? "Opening microphone…"
              : "You can try the mic again when the adventure starts.",
          )}
        </p>
      )}
    </div>
  );
}

export function AdventureLoading({
  data,
  covered,
  update,
}: {
  data: LoadingState;
  covered: boolean;
  update: LoadingUpdate;
}) {
  const [slow, setSlow] = useState(false);
  const [offer, setOffer] = useState(false);
  const [fraction, setFraction] = useState(0);
  const [engine, setEngine] = useState<
    "loading" | "retry" | "ready" | "fallback"
  >();
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.data?.type === "stagecue-runtime") {
        setEngine(event.data.state);
        setFraction((previous) => Math.max(previous, event.data.fraction || 0));
      }
    }
    navigator.serviceWorker?.addEventListener("message", receive);
    return () =>
      navigator.serviceWorker?.removeEventListener("message", receive);
  }, []);
  useEffect(() => {
    if (covered) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [covered]);
  const pending =
    data.downloading ||
    (data.remaining ?? 0) > 3_000_000 ||
    (data.speech ?? 1) < 0.85 ||
    (data.runtime &&
      fraction < 0.85 &&
      (engine === "loading" || engine === "retry"));
  useEffect(() => {
    if (
      slow &&
      pending &&
      !data.ready &&
      !covered &&
      navigator.mediaDevices &&
      data.title
    )
      setOffer(true);
  }, [slow, pending, data.ready, covered, data.title]);
  useEffect(() => {
    if (!data.retrying) return;
    const timer = setTimeout(() => update({ retrying: false }), 3500);
    return () => clearTimeout(timer);
  }, [data.retrying, update]);
  const progress =
    0.04 +
    0.27 * (data.scene ?? 0) +
    0.22 * (data.speech ?? 0) +
    (data.installed ? 0.1 : 0) +
    ((data.title && !data.runtime) || engine === "ready" || data.ready
      ? 0.24
      : 0.24 * fraction) +
    (data.ready ? 0.1 : 0);
  const status = data.opening
    ? "Opening microphone…"
    : data.retrying || engine === "retry"
      ? "Reconnecting…"
      : "Preparing adventure...";
  return (
    <section
      className="adventure-loading"
      aria-label={tr("Preparing adventure...")}
      inert={covered}
    >
      <a
        className="adventure-exit"
        href={"https://stagecue.abartza.com/scenes?lang=" + language}
        aria-label={tr("Home")}
      >
        <X />
      </a>
      <div className="adventure-content">
        {data.art && (
          <img
            src={data.art}
            alt=""
            onError={(ev) => {
              ev.currentTarget.hidden = true;
            }}
          />
        )}
        {data.title && <h1 dir="auto">{data.title}</h1>}
        <div
          className="adventure-track"
          role="progressbar"
          aria-label={tr("Preparing adventure...")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <div style={{ width: progress * 100 + "%" }}>
            <Star size={20} fill="currentColor" />
          </div>
        </div>
        <div className="adventure-status" role="status">
          {tr(status)}
        </div>
        {offer && <VoiceStars ready={!!data.ready} />}
      </div>
    </section>
  );
}
