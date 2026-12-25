import { developer } from "./localhost";
import { multilingualEdition } from "./providers";
import { appleMobilePlayback, mobilePlayback, restoreOutput } from "./audioOutput";
import { tr } from "./language";
import { galleryLanguage, language, switchLanguage, type Language, message } from "./language";
import { StageCueFiles } from "./StageCueFiles";
import { AdventureLoading, type LoadingState, type LoadingUpdate } from "./AdventureLoading";
import { SceneRemoval } from "./SceneRemoval";
import { MicrophoneControls } from "./MicrophoneControls";
import { loadScene } from "./sceneLibrary";
import { SpeechDownload } from "./SpeechDownload";
import { soloScenes } from "./scenemax";
import { hosted, rehearsalGateway } from "./localhost";
import React, { useState, useEffect, useRef, useReducer } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  Minus,
  X,
  Copy,
  ArrowUpRight,
  LibraryBig,
  Ellipsis,
  NotebookPen,
  AudioLines,
  Play,
  Pause,
  Square,
  SkipForward,
  RotateCcw,
  Maximize2,
  Mic,
  Volume2,
  VolumeX,
  ScrollText,
  ChevronDown,
  Eye,
  EyeOff,
  Activity,
  Radio,
  Check,
  ListMusic,
  Monitor,
  Keyboard,
  Clapperboard,
  SlidersHorizontal,
} from "lucide-react";
import { demo, projects, sceneOf, sceneScripts, saveScripts, openDesktopLibrary, archiveRepeatedImports } from "./storage";
import { castMember, hostedCaptionColor } from "./cast";
import { rehearsalShow, type Show } from "./model";
import {
  displayText,
  lineParts,
  type LinePart,
  type WordMark,
} from "./lineMatch";
import { spokenText } from "./engine";
import { Session, names } from "./session";
import { Editor, blankScript } from "./Editor";
import { HelpMenu } from "./HelpMenu";
import { GeneralSettings } from "./GeneralSettings";
import {
  loadBinding,
  saveBinding,
  watchGamepads,
  type ButtonBinding,
} from "./joystick";
import "./style.css";
void restoreOutput().catch(console.warn);
const pad = (n: number) => String(n).padStart(2, "0");
function MarkedLine({
  parts,
  marks,
}: {
  parts: LinePart[];
  marks?: WordMark[];
}) {
  let word = 0;
  return (
    <>
      {parts.map((p, i) => {
        if (p.kind === "direction")
          return (
            <em className="stage-direction" key={i}>
              {p.text}
            </em>
          );
        const status =
          p.kind === "optional"
            ? "optional"
            : p.kind === "word"
              ? marks?.[word++]
              : undefined;
        return status ? (
          <span
            key={i}
            className={"match-" + status}
            title={
              {
                heard: tr("Recognized"),
                unheard: tr("Missed or different"),
                pending: tr("Not heard yet"),
                optional: tr("Skipped in matching"),
              }[status]
            }
          >
            {p.text}
          </span>
        ) : (
          p.text
        );
      })}
    </>
  );
}
type WindowBridge = {
  postMessage(command: string): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: MessageEvent) => void,
  ): void;
};
const windowBridge = (
  window as Window & { chrome?: { webview?: WindowBridge } }
).chrome?.webview;
function WindowControls({ bridge }: { bridge: WindowBridge }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const changed = (e: MessageEvent) => {
      if (e.data === "window:maximized" || e.data === "window:normal")
        setMaximized(e.data === "window:maximized");
    };
    bridge.addEventListener("message", changed);
    bridge.postMessage("window:state");
    return () => bridge.removeEventListener("message", changed);
  }, [bridge]);
  const maximizeLabel = tr(maximized ? "Restore window" : "Maximize window");
  return (
    <div className="window-controls">
      <button
        aria-label={tr("Minimize window")}
        title={tr("Minimize window")}
        onClick={() => bridge.postMessage("window:minimize")}
      >
        <Minus />
      </button>
      <button
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => bridge.postMessage("window:toggle")}
      >
        {maximized ? <Copy /> : <Square />}
      </button>
      <button
        aria-label={tr("Close window")}
        title={tr("Close window")}
        onClick={() => bridge.postMessage("window:close")}
      >
        <X />
      </button>
    </div>
  );
}
function languageName(tag: string) {
  try { return new Intl.DisplayNames([tag], {type:"language"}).of(tag) ?? tag; }
  catch { return tag; }
}
function studioView() {
  if (hosted && /^#play\/[a-z0-9-]{1,96}$/.test(location.hash)) return location.hash;
  if (hosted && location.hash === "#online") return "online";
  if (location.hash === "#editor") return "editor";
  if (location.hash === "#player" || (!location.hash && new URLSearchParams(location.search).has("show"))) return "player";
  return "home";
}
// Only the player being rebuilt by a reload may recover the interrupted cue.
const initialView = studioView();
let recoverReloadedPlayer = (initialView === "player" || initialView.startsWith("#play/")) &&
  (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
function libraryScenes(scripts: Show[]) {
  const scenes = Array.from(new Map(scripts.map(sceneOf).map(scene => [scene.id, scene])).values());
  if (!hosted) {
    const addedAt = (scene: ReturnType<typeof sceneOf>) =>
      scene.added ? Date.parse(scene.added.at) : -Infinity;
    scenes.sort((a, b) => addedAt(b) - addedAt(a));
  }
  return scenes;
}

function Studio() {
  const [saveMessage,setSaveMessage] = useState<string>();
  const [list, setList] = useState(projects),
    [show, setShow] = useState(
      () =>
        list.find(
          (s) =>
            s.showId ===
            (new URLSearchParams(location.search).get("show") ||
              localStorage.getItem("stagecue.selected")),
        ) || list.find(s => s.showId === window.stagecueDefaultShowId) || list[0] || demo,
    ),
    [view, setView] = useState(studioView);
  const launchPlay = useRef(false);
  const [loading, setLoading] = useState<LoadingState | null>(null);
  const updateLoading = React.useCallback<LoadingUpdate>(patch => {
    setLoading(current => {
      if (!patch) return null;
      if (patch.reset) return {};
      return current ? {...current, ...patch} : current;
    });
  }, []);
  const [intro, setIntro] = useState<string>();
  const closeIntro = React.useCallback(() => setIntro(undefined), []);
  const [playing, setPlaying] = useState(false);
  const [menuSlot, setMenuSlot] = useState<HTMLDivElement | null>(null);
  const edit = view === "editor";
  const home = view === "home" || !list.length;
  const [manage, setManage] = useState<{ id: string; title: string; removed: boolean } | null>(null);
  const removedScenes = React.useMemo(() => libraryScenes(projects(true)), [list]);
  useEffect(() => {
    const f = () => { setSaveMessage(undefined); closeIntro(); setLoading(null); setView(studioView()); };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const [locale, setLocale] = useState(language);
  const localDate = React.useMemo(() => new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "short",
  }), [locale]);
  const scenes = React.useMemo(() => libraryScenes(list), [list]);
  const scripts = sceneScripts(show, list);
  const [preferences, setPreferences] = useState<Record<string,string>>({});
  const languageKey = "stagecue.rehearsal-language." + show.showId;
  const preferred = preferences[languageKey] ?? localStorage.getItem(languageKey);
  const tracks = [show.language, ...Object.keys(show.translations ?? {})];
  const track = !hosted && preferred && tracks.includes(preferred) ? preferred :
    tracks.find(tag => tag.split("-")[0].toLowerCase() === locale) ?? show.language;
  const rehearsal = React.useMemo(() => rehearsalShow(show, track), [show, track]);
  const [settings, setSettings] = useState(false);
  const [binding, setBinding] = useState(loadBinding);
  const change = React.useCallback((next: ButtonBinding | null) => {
    saveBinding(next);
    setBinding(next);
  }, []);
  const choose = (s: Show) => {
    const url = new URL(location.href);
    if (url.searchParams.has("show")) {
      url.searchParams.set("show", s.showId);
      history.replaceState(null, "", url);
    }
    localStorage.setItem("stagecue.selected", s.showId);
    setShow(s);
  };
  const activate = (script: Show) => {
    choose(script);
    location.hash = "player";
  };
  return (
    <>
      <header inert={!!loading} className={windowBridge ? "desktop-header" : undefined}>
        <div className="headwrap">
          {!hosted && <a className="brand" href="#home" dir="ltr" title={developer ? tr("Adventure library") : undefined}>
            <span>Stagecue <small>Developer Studio</small></span>
          </a>}
          {(!developer || !home) && <nav>
            {!developer && <a className={!hosted && view === "home" ? "selected" : ""} href={hosted ? "https://stagecue.abartza.com/scenes?lang=" + locale : "#home"}>
              <LibraryBig />{tr("Home")}
            </a>}
            {!hosted && !home && <a className={edit ? "selected" : ""} href="#editor">
              <NotebookPen />
              {tr("Edit")}
            </a>}
          </nav>}
          {view==="player" && !home && <div className="menu-transport transport" ref={setMenuSlot} />}
          {developer && !playing && <div className="portal-links">
            <a href={"https://abartza.com/?lang="+locale} target="_blank" rel="noopener noreferrer" title={tr("Opens in a new tab")}>
              {tr("Abartza portal")} <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <a href={"https://stagecue.abartza.com/?lang="+locale} target="_blank" rel="noopener noreferrer" title={tr("Opens in a new tab")}>
              {tr("Stagecue home")} <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>}
          {!developer && !playing && <HelpMenu />}
          <button
            className="settings-trigger"
            aria-label={tr("General settings")}
            title={tr("General settings")}
            onClick={() => setSettings(true)}
          >
            <SlidersHorizontal />
          </button>
          {!hosted && <span className="local">
            <i /> {tr("Local workspace")}{" "}
          </span>}
        </div>
        {windowBridge && <WindowControls bridge={windowBridge} />}
      </header>
      {settings && (
        <GeneralSettings
          locale={locale}
          changeLanguage={(value: Language) => {
            switchLanguage(value);
            setLocale(language);
          }}
          binding={binding}
          change={change}
          close={() => setSettings(false)}
        />
      )}
      {loading && <AdventureLoading data={loading} covered={!!intro} update={updateLoading} />}
      <main inert={!!loading}>
        {home ? <section className={developer ? "scene-library developer-library" : "scene-library"}>
          <div className="library-hero">
            <div className="library-intro">
              <h1>{tr("Adventure library")}</h1>
              {developer && <p className="privacy-note">Speech recognition and editing run on this device. Choose a folder or export .srs files to keep your work when browser data is cleared.</p>}
              {hosted && <p>{tr("Choose an adventure and allow microphone access when you start rehearsal. Stagecue processes your spoken lines on Abartza’s server.")}</p>}
              <StageCueFiles opened={s => { setList(projects()); activate(s); }} />
            </div>
            {developer && <div className="local-stage" aria-hidden="true"><div/><div/><div/></div>}
          </div>
          <h2>{tr("Available adventures")} <span>{scenes.length}</span></h2>
          {(!list.length || developer) && <button onClick={async () => {
            const next = blankScript(demo, true);
            try { await saveScripts([next]); } catch (error) { window.alert(String(error)); return; }
            setList(projects());
            choose(next);
            location.hash = "editor";
          }}>{tr("New adventure")}</button>}
          <div className="library-grid">
            {scenes.map(scene => {
              const members = list.filter(script => sceneOf(script).id === scene.id);
              return <div className="scene-card" key={scene.id}><button className="library-scene" onClick={() =>
                activate(members.find(script => script.showId === show.showId) ?? members[0])
              }>
                <ScrollText aria-hidden="true" />
                <strong dir="auto">{scene.title}</strong>
                <span>{tr("Scripts in adventure")} · {members.length}</span>
                <Play className="library-play" aria-hidden="true" />
                <span className="library-date">{scene.added ? <>
                  {tr(scene.added.via === "imported" ? "Imported" : "Created")} ·{" "}
                  <time dateTime={scene.added.at}>{localDate.format(new Date(scene.added.at))}</time>
                </> : tr("Date added unavailable")}</span>
              </button><button className="scene-options" aria-label={tr("Manage adventure") + " · " + scene.title}
                title={tr("Manage adventure")} onClick={() => setManage({...scene, removed:false})}><Ellipsis /></button></div>;
            })}
          </div>
          {removedScenes.length > 0 && <details className="removed-scenes">
            <summary>{tr("Removed adventures")} · {removedScenes.length}</summary>
            {removedScenes.map(scene => <button key={scene.id} onClick={() => setManage({...scene, removed:true})}>
              <span dir="auto">{scene.title}</span><Ellipsis />
            </button>)}
          </details>}
          {manage && <SceneRemoval scene={manage} removed={manage.removed} close={() => setManage(null)} changed={() => {
            const available = projects();
            setList(available);
            if (!available.some(s => s.showId === show.showId) || !list.length) {
              if (available.length) choose(available[0]);
              else localStorage.removeItem("stagecue.selected");
            }
            setManage(null);
          }} />}
        </section> : <>
        <div className="pagehead">
          {hosted && !edit ? <h1 className="web-scene-title" dir="auto">{show.translations?.[track]?.title ?? sceneOf(show).title}</h1> : <div>
            <div className="eyebrow kicker">
              <span />
              {tr("ACTOR WORKSPACE")}{" "}
            </div>
            <h1>{edit ? tr("Adventure Editor") : hosted ? tr("Rehearsal studio") : "Stagecue Developer Studio"}</h1>
            <p>
              {edit
                ? tr(
                    "Shape your adventure, record your cues, and prepare to rehearse.",
                  )
                : tr("Practice your lines with a responsive rehearsal partner.")}
            </p>
          </div>}
          {(!hosted || (!edit && scripts.length > 1)) && <div className="project-switch">
            {!hosted && <label className="project">
              <span className="eyebrow">{tr("Active adventure")}</span>
              <span className="selectwrap">
                <ScrollText />
                <select
                  aria-label={tr("Active adventure")}
                  value={sceneOf(show).id}
                  onChange={(e) =>
                    choose(list.find((s) => sceneOf(s).id === e.target.value)!)
                  }
                >
                  {scenes.map((scene) => (
                    <option key={scene.id} value={scene.id}>
                      {scene.title}
                    </option>
                  ))}
                </select>
                <ChevronDown size={15} />
              </span>
            </label>}
            {!hosted && !edit && Object.keys(show.translations ?? {}).length > 0 && (
              <label>{tr("Rehearsal language")}
                <select value={track} onChange={e => {
                  const value = e.target.value;
                  localStorage.setItem(languageKey, value);
                  setPreferences(old => ({...old, [languageKey]:value}));
                }}>
                  {[show.language, ...Object.keys(show.translations!)].map(tag =>
                    <option key={tag} value={tag}>{languageName(tag)}</option>)}
                </select>
              </label>
            )}
            {!edit && scripts.length > 1 && (
              <label>
                {tr("Active script")}{" "}
                <select
                  value={show.showId}
                  onChange={(e) =>
                    choose(scripts.find((s) => s.showId === e.target.value)!)
                  }
                >
                  {scripts.map((s) => (
                    <option key={s.showId} value={s.showId}>
                      {hosted ? Object.entries(s.translations ?? {}).find(([tag]) => tag.split("-")[0] === locale)?.[1].title ?? s.title : s.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>}
        </div>
        {edit ? (
          <Editor
            key={developer ? show.showId : JSON.stringify(show)}
            show={show}
            saveMessage={saveMessage}
            saved={(s,message) => {
              setSaveMessage(message);
              setList(projects());
              choose(s);
            }}
          />
        ) : (
          <Player
            onLoading={updateLoading} launchPlay={launchPlay} onReady={closeIntro} onPlayingChange={setPlaying} menuSlot={menuSlot} key={JSON.stringify([show, track])} show={rehearsal}
            binding={settings ? null : binding}
          />
        )}
        </>}
        <footer>
          <span>Stagecue</span>
          <span>{developer ? "Developer Studio" : tr("Rehearsal workspace")}</span>
        </footer>
      </main>
    </>
  );
}
function Player({
  onPlayingChange, onReady, launchPlay, onLoading,
  menuSlot,
  show,
  binding,
}: {
  launchPlay: React.RefObject<boolean>;
  onLoading: LoadingUpdate;
  onReady: () => void;
  onPlayingChange: (playing: boolean) => void;
  show: Show;
  menuSlot: HTMLDivElement | null;
  binding: ButtonBinding | null;
}) {
  const [, draw] = useReducer((n) => n + 1, 0),
    [s] = useState(() => {
      const session = new Session(show, draw, recoverReloadedPlayer);
      recoverReloadedPlayer = false;
      const params = new URLSearchParams(location.search);
      const cue = show.states.find((t) => t.id === params.get("cue"));
      if (cue && params.get("show") === show.showId) session.e.id = cue.id;
      return session;
    }),
    [hidden, hide] = useState(false),
    [input, setInput] = useState(""),
    [diag, setDiag] = useState(false);
  const stage = useRef<HTMLDivElement>(null),
    linePanel = useRef<HTMLDivElement>(null),
    video = useRef<HTMLDivElement>(null),
    sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const leaving = (event: PageTransitionEvent) => {
      if (event.persisted) s.stop();
    };
    window.addEventListener("pagehide", leaving);
    return () => { window.removeEventListener("pagehide", leaving); s.dispose(); };
  }, [s]);
  const e = s.e,
    t = e.turn,
    index = show.states.indexOf(t),
    active = !["IDLE", "ERROR", "FINISHED"].includes(e.phase),
    finished = e.phase === "FINISHED",
    done = finished ? show.states.length : index;
  const playing = active && e.phase !== "PAUSED";
  useEffect(() => {
    if (!playing || !mobilePlayback || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | undefined;
    let generation = 0;
    function release() {
      generation++;
      if (lock) void lock.release().catch(() => {});
      lock = undefined;
    }
    async function sync() {
      if (document.hidden) { release(); return; }
      if (lock && !lock.released) return;
      const request = ++generation;
      try {
        const acquired = await navigator.wakeLock.request("screen");
        if (request === generation) lock = acquired;
        else await acquired.release(); // Playback or visibility changed while waiting.
      } catch { /* The phone may decline a screen lock in power-saving mode. */ }
    }
    void sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      release();
    };
  }, [playing]);
  React.useLayoutEffect(() => {
    onPlayingChange(playing);
    return () => onPlayingChange(false);
  }, [playing, onPlayingChange]);
  const parts = React.useMemo(() => lineParts(t.expectedText, t.scriptedTurn), [t.expectedText, t.scriptedTurn]);
  const embed = !!show.scenePackage && !s.recordedScenery;
  const overlayCaptions = embed || ((active || finished || s.busy) && show.assets.some(asset => asset.type === "video"));
  React.useLayoutEffect(() => {
    const preview = stage.current;
    const header = menuSlot?.closest("header");
    const panel = linePanel.current;
    if ((!overlayCaptions && !(active || s.busy)) || !preview || !panel || !header) return;
    const measure = () => {
      const top = preview.getBoundingClientRect().top + window.scrollY;
      preview.style.setProperty("--preview-top", top + "px");
      if (overlayCaptions) return;
      const available = Math.floor(window.innerHeight - panel.getBoundingClientRect().top - window.scrollY - 1);
      panel.style.removeProperty("--reading-scale");
      if (available <= 0 || panel.offsetHeight <= available) return;
      // Measure the rendered dialogue, directions and actor together as wrapping changes.
      let low = 0;
      let high = 1;
      for (let i = 0; i < 10; i++) {
        const scale = (low + high) / 2;
        panel.style.setProperty("--reading-scale", String(scale));
        if (panel.offsetHeight <= available) low = scale;
        else high = scale;
      }
      panel.style.setProperty("--reading-scale", String(low || high));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(preview);
    window.addEventListener("resize", measure);
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts.removeEventListener("loadingdone", measure);
      panel.style.removeProperty("--reading-scale");
    };
  }, [overlayCaptions, active, s.busy, menuSlot, t, parts, hidden, language, e.feedback]);
  const lineColor = React.useMemo(() => (!hosted && castMember(show, t)?.captionColor) || hostedCaptionColor(show, t), [show, t]);
  const preparingSpeech = !s.watch && s.mode !== "mock" && !s.error &&
    (s.busy || (t.kind === "human_line" && e.phase === "LISTENING" && e.armed && !s.mic));
  const yourTurn = !preparingSpeech && !s.watch && t.kind === "human_line" && e.armed &&
    (e.phase === "LISTENING" || e.phase === "CANDIDATE");
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (!binding || s.mode !== "mock") return;
    if (binding.kind === "gamepad")
      return watchGamepads((press) => {
        if (
          press.kind === "gamepad" &&
          press.device === binding.device &&
          press.button === binding.button &&
          s.mode === "mock" &&
          s.e.armed
        )
          s.advance();
      });
    function key(ev: KeyboardEvent) {
      if (
        binding?.kind !== "key" ||
        ev.code !== binding.code ||
        ev.ctrlKey ||
        ev.metaKey ||
        ev.altKey ||
        (ev.target as Element | null)?.closest?.(
          "input,textarea,select,[contenteditable=true]",
        ) ||
        s.mode !== "mock" ||
        !document.hasFocus()
      )
        return;
      // Suppress native button activation for Space/Enter, including held repeats.
      if (!s.e.armed && !ev.repeat) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!ev.repeat && s.e.armed) s.advance();
    }
    const iframe = frame.current;
    let child: Document | null = null;
    function listenInFrame() {
      child?.removeEventListener("keydown", key, true);
      child = iframe?.contentDocument ?? null;
      child?.addEventListener("keydown", key, true);
    }
    listenInFrame();
    iframe?.addEventListener("load", listenInFrame);
    window.addEventListener("keydown", key, true);
    return () => {
      iframe?.removeEventListener("load", listenInFrame);
      child?.removeEventListener("keydown", key, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [binding, s, s.mode]);
  const [playerStatus, setPlayerStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const releaseScene = useRef<(() => void) | undefined>(undefined);
  React.useLayoutEffect(() => {
    if (!launchPlay.current) return;
    launchPlay.current = false;
    const ready = new Promise<void>(resolve => { releaseScene.current = resolve; });
    void s.start(s.e.id, false, false, ready);
    return () => releaseScene.current?.();
  }, [s, launchPlay]);
  useEffect(() => {
    if (embed && playerStatus === "loading") return;
    onReady();
    onLoading({ready:true});
    if (embed && playerStatus === "error" && releaseScene.current) s.stop();
    releaseScene.current?.();
    releaseScene.current = undefined;
  }, [embed, playerStatus, onReady, onLoading, s]);
  useEffect(() => {
    if (s.download) onLoading({speech:s.download.loaded/s.download.total});
    else if (s.busy && s.speechSetup === "Preparing on-device speech recognition…") onLoading({speech:1});
    if (s.error || ((!embed || playerStatus !== "loading") && !s.busy)) {
      onLoading(null);
    } else if (s.busy && s.speechSetup === "Opening microphone…") {
      onLoading({opening:true});
    } else if (s.busy) onLoading({opening:false});
  }, [s, embed, playerStatus, s.busy, s.error, s.speechSetup, s.download, onLoading]);
  const [attempt, retry] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    if (!embed) return;
    const mobile = matchMedia("(pointer: coarse)").matches;
    let budget = 720, fastSamples = 0;
    let renderDensity = devicePixelRatio;
    const resize = () => {
      const iframe = frame.current, preview = stage.current;
      if (!iframe || !preview) return;
      const contentRect = preview.getBoundingClientRect();
      const fullHD = show.sceneViewport === "full-hd";
      const aspect = fullHD ? 16 / 9 : 1.5;
      const visibleWidth = Math.min(contentRect.width, contentRect.height * aspect);
      const width = mobile ? Math.max(1, Math.round(Math.min(budget, visibleWidth * devicePixelRatio) / devicePixelRatio))
        : fullHD ? 1920 / renderDensity : 900;
      iframe.style.width = width + "px";
      iframe.style.height = width / aspect + "px";
      frame.current?.style.setProperty(
        "--scale",
        String(visibleWidth / width),
      );
    };
    resize();
    const size = new ResizeObserver(resize);
    size.observe(stage.current!);
    window.visualViewport?.addEventListener("resize", resize);
    let deadline: ReturnType<typeof setTimeout>;
    let settled = false;
    function failed() {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (hosted && releaseScene.current && attempt === 0) {
        onLoading({retrying:true});
        retry();
      } else setPlayerStatus("error");
    }
    const waiting = () => {
      if (settled) return;
      clearTimeout(deadline);
      deadline = setTimeout(failed, 60000);
    };
    // A transfer which is still making progress is not a renderer timeout.
    const heartbeat = (event:MessageEvent) => {
      if (event.data?.type === "stagecue-runtime") waiting();
    };
    navigator.serviceWorker?.addEventListener("message",heartbeat);
    waiting();
    let sendingScene = false;
    function receive(event: MessageEvent) {
      if (
        event.origin !== location.origin ||
        event.source !== frame.current?.contentWindow ||
        event.data?.type !== "stagecue-player"
      )
        return;
      if (event.data.status === "speech-performance-ready") {
        const child = frame.current?.contentWindow;
        s.speechPerformance.send = (hold, take, fallback, cursor) => child?.postMessage({type:"stagecue-speech-performance", hold, take, fallback, cursor}, location.origin);
        return;
      }
      if (event.data.status === "loading") { setPlayerStatus("loading"); waiting(); return; }
      if (mobile && event.data.status === "frame-rate") {
        const fps = event.data.fps;
        if (!Number.isFinite(fps) || document.hidden) return;
        fastSamples = fps > (budget < 540 ? 28 : 40) ? fastSamples + 1 : 0;
        if (fps < 12) budget = Math.max(360, budget - 180);
        else if (fps < 18 && budget > 540) budget -= 180;
        if (fastSamples >= 3) { budget = Math.min(1080, budget + 180); fastSamples = 0; }
        resize();
        return;
      }
      if (
        event.data.status === "request-scene" &&
        show.scenePackage &&
        show.sceneMax
      ) {
        const child = frame.current?.contentWindow;
        const room = show.sceneMax;
        if (hosted && appleMobilePlayback && show.scenePackage && event.data.acceptsPackageId) {
          child?.postMessage({type:"stagecue-scene", sceneId:show.scenePackage.id,
            room:{...room, gateway:rehearsalGateway, solo:true}, password:""}, location.origin);
          return;
        }
        if (sendingScene) return;
        sendingScene = true;
        void loadScene(show.scenePackage.id)
          .then((bundle) =>
            child?.postMessage(
              {
                type: "stagecue-scene",
                bundle,
                room: { ...room, gateway: rehearsalGateway, solo:true },
                password: "",
              },
              location.origin,
            ),
          )
          .catch((error) =>
            child?.postMessage(
              { type: "stagecue-scene", error: String(error) },
              location.origin,
            ),
          ).finally(() => { sendingScene = false; });
        return;
      }
      if (event.data.status === "error") { failed(); return; }
      if (event.data.status === "ready" && !settled) {
        settled = true;
        clearTimeout(deadline);
        setPlayerStatus(event.data.status);
        if (event.data.status === "ready") {
          const iframe = frame.current;
          const child = iframe?.contentWindow as (Window & {stagecueSoloCue?:(event:string) => Promise<void>}) | null;
          if (show.sceneMax && child?.stagecueSoloCue) soloScenes.set(show.sceneMax,child.stagecueSoloCue);
          const canvas = iframe?.contentDocument?.querySelector<HTMLCanvasElement>("canvas#game");
          if (show.sceneViewport === "full-hd" && !mobile && iframe && canvas && iframe.clientWidth && canvas.width > 1) {
            // WebView scaling can differ from the containing window's device pixel ratio.
            // Ignore an uninitialized or transient buffer from an older player.
            const density = canvas.width / iframe.clientWidth;
            if (canvas.width !== 300 && density >= devicePixelRatio / 2 && density <= devicePixelRatio * 2) {
              renderDensity = density;
              resize();
            }
          }
          s.syncScene();
        }
      }
    }
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(deadline);
      navigator.serviceWorker?.removeEventListener("message",heartbeat);
      s.speechPerformance.reset();
      s.speechPerformance.send = undefined;
      if (show.sceneMax) soloScenes.delete(show.sceneMax);
      size.disconnect();
      window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("message", receive);
    };
  }, [embed, attempt, s, show.sceneViewport, onLoading]);
  const output = s.player.stage;
  const timer = s.player.countdown();
  React.useLayoutEffect(() => {
    if (video.current)
      video.current.replaceChildren(...(output ? [output] : []));
  }, [output]);
  React.useLayoutEffect(() => {
    const box = sheet.current;
    if (!box) return;
    const rows = Array.from(box.children).slice(index, index + 3);
    if (!rows.length) return;
    const follow = () => {
      const first = rows[0].getBoundingClientRect();
      const last = rows[rows.length - 1].getBoundingClientRect();
      const style = getComputedStyle(box);
      const topPad = parseFloat(style.paddingTop);
      const bottomPad = parseFloat(style.paddingBottom);
      // Let long, wrapped dialogue use the space it needs for the three-cue window.
      const required = Math.ceil(last.bottom - first.top + topPad + bottomPad);
      box.style.setProperty("--cue-window-height", required + "px");
      const top = box.getBoundingClientRect().top + box.clientTop;
      const bottom = top + box.clientHeight;
      if (first.top < top + topPad)
        box.scrollTop += Math.floor(first.top - top - topPad);
      else if (last.bottom > bottom - bottomPad)
        box.scrollTop += Math.ceil(last.bottom - bottom + bottomPad);
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    rows.forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [index, hidden]);
  const phase: Record<string, string> = {
    IDLE: tr("Ready"),
    LISTENING: tr("Listening"),
    CANDIDATE: tr("Waiting for recognition…"),
    EXECUTING: tr("Cue fired"),
    WAITING_FOR_PLAYBACK: tr("Playing cue"),
    PAUSED: tr("Paused"),
    ERROR: tr("Error"),
    FINISHED: tr("Adventure complete"),
  };
  const elapsed = s.timings
    .filter((x) => x.onset !== undefined && x.endpoint !== undefined)
    .map((x) => x.onset! - x.endpoint!)
    .sort((a, b) => a - b);
  const quant = (p: number) =>
    elapsed.length
      ? Math.round(elapsed[Math.ceil(elapsed.length * p) - 1]) + " " + tr("ms")
      : "—";
  const marks = e.feedback?.turnId === t.id ? e.feedback.marks : undefined;
  const lastHeard = marks?.lastIndexOf("heard") ?? -1;
  const nextWords = lastHeard < 0 || hidden || e.feedback?.alternative ? "" :
    parts.filter(part => part.kind === "word").slice(lastHeard + 1, lastHeard + 5).map(part => part.text).join(" ");
  const speakingPrompt = e.phase === "CANDIDATE" ? tr("Waiting for recognition…") :
    e.reason === "Repeat the whole line" ? tr("Please say the whole line again. Listening…") :
    e.awaitingContinuation && lastHeard >= 0 ?
      (nextWords ? tr("Continue from “{words}”").replace("{words}", nextWords) : tr("Listening for the rest of the line")) :
      tr("Your turn to speak");
  const caption = (
    <div className="linepanel" style={{color: lineColor}} data-your-turn={yourTurn} hidden={!active && !finished} key={t.id} ref={linePanel}>
      <div className="line" dir={hidden ? "ltr" : "auto"}>
        {hidden ? (
          tr("Script hidden")
        ) : (
          <MarkedLine
            parts={parts.map(p => p.kind === "direction" ? { kind: "punctuation", text: " " } : p)}
            marks={
              e.feedback?.turnId === t.id && !e.feedback.alternative
                ? e.feedback.marks
                : undefined
            }
          />
        )}
      </div>
      {!hidden && parts.filter(p => p.kind === "direction").map((p, i) => (
        <div className="reading-note" dir="auto" key={i}>{p.text}</div>
      ))}
      {yourTurn && <div className="speaking-prompt">
        <span role="status">{speakingPrompt}</span>
        {(e.retryOffered || (e.awaitingContinuation && e.shortSpokenCue)) && <button type="button" className="cue-continue" onClick={() => s.advance()}>
          {tr("Continue to next cue")}
        </button>}
      </div>}
      <div className="actor">
        <span /> {t.actor}
      </div>
    </div>
  );
  const play = () => void s.start(finished ? show.startStateId : e.id);
  const rehearsalButton = (
    <button
      className="primary"
      disabled={
        s.busy || (!active && embed && playerStatus === "loading")
      }
      onClick={() =>
        active
          ? s.pause()
          : play()
      }
    >
      {active && e.phase !== "PAUSED" ? (
        <Pause />
      ) : (
        <Play fill="currentColor" />
      )}
      {embed && !active && playerStatus === "loading"
        ? tr("Loading…")
        : s.busy
          ? tr("Connecting…")
          : active
            ? e.phase === "PAUSED"
              ? tr("Resume")
              : tr("Pause")
            : tr("Play")}
    </button>
  );
  return (
    <>
      {menuSlot && createPortal(
        <>
          {rehearsalButton}
          <button
            title={tr("Stop rehearsal")}
            aria-label={tr("Stop rehearsal")}
            disabled={!active && !finished && !output && !s.error}
            onClick={() => s.stop()}
          >
            <Square />
          </button>
          <button
            title={tr("Watch mode")}
            aria-label={tr("Watch mode")}
            aria-pressed={s.watch}
            disabled={active || s.busy || s.reconnecting}
            onClick={() => { s.watch = !s.watch; draw(); }}
          >
            <Clapperboard aria-hidden="true" />
          </button>
          <button
            title={tr("Manually fire current cue")}
            aria-label={tr("Manually fire current cue")}
            disabled={!e.armed}
            onClick={() => s.advance()}
          >
            <SkipForward />
          </button>
          <button
            title={tr("Restart rehearsal")}
            aria-label={tr("Restart rehearsal")}
            onClick={() => void s.start(show.startStateId, false, true)}
          >
            <RotateCcw />
          </button>
        </>, menuSlot
      )}
      <div className={active || s.busy ? "upper rehearsing" : "upper"}>
        <section className="card monitor">
          <div
            className={overlayCaptions ? "stage embedded" : "stage"}
            ref={stage}
            data-clip-stage=""
            style={
              overlayCaptions
                ? undefined
                : { background: "radial-gradient(ellipse at top,#30475e,#081528)" }
            }
          >
            {embed && (
              <iframe
                key={attempt}
                ref={frame}
                style={playerStatus === "error" ? {opacity: 0} : undefined}
                title={tr("SceneMax rehearsal player")}
                className="scenemax-frame"
                src={
                  `${import.meta.env.BASE_URL}scenemax/index.html?v=${import.meta.env.VITE_PLAYER_REVISION}${show.scenePackage || hosted ? "&external" : ""}${mobilePlayback ? "&mobile-volume&mobile-graphics" : ""}`
                }
              />
            )}
            <div className="stagevideo" ref={video} hidden={!output} />
            <div className="stagetop">
              <span className="stagebadge">
                <Monitor size={14} /> {embed ? "SCENEMAX" : tr("STAGE MONITOR")}
              </span>
              {mobilePlayback && <div className="rehearsal-volume">
                <button type="button" aria-label={tr(s.player.silent ? "Unmute rehearsal" : "Mute rehearsal")}
                  aria-pressed={s.player.silent} onClick={() => s.player.toggleMute()}>
                  {s.player.silent ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
                <input type="range" min="0" max="100" aria-label={tr("Rehearsal volume")}
                  value={s.player.muted ? 0 : Math.round(s.player.volume * 100)}
                  onChange={ev => s.player.setLevel(Number(ev.target.value) / 100, false)} />
              </div>}
              <button
                className="expand"
                aria-label={tr("Toggle fullscreen")}
                onClick={() =>
                  document.fullscreenElement
                    ? void document.exitFullscreen()
                    : void stage.current?.requestFullscreen()
                }
              >
                <Maximize2 size={16} />
              </button>
            </div>
            <div className="stagecaption">
              <span className="sceneindex">{tr("REHEARSAL SCRIPT")}</span>
              <h2 dir="auto">{show.title}</h2>
              <div className="stagemeta">
                <span>
                  {show.language === "he-IL" ? tr("Hebrew") : show.language}
                </span>
                <b>·</b>
                <span>
                  {show.states.length} {tr("cues")}
                </span>
              </div>
            </div>
            {preparingSpeech && s.download && <SpeechDownload progress={s.download} locale={show.language}/>}
            <span
              className={"phase " + (yourTurn ? "your-turn" : active ? "live" : "")}
              hidden={!!s.download || !!embed && !preparingSpeech && !(yourTurn && e.phase === "LISTENING" && !s.reconnecting && !s.error)}
              aria-live="polite"
            >
              {yourTurn && e.phase === "LISTENING" ? <Mic size={32} aria-label={tr("Your turn to speak")} role="img" /> : <i />}
              {preparingSpeech ? tr(s.speechSetup || "Preparing adventure...") : phase[e.phase]}
            </span>
            <span className="stage-speaker" role="img"
              aria-label={tr(t.role === "announcer" ? "Announcer" : t.kind === "human_line" ? "ACTOR LINE" : "VIRTUAL PARTNER")}
              title={tr(t.role === "announcer" ? "Announcer" : t.kind === "human_line" ? "ACTOR LINE" : "VIRTUAL PARTNER")}>
              {!s.watch && t.kind === "human_line" ? <Mic size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
            </span>
            {(embed || s.recordedScenery) && !active && !s.busy && !s.error && (!embed || playerStatus !== "loading") && (
              <button className="stage-play" onClick={play} aria-label={tr("Play")}>
                <Play fill="currentColor" aria-hidden="true" />
              </button>
            )}
            {s.error && <div className="cue-recovery" role="alert">
              <strong>{message(s.error)}</strong>
              <span dir="auto">{t.actor} &middot; {displayText(t.expectedText)}</span>
              {s.reconnecting && <span>{tr("Reconnecting at this cue…")}</span>}
              <button onClick={play}>{tr("Retry this cue")}</button>
            </div>}
            {overlayCaptions && caption}
            {timer && (
              <div className="cue-countdown" data-audio={timer.label === "Preparing speech"}>
                <div><strong>{tr(timer.label)}</strong><span>
                  {e.phase === "PAUSED" && tr("Paused") + (timer.total ? " · " : "")}
                  {timer.total > 0 && tr("{n} s remaining").replace("{n}", (Math.ceil(timer.remaining / 100) / 10).toLocaleString(language))}
                </span></div>
                <progress aria-label={tr(timer.label)} max={timer.total || 1} value={timer.total ? timer.total - timer.remaining : undefined} />
              </div>
            )}
          </div>
          {embed && playerStatus === "error" && (
            <div className="player-retry" role="status">
              {tr("SceneMax is unavailable. You can continue rehearsing.")}{" "}
              <button
                onClick={() => {
                  setPlayerStatus("loading");
                  retry();
                }}
              >
                {tr("Reload player")}{" "}
              </button>
            </div>
          )}
          {!overlayCaptions && caption}
        </section>
        {!hosted && <section className="card sheet">
          <div className="cardhead">
            <div className="headingicon">
              <ListMusic />
              <h2>{tr("Cue sheet")}</h2>
            </div>
            <span className="chip">
              {show.states.length} {tr("cues")}
            </span>
          </div>
          <div className="sheetlist" ref={sheet}>
            {show.states.map((turn, i) => (
              <button
                key={turn.id}
                className={"cue " + (i === index && !finished ? "current" : "")}
                onClick={() => s.jump(turn.id)}
                disabled={
                  s.busy || (!active && embed && playerStatus === "loading")
                }
                title={tr("Jump to") + " " + turn.id}
              >
                <span className="num">
                  {i < done ? <Check size={14} /> : pad(i + 1)}
                </span>
                <span className="cuebody">
                  <span className="cuecaption">
                    {turn.kind === "human_line"
                      ? <span className="speaker-label actor-label"><Mic aria-hidden="true" />{tr("Your line")} · {turn.actor}</span>
                      : <span className="speaker-label partner-label"><Volume2 aria-hidden="true" />{tr(turn.role === "announcer" ? "Announcer" : "Virtual partner")} · {turn.actor}</span>}
                    {i === index && !finished && <b>{tr("Current")}</b>}
                  </span>
                  <strong dir="auto">
                    {hidden ? "••••••" : lineParts(displayText(turn.expectedText), turn.scriptedTurn).map((part, i) =>
                      part.kind === "direction" ? <span className="reading-note-inline" key={i}>{part.text}</span> : part.text)}
                  </strong>
                </span>
              </button>
            ))}
          </div>
          <div className="sheetfoot">
            <div className="between row">
              <span>{tr("Adventure progress")}</span>
              <b>
                {done} / {show.states.length}
              </b>
            </div>
            <div className="track">
              <i style={{ width: (done / show.states.length) * 100 + "%" }} />
            </div>
            <button className="textbtn" onClick={() => hide(!hidden)}>
              {hidden ? <EyeOff /> : <Eye />}
              {hidden ? tr("Show script") : tr("Hide script")}
            </button>
          </div>
        </section>}
      </div>
      <details className="session-details" key={active ? "live" : "idle"}>
        <summary>{tr("Rehearsal details")}</summary>
      </details>
      <div className="lower">
        <section className="card">
          <div className="cardhead">
            <div className="headingicon">
              <AudioLines />
              <h2>{tr("Speech recognition")}</h2>
            </div>
            <span className={"chip " + (s.mic ? "on" : "")}>
              {s.mic
                ? tr("Mic on")
                : s.mode === "mock"
                  ? tr("Simulated")
                  : tr("Mic off")}
            </span>
          </div>
          <div className="inside">
            <label className="eyebrow">{tr("INPUT SOURCE")}</label>
            <div className="source">
              <span className="selectwrap">
                <Mic />
                <select
                  aria-label={tr("Input source")}
                  disabled={s.watch || active || s.busy}
                  value={s.mode}
                  onChange={(ev) => {
                    s.mode = ev.target.value as typeof s.mode;
                    draw();
                  }}
                >
                  {Object.entries(names).filter(([v])=> !developer || v !== "browser").map(([v, n]) => (
                    <option value={v} key={v}>
                      {tr(n)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={15} />
              </span>
              <div className="meter" title={tr("Microphone level")}>
                {Array.from({ length: 24 }, (_, i) => (
                  <i
                    key={i}
                    style={{
                      height: 5 + ((i * 7) % 15) + "px",
                      background: i < s.level * 160 ? "#b64931" : undefined,
                    }}
                  />
                ))}
              </div>
            </div>
            {!s.watch && s.mode === "local-hebrew-asr" && (
              <MicrophoneControls
                sceneLanguage={s.show.language}
                locked={active || s.busy}
                activeName={s.mic ? s.inputName : ""}
                threshold={s.show.recognition.vadThreshold}
              />
            )}
            {s.watch ? null : s.mode === "mock" ? (
              <form
                className="mock"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  s.simulate(input || spokenText(t));
                  setInput("");
                }}
              >
                <input
                  aria-label={tr(multilingualEdition ? "Simulated utterance" : "Simulated Hebrew utterance")}
                  dir="auto"
                  placeholder={tr("Type a line or use the current cue")}
                  value={input}
                  onChange={(ev) => setInput(ev.target.value)}
                />
                <button disabled={!e.armed}>
                  <Keyboard />
                  {tr("Simulate")}{" "}
                </button>
              </form>
            ) : (
              <p className="hint">
                {s.mode === "local-hebrew-asr"
                  ? tr(multilingualEdition ? "Speech recognition uses the adventure language and runs on this computer." : "Hebrew recognition runs on this computer.")
                  : tr("Browser speech may use an online service.")}
              </p>
            )}
            <div className="readout">
              <span>{tr("Latest hypothesis")}</span>
              <strong dir="auto">
                {e.hypothesis || s.samples[0]?.text || "—"}
              </strong>
            </div>
            {!hidden && e.feedback && (
              <div className="word-feedback">
                <span className="eyebrow">
                  {tr("Word match ·")} {e.feedback.turnId}
                  {e.feedback.alternative
                    ? " " + tr("· Alternative phrasing")
                    : ""}
                </span>
                <p dir="auto">
                  <MarkedLine
                    parts={e.feedback.parts}
                    marks={e.feedback.marks}
                  />
                </p>
                <small>
                  <span className="match-heard">{tr("Recognized")}</span> ·{" "}
                  <span className="match-unheard">
                    {tr("Missed or different")}
                  </span>{" "}
                  · <span className="match-pending">{tr("Not heard yet")}</span>{" "}
                  · <span className="match-optional">{tr("Optional")}</span>
                </small>
              </div>
            )}
            {!hosted && <button className="textbtn" onClick={() => setDiag(!diag)}>
              <SlidersHorizontal />
              {diag ? tr("Hide diagnostics") : tr("Match diagnostics")}
            </button>}
            {!hosted && diag && (
              <div className="diagnostics">
                <p>
                  {tr("Endpoint to media onset · p50")} {quant(0.5)} · p95{" "}
                  {quant(0.95)}
                </p>
                {s.timings.slice(-3).map((v, i) => (
                  <p key={i}>
                    {tr("Silence")} {v.silenceMs?.toFixed(0) ?? "—"}{" "}
                    {tr("ms · Decoder tail")} {v.decodeMs?.toFixed(0) ?? "—"}{" "}
                    {tr("ms · Endpoint")} {v.endpoint?.toFixed(0) ?? "—"}{" "}
                    {tr("· ASR")} {v.asr.toFixed(0)} {tr("· Decision")}{" "}
                    {v.decision.toFixed(0)} {tr("· Dispatch")}{" "}
                    {v.dispatch.toFixed(0)} {tr("· Onset")}{" "}
                    {v.onset?.toFixed(0) ?? "—"} {tr("ms")}{" "}
                  </p>
                ))}
                {s.samples.slice(0, 6).map((v, i) => (
                  <p key={i}>
                    {v.text} {tr("· line")} {v.current.toFixed(2)}{" "}
                    {tr("· context")} {v.context.toFixed(2)} {tr("· match")}{" "}
                    {v.score.toFixed(2)} · {tr(v.reason)}
                  </p>
                ))}
              </div>
            )}
          </div>
        </section>
        {!hosted && <section className="card">
          <div className="cardhead">
            <div className="headingicon">
              <Activity />
              <h2>{tr("Session log")}</h2>
            </div>
            <span className="chip">
              {s.logs.length} {tr("events")}
            </span>
          </div>
          <div className="logs">
            {s.logs.length ? (
              s.logs.map((l, i) => (
                <div className="entry" key={i}>
                  <time>{l.time}</time>
                  {message(l.detail)}
                </div>
              ))
            ) : (
              <div className="empty">
                <Radio />
                <div>
                  <strong>{tr("Waiting for rehearsal")}</strong>
                  <p>{tr("Cue events will appear here when you start.")}</p>
                </div>
              </div>
            )}
          </div>
        </section>}
      </div>
    </>
  );
}
const root = createRoot(document.getElementById("root")!);
async function openStudio() {
  root.render(<main className="adventure-loading"><div className="adventure-content"><span role="status">{tr("Opening adventure…")}</span><progress aria-label={tr("Opening adventure…")} /></div></main>);
  try {
    await openDesktopLibrary();
    if (developer) archiveRepeatedImports();
    root.render(<Studio />);
  } catch (error) {
    root.render(<main className="library-startup" role="alert">
      <p>{tr("Could not open the adventure library.")} {String(error)}</p>
      <button onClick={() => void openStudio()}>{tr("Retry")}</button>
    </main>);
  }
}
void openStudio();
