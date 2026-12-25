import { useEditHistory } from "./editHistory";
import { developer } from "./localhost";
import { SpeechAudio, storeRecording, attachRecording, type ReplaceSpeech } from "./SpeechAudio";
import { CastingFields } from "./CastingFields";
import { castMember, castSpeech, captionColor } from "./cast";
import { hostedSpeech, synthesizeSpeech } from "./speech";
import { tr, language as uiLanguage } from "./language";
import { SceneTranslations } from "./SceneTranslations";
import { StageCueFiles } from "./StageCueFiles";
import { importScene, loadScene } from "./sceneLibrary";
import { localGateway } from "./localhost";
import { useState, useRef, useEffect } from "react";
import {
  Undo2, Redo2,
  Plus,
  Save,
  Copy,
  Upload,
  Trash2,
  ChevronUp,
  ChevronDown,
  Play,
  Square,
} from "lucide-react";
import { schema, type Show, type Turn } from "./model";
import {
  sceneOf,
  sceneScripts,
  scriptsWithDraft,
  saveScripts,
  save,
  putMedia,
  mediaUrl,
} from "./storage";
import { saveToFolder } from "./saveFolder";
import { Playback } from "./playback";
const multilingual = developer || import.meta.env.VITE_STAGECUE_EDITION === "multilingual";
const mediaTypes = {
  play_audio: "audio",
  show_image: "image",
  play_video: "video",
} as const;
type MediaAction = Extract<
  Turn["actions"][number],
  { type: keyof typeof mediaTypes }
>;
type ActionChoice =
  keyof typeof mediaTypes | "text_to_speech" | "wait" | "youtube" | "scenemax";

const starterLines: Record<string, [string,string]> = {
  en: ["Actor", "New line"],
  es: ["Actor", "Nueva frase"],
  de: ["Darsteller", "Neue Zeile"],
  he: ["\u05d4\u05e9\u05d7\u05e7\u05df", "\u05e9\u05d5\u05e8\u05d4 \u05d7\u05d3\u05e9\u05d4"],
};
const fresh = (language:string): Turn => {
  const [actor, expectedText] = starterLines[developer ? language.split("-")[0] : "he"] ?? starterLines.en;
  return {
  id: "cue-" + crypto.randomUUID().slice(0, 8),
  actor,
  kind: "human_line",
  expectedText,
  alternatives: [],
  trigger: { mode: "composite", requireCurrentLine: true },
  actions: [],
  nextStateId: null,
  };
};
const stitch = (states: Turn[]) =>
  states.map((t, i) => {
    const nextStateId = states[i+1]?.id ?? null;
    return t.nextStateId === nextStateId ? t : {...t,nextStateId};
  });
export function blankScript(template: Show, newScene: boolean) {
  const language = developer && newScene
    ? {en:"en-US", es:"es-ES", de:"de-DE", he:"he-IL"}[uiLanguage] : template.language;
  const line = fresh(language);
  return schema.parse({
    schemaVersion: "1.0", version: "1", recognition: template.recognition,
    language, showId: crypto.randomUUID(), title: tr("Untitled script"),
    collection: newScene ? {
      id: crypto.randomUUID(), title: tr("Untitled adventure"),
      added: { at: new Date().toISOString(), via: "created" },
    } : sceneOf(template),
    sceneMax: newScene ? undefined : template.sceneMax, assets: [], states: [line], startStateId: line.id,
  });
}
function AlternativePhrasings({
  values,
  onChange,
}: {
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [rows, setRows] = useState(() =>
    values.map((text, id) => ({ id, text })),
  );
  const nextId = useRef(rows.length);
  const focusRow = useRef<number | null>(null);
  function update(next: typeof rows) {
    setRows(next);
    onChange(next.map((row) => row.text.trim()).filter(Boolean));
  }
  return (
    <fieldset className="alternatives">
      <legend>{tr("Alternative phrasings")}</legend>
      {rows.map((row, i) => (
        <div className="phrasing-row" key={row.id}>
          <input
            type="text"
            dir="auto"
            aria-label={tr("Alternative phrasing") + " " + (i + 1)}
            value={row.text}
            ref={(el) => {
              if (el && focusRow.current === row.id) {
                el.focus();
                focusRow.current = null;
              }
            }}
            onChange={(e) =>
              update(
                rows.map((r) =>
                  r.id === row.id ? { ...r, text: e.target.value } : r,
                ),
              )
            }
          />
          <button
            type="button"
            aria-label={tr("Remove phrasing") + " " + (i + 1)}
            title={tr("Remove phrasing")}
            onClick={() => update(rows.filter((r) => r.id !== row.id))}
          >
            <Trash2 aria-hidden="true" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => {
          const id = nextId.current++;
          focusRow.current = id;
          setRows([...rows, { id, text: "" }]);
        }}
      >
        <Plus aria-hidden="true" />
        {tr("Add phrasing")}
      </button>
    </fieldset>
  );
}
function JsonField({
  onValid,
  value,
  apply,
  label,
}: {
  value: unknown;
  apply: (x: unknown) => void;
  onValid: (ok: boolean) => void;
  label: string;
}) {
  const original = JSON.stringify(value, null, 2),
    [text, set] = useState(original),
    [error, err] = useState("");
  useEffect(() => {
    set(original);
    err("");
    onValid(true);
  }, [original, onValid]);
  return (
    <label>
      {label}
      <textarea
        className="code"
        value={text}
        onChange={(e) => {
          set(e.target.value);
          try {
            const v = JSON.parse(e.target.value);
            apply(v);
            onValid(true);
            err("");
          } catch (ex) {
            onValid(false);
            err(String(ex));
          }
        }}
      />
      {error && <span className="bad">{error}</span>}
    </label>
  );
}
export function Editor({
  show,
  saved,
  saveMessage,
  packageEditor,
}: {
  show: Show;
  saveMessage?: string;
  saved: (s: Show, message?:string) => void;
  packageEditor?: {
    cue: number;
    draftChanged?: (show: Show, invalid: boolean) => void;
    language?: string;
    events: string[];
    mediaUrl: typeof mediaUrl;
    putMedia: typeof putMedia;
  };
}) {
  const history = useEditHistory(show,packageEditor?.cue ?? 0,!packageEditor);
  const {d,set,idx,index} = history;
  const [msg, note] = useState(saveMessage ?? ""),
    [preview, setPreview] = useState(""),
    [previewType, setPreviewType] = useState(""),
    [missing, setMissing] = useState<string[]>([]),
    [testing, test] = useState(false),
    [actionsValid, setActionsValid] = useState(true),
    [settingsValid, setSettingsValid] = useState(true);
  const scriptLine = useRef<HTMLTextAreaElement>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [importingScene, setImportingScene] = useState(false);
  const packageId = d.scenePackage?.id;
  const [handlerNames, setHandlerNames] = useState<string[]>([]);
  useEffect(() => {
    if (packageEditor) { setHandlerNames(packageEditor.events); return; }
    let active = true;
    setHandlerNames([]);
    if (packageId) {
      void loadScene(packageId).then(async ({ assets }) => {
        const names = new Set<string>();
        for (const [path, blob] of assets) {
          if (!/\.smx$|^game\/scripts\/[^.]+$/i.test(path)) continue;
          const source = await blob.text();
          for (const match of source.matchAll(/^\s*network\s*\.\s*on\s*\(\s*"([^"\r\n]+)"/gim)) {
            names.add(match[1]);
          }
        }
        if (active) setHandlerNames([...names]);
      }).catch(() => { /* The author can still enter a custom event. */ });
    }
    return () => { active = false; };
  }, [packageId, packageEditor]);
  const eventNames = new Set(handlerNames);
  for (const state of d.states) {
    if (state.sceneEntryEvent) eventNames.add(state.sceneEntryEvent);
    for (const action of state.actions) {
      if (action.type === "scenemax" && action.event) eventNames.add(action.event);
    }
  }
  async function attachScene(files: File[]) {
    if (!files.length) return;
    setImportingScene(true);
    try {
      const scenePackage = await importScene(files);
      set((old) => ({
        ...old,
        scenePackage,
        sceneMax: {
          gateway: localGateway,
          sessionId: 1000,
          scene: "main",
          ...old.sceneMax,
          projectGuid:
            old.sceneMax?.projectGuid ||
            "stagecue-" + scenePackage.id.slice(0, 24),
        },
      }));
      note(tr("Scene attached. Save the script to use it in rehearsal."));
    } catch (error) {
      note(String(error));
    } finally {
      setImportingScene(false);
    }
  }
  const media = useRef<HTMLInputElement>(null),
    controller = useRef<AbortController>(null),
    player = useRef<Playback>(null),
    visual = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
      player.current?.dispose();
    },
    [],
  );
  useEffect(
    () => () => {
      if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  useEffect(() => {
    let active = true;
    if (packageEditor) return;
    async function check() {
      const errors = await Promise.all(
        d.assets.map(async (a) => {
          try {
            const url = await mediaUrl(d, a);
            if (url.startsWith("blob:")) {
              URL.revokeObjectURL(url);
              return "";
            }
            const res = await fetch(url, { method: "HEAD" });
            return res.ok &&
              res.headers.get("content-type")?.startsWith(a.type + "/")
              ? ""
              : a.uri;
          } catch {
            return a.uri;
          }
        }),
      );
      if (active) setMissing(errors.filter(Boolean));
    }
    void check();
    return () => {
      active = false;
    };
  }, [d.assets, d.showId, packageEditor]);
  const t = d.states[idx],
    result = schema.safeParse(d);
  const patch = (s: Partial<Show>) => {
    set({ ...d, ...s });
    note(tr("Unsaved changes"));
  };
  const turn = (p: Partial<Turn>) =>
    patch({ states: d.states.map((a, i) => (i === idx ? { ...a, ...p } : a)) });
  const [trackLanguage, selectTrack] = useState(packageEditor?.language ?? d.language);
  const track = packageEditor?.draftChanged ? d.translations?.[trackLanguage] : undefined;
  const localized = track?.cues[t.id];
  function editLine(fields: Partial<Pick<Turn,"expectedText" | "actor" | "alternatives">>) {
    if (!track) return turn(fields);
    patch({translations:{...d.translations,[trackLanguage]:{...track,cues:{...track.cues,[t.id]:{...localized!,...fields}}}}});
  }
  function sequence(a: Turn[], pos: number) {
    const translations = d.translations && Object.fromEntries(Object.entries(d.translations).map(([tag, track]) =>
      [tag, {...track, cues:Object.fromEntries(a.map(cue => [cue.id,track.cues[cue.id] ?? {expectedText:""}]))}]));
    patch({ states: stitch(a), startStateId: a[0].id, translations });
    index(pos);
  }
  const persist = async (s: Show) => {
    setSaving(true);
    try {
      await save(s);
      let message = developer ? "Saved in this browser only" : tr("Saved locally");
      if (developer) {
        try {
          message = await saveToFolder(s) ?? message;
        } catch(error) {
          message = "Browser copy saved. Folder save failed. " + String(error);
        }
      }
      if (!await history.checkpoint()) message += " "+tr("Undo history could not be saved.");
      saved(s,message);
      note(message);
    } catch (e) {
      note(String(e));
    } finally {
      setSaving(false);
    }
  };
  async function duplicate() {
    setSaving(true);
    try {
      const s = {
        ...schema.parse(d),
        showId: crypto.randomUUID(),
        title: d.title + " (copy)",
      };
      for (const a of d.assets) {
        const u = await mediaUrl(d, a);
        if (u.startsWith("blob:")) {
          try {
            await putMedia(
              s.showId, a.uri,
              new File([await (await fetch(u)).blob()], a.uri),
            );
          } finally {
            URL.revokeObjectURL(u);
          }
        }
      }
      const collection = sceneOf(d);
      await saveScripts([
        ...scriptsWithDraft({ ...d, collection }),
        { ...s, collection },
      ]);
      await history.checkpoint();
      saved({ ...s, collection });
    } catch (e) {
      note(String(e));
    } finally {
      setSaving(false);
    }
  }
  async function testCue() {
    player.current?.dispose();
    visual.current?.replaceChildren();
    const ctrl = (controller.current = new AbortController());
    let feedback = "";
    const p = (player.current = new Playback(
      packageEditor ? {...d, startStateId:t.id, states:[t], assets:d.assets.filter(asset => t.actions.some(a => ('assetId' in a && a.assetId === asset.id) || (a.type === 'play_video' && a.soundtrackAssetId === asset.id)))} : d,
      () => {
        if (visual.current) {
          if (p.stage && visual.current.firstChild !== p.stage)
            visual.current.replaceChildren(p.stage);
          else if (!p.stage) visual.current.replaceChildren();
        }
      },
      (message) => {
        feedback = message;
        note(message);
      },
      packageEditor?.mediaUrl,
    ));
    try {
      test(true);
      await p.preload();
      await p.run(t.actions, ctrl.signal, () => {}, t.actionMode);
      await p.settleNetwork();
      if (!ctrl.signal.aborted) note(feedback || tr("Cue test complete"));
    } catch (e) {
      if (!ctrl.signal.aborted) note(String(e));
    } finally {
      if (ctrl.signal.aborted || !p.stage) p.dispose();
      test(false);
    }
  }
  const [actionType, setActionType] = useState<ActionChoice>("wait");
  const scripts = packageEditor ? [] : sceneScripts(show);
  const invalid =
    importingScene ||
    uploadingMedia ||
    !result.success ||
    !actionsValid ||
    !settingsValid;
  useEffect(() => { packageEditor?.draftChanged?.(d, invalid); }, [d, invalid, packageEditor]);
  const member = castMember(d, t);
  function editCast(fields: Partial<NonNullable<Show["cast"]>[number]>) {
    const actor = t.castActor ?? t.actor;
    patch({ cast: [...(d.cast ?? []).filter(m => m.actor !== actor), { ...member, actor, ...fields }] });
  }
  function orderActions(actions: Turn["actions"]) {
    const speech = t.actions.filter(a => a.type === "text_to_speech");
    const translations = d.translations && Object.fromEntries(Object.entries(d.translations).map(([tag, track]) => {
      const line = track.cues[t.id];
      if (!line?.speech) return [tag, track];
      const ordered = actions.filter(a => a.type === "text_to_speech").map(a => line.speech![speech.indexOf(a)] ?? {});
      return [tag, {...track, cues:{...track.cues, [t.id]:{...line, speech:ordered}}}];
    }));
    patch({states:d.states.map((state, i) => i === idx ? {...state,actions} : state),translations});
  }
  function moveAction(from: number, offset: number) {
    const to = from + offset;
    if (to < 0 || to >= t.actions.length) return;
    const actions = [...t.actions];
    [actions[from], actions[to]] = [actions[to], actions[from]];
    orderActions(actions);
  }
  function addAction() {
    const v = actionType;
    if (v === "text_to_speech")
      orderActions([
          ...t.actions,
          { type: v, voice: hostedSpeech || multilingual ? "windows" : "noa", text: "" },
        ]);
    else if (v === "youtube")
      turn({
        actions: [...t.actions, { type: "youtube", url: "" }],
      });
    else if (v === "scenemax")
      patch({
        sceneMax: d.sceneMax ?? {
          gateway: localGateway,
          projectGuid: "stagecue-" + crypto.randomUUID(),
          sessionId: 1000,
          scene: "main",
        },
        states: d.states.map((state, i) =>
          i === idx
            ? {
                ...state,
                actions: [
                  ...state.actions,
                  {
                    type: "scenemax",
                    event: "",
                    message: "",
                  },
                ],
              }
            : state,
        ),
      });
    else if (v === "wait")
      turn({
        actions: [...t.actions, { type: "wait", durationMs: 500 }],
      });
    else {
      turn({ actions: [...t.actions, { type: v, assetId: "" }] });
    }
  }
  const replaceSpeech:ReplaceSpeech = async (cue,action,file,tag) => {
    setUploadingMedia(true);
    try {
      const asset = await storeRecording(d,file);
      patch(attachRecording(d,cue,action,asset,tag));
    } finally {setUploadingMedia(false)}
  };
  async function uploadActionFile(action: MediaAction, file: File) {
    const type = mediaTypes[action.type];
    setUploadingMedia(true);
    try {
      if (file.type && !file.type.startsWith(type + "/"))
        throw Error(tr("Media type mismatch"));
      const id = crypto.randomUUID();
      const asset = schema.shape.assets.element.parse({
        type,
        id,
        uri: "assets/" + id + "/" + file.name,
      });
      await (packageEditor?.putMedia ?? putMedia)(d.showId, asset.uri, file);
      set((current) => {
        if (!current.states.some((state) => state.actions.includes(action)))
          return current;
        return {
          ...current,
          assets: [...current.assets, asset],
          states: current.states.map((state) => ({
            ...state,
            actions: state.actions.map((item) =>
              item === action ? { ...action, assetId: id } : item,
            ),
          })),
        };
      });
      note(tr("Unsaved changes"));
    } catch (error) {
      note(String(error));
    } finally {
      setUploadingMedia(false);
    }
  }
  type SpeechCue = Extract<Turn["actions"][number], { type: "text_to_speech" }>;
  const unpreparedSpeech = d.states.flatMap(state => state.actions.filter(
    (action): action is SpeechCue => action.type === "text_to_speech" && !action.assetId && !!action.text.trim(),
  ));
  async function generateSpeech(actions: SpeechCue[]) {
    setUploadingMedia(true);
    try {
      for (const [index, action] of actions.entries()) {
        note(tr("Generating speech…") + (actions.length > 1 ? ` ${index + 1}/${actions.length}` : ""));
        const speaker = d.states.find(state => state.actions.includes(action))!;
        const audio = await synthesizeSpeech(castSpeech(d, speaker, action), d.language);
        const extension = audio.type.startsWith("audio/mpeg") ? ".mp3" : ".wav";
        const id = crypto.randomUUID();
        const asset = {
          id,
          type: "audio" as const,
          uri: "assets/speech/" + id + extension,
        };
        await (packageEditor?.putMedia ?? putMedia)(
          d.showId, asset.uri,
          new File([audio], id + extension, { type: audio.type }),
        );
        set((current) => {
          if (!current.states.some((state) => state.actions.includes(action)))
            return current;
          return {
            ...current,
            assets: [...current.assets, asset],
            states: current.states.map((state) => ({
              ...state,
              actions: state.actions.map((item) =>
                item === action ? { ...action, assetId: id } : item,
              ),
            })),
          };
        });
      }
      note(tr("Speech ready"));
    } catch (error) {
      note(String(error));
    } finally {
      setUploadingMedia(false);
    }
  }
  async function createScript(newScene: boolean) {
    const next = blankScript(d, newScene);
    setSaving(true);
    try {
      await saveScripts([...scriptsWithDraft(d), next]);
      await history.checkpoint();
      saved(next);
    } catch (e) {
      note(String(e));
    } finally {
      setSaving(false);
    }
  }
  const busy = saving || uploadingMedia || importingScene || history.loading;
  function travel(redo:boolean) {
    if (busy || !(redo ? history.redo : history.undo)) return;
    controller.current?.abort();
    player.current?.dispose();
    visual.current?.replaceChildren();
    setPreview("");
    history.move(redo);
    note(tr("Unsaved changes"));
  }
  useEffect(()=>{
    if (!history.active) return;
    function shortcut(e:KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      if (e.target instanceof Element && e.target!==document.body && !e.target.closest(".card.editor")) return;
      // Keep native text undo for incomplete JSON and fields outside the draft.
      if (e.target instanceof Element && (e.target.matches("textarea.code") && (!actionsValid || !settingsValid)
          || e.target.closest("[contenteditable=true], [data-native-undo]"))) return;
      const key=e.code==="KeyZ" ? "z" : e.code==="KeyY" ? "y" : e.key.toLowerCase();
      const redo=key==="y" || (key==="z" && e.shiftKey);
      if (!redo && key!=="z") return;
      e.preventDefault();
      travel(redo);
    }
    window.addEventListener("keydown",shortcut);
    return ()=>window.removeEventListener("keydown",shortcut);
  });
  return (
    <>
      <section className="card editor" inert={saving || (developer && busy)} aria-busy={busy}
        onChangeCapture={history.active ? history.capture : undefined}
        onBlurCapture={history.active ? history.boundary : undefined}>
        <div className="tools">
          {!packageEditor?.draftChanged && <button
            className="primary"
            disabled={invalid}
            onClick={() => packageEditor ? saved(d) : persist(d)}
          >
            <Save />
            {tr(packageEditor ? "Apply cue changes" : "Save adventure")}{" "}
          </button>}
          {history.active && <div className="history-tools">
            <button type="button" disabled={busy || !history.undo} onClick={()=>travel(false)}
              title={tr("Undo")+" (Ctrl+Z / ⌘Z)"} aria-keyshortcuts="Control+z Meta+z">
              <Undo2 size={17}/>{tr("Undo")}
            </button>
            <button type="button" disabled={busy || !history.redo} onClick={()=>travel(true)}
              title={tr("Redo")+" (Ctrl+Y / ⇧⌘Z)"} aria-keyshortcuts="Control+y Control+Shift+z Meta+Shift+z">
              <Redo2 size={17}/>{tr("Redo")}
            </button>
            {history.warning && <small role="alert">{tr("Undo history is unavailable after reload.")}</small>}
          </div>}
          {!packageEditor && <button disabled={invalid} onClick={() => createScript(true)}>
            <Plus />
            {tr("New adventure")}
          </button>}
          {!developer && unpreparedSpeech.length > 0 && <button disabled={invalid} onClick={() => void generateSpeech(unpreparedSpeech)}>
            {tr("Prepare script audio")} ({unpreparedSpeech.length})
          </button>}
          {!packageEditor && <StageCueFiles draft={d} opened={saved} disabled={invalid} />}

          <span className="statusmsg" role="status">
            {saving ? "Saving..." : msg}
          </span>
        </div>
        <div className="editbody">
          <datalist id="scenemax-events">
            {[...eventNames].sort().map((name) => <option key={name} value={name} />)}
          </datalist>
          {!packageEditor && <><div className="scene-scripts">
            <label htmlFor="scene-title">{tr("Adventure title")}</label>
            <input
              id="scene-title"
              dir="auto"
              value={sceneOf(d).title}
              onChange={(e) =>
                patch({
                  collection: { ...sceneOf(d), title: e.target.value },
                })
              }
            />
            <label htmlFor="scene-script">{tr("Scripts in adventure")}</label>
            <select
              id="scene-script"
              value={d.showId}
              disabled={invalid}
              onChange={async (e) => {
                const selected = e.target.value;
                setSaving(true);
                try {
                  await save(d);
                  await history.checkpoint();
                  const next = sceneScripts(d).find(
                    (s) => s.showId === selected,
                  );
                  if (next) saved(next);
                } catch (err) {
                  note(String(err));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {scripts.map((s) => (
                <option key={s.showId} value={s.showId}>
                  {s.showId === d.showId ? d.title : s.title}
                </option>
              ))}
            </select>
            <button disabled={invalid} onClick={() => createScript(false)}>
              <Plus />
              {tr("Add script")}
            </button>
            <button disabled={invalid} onClick={() => void duplicate()}>
              <Copy />
              {tr("Duplicate script")}
            </button>
          </div>
          <div className="fields">
            <label>
              {tr("Script title")}{" "}
              <input
                dir="auto"
                value={d.title}
                onChange={(e) => patch({ title: e.target.value })}
              />
            </label>
            <label>
              {tr("Language")}{" "}
              <input
                value={d.language}
                onChange={(e) => patch({ language: e.target.value })}
              />
            </label>
            <label>
              {tr("Version")}{" "}
              <input
                value={d.version}
                onChange={(e) => patch({ version: e.target.value })}
              />
            </label>
          </div>
          </>}
          {packageEditor?.draftChanged && <label>{tr("Rehearsal language")}
            <select value={track ? trackLanguage : d.language} onChange={e=>selectTrack(e.target.value)}>
              {[d.language,...Object.keys(d.translations ?? {})].map(tag=><option key={tag} value={tag}>{new Intl.DisplayNames([document.documentElement.lang || "en"],{type:"language"}).of(tag)}</option>)}
            </select>
          </label>}
          <details className="scene-import">
            <summary>{tr("Community gallery listing")}</summary>
            {Object.entries({en:"English",he:"עברית",de:"Deutsch",es:"Español"}).map(([tag,name])=>{
              const entry=d.galleryListing?.[tag] ?? {title:"",description:""};
              const update=(key:"title"|"description",value:string)=>patch({galleryListing:{
                ...d.galleryListing,[tag]:{...entry,[key]:value}
              }});
              return <fieldset key={tag}><legend>{name}</legend>
                <label>{tr("Gallery title")} <input lang={tag} dir="auto" value={entry.title} maxLength={200}
                  onChange={e=>update("title",e.target.value)}/></label>
                <label>{tr("What will players do?")} <textarea lang={tag} dir="auto" value={entry.description} maxLength={4000}
                  onChange={e=>update("description",e.target.value)}/></label>
              </fieldset>;
            })}
          </details>
          <SceneTranslations replace={replaceSpeech} disabled={uploadingMedia} show={d} change={translations=>patch({translations})} />
          {!packageEditor && <details className="scene-import">
            <summary>{tr("SceneMax attachment for this script")}</summary>
            <p>
              {d.scenePackage?.name ||
                tr(
                  "Attach a SceneMax web export or a complete project folder.",
                )}
            </p>
            <label>
              {tr("Scene ZIP")}{" "}
              <input
                type="file"
                accept=".zip"
                disabled={importingScene}
                onChange={(ev) => {
                  void attachScene(Array.from(ev.target.files ?? []));
                  ev.target.value = "";
                }}
              />
            </label>
            <label>
              {tr("Scene folder")}{" "}
              <input
                type="file"
                multiple
                ref={(el) => el?.setAttribute("webkitdirectory", "")}
                disabled={importingScene}
                onChange={(ev) => {
                  void attachScene(Array.from(ev.target.files ?? []));
                  ev.target.value = "";
                }}
              />
            </label>
            {d.scenePackage && (
              <button onClick={() => patch({ scenePackage: undefined })}>
                {tr("Detach scene")}{" "}
              </button>
            )}
            {importingScene && <p>{tr("Importing adventure…")}</p>}
          </details>
          }
          <div className="editgrid">
            <div>
              <div className="editheading">
                <h2>{tr("Cue sequence")}</h2>
                <button
                  title={tr("Add cue")}
                  onClick={() =>
                    sequence([...d.states, fresh(d.language)], d.states.length)
                  }
                >
                  <Plus />
                </button>
              </div>
              {d.states.map((v, i) => (
                <button
                  key={i}
                  className={"editcue " + (idx === i ? "current" : "")}
                  onClick={() => index(i)}
                >
                  <span className="num">{String(i + 1).padStart(2, "0")}</span>
                  <strong dir="auto">{(track?.cues[v.id]?.expectedText ?? v.expectedText) || v.id}</strong>
                </button>
              ))}
            </div>
            <div className="cueform">
              <div className="between row">
                <h2>
                  {tr("Cue")} {idx + 1}
                </h2>
                <div className="row">
                  {[-1, 1].map((j) => (
                    <button
                      key={j}
                      aria-label={j < 0 ? tr("Move up") : tr("Move down")}
                      disabled={!d.states[idx + j]}
                      onClick={() => {
                        const a = d.states.slice();
                        [a[idx], a[idx + j]] = [a[idx + j], a[idx]];
                        sequence(a, idx + j);
                      }}
                    >
                      {j < 0 ? <ChevronUp /> : <ChevronDown />}
                    </button>
                  ))}
                  <button
                    aria-label={tr("Remove cue")}
                    disabled={d.states.length === 1}
                    onClick={() =>
                      sequence(
                        d.states.filter((_, i) => i !== idx),
                        Math.min(idx, d.states.length - 2),
                      )
                    }
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
              <div className="fields two">
                <label>
                  {tr("Speaker")}{" "}
                  <input
                    dir="auto"
                    value={localized?.actor ?? t.actor}
                    list={track ? undefined : "scene-speakers"}
                    onChange={(e) => editLine({ actor: e.target.value })}
                  />
                </label>
                <label>
                  {tr("Turn type")}{" "}
                  <select
                    value={t.role ?? t.kind}
                    onChange={(e) => {
                      if (e.target.value !== "announcer") {
                        turn({ role: undefined, kind: e.target.value as Turn["kind"] });
                        return;
                      }
                      const hasRecording = t.actions.some(a =>
                        ["play_video", "play_audio", "text_to_speech"].includes(a.type));
                      turn({ kind: "virtual_line", role: "announcer", actor: tr("Announcer"),
                        scriptedTurn: false, actions: hasRecording ? t.actions : [
                          ...t.actions, { type: "text_to_speech", text: t.expectedText, voice: "noa" }
                        ] });
                    }}
                  >
                    <option value="human_line">{tr("Human actor")}</option>
                    <option value="virtual_line">
                      {tr("Virtual partner")}
                    </option>
                    <option value="announcer">{tr("Announcer")}</option>
                  </select>
                </label>
              </div>
              <datalist id="scene-speakers">
                {[...new Set(d.states.map(cue => cue.actor))].map(actor => <option key={actor} value={actor} />)}
              </datalist>
              <details className="scene-import">
                <summary>{tr("Actor settings")} · {t.castActor ?? t.actor}</summary>
                {t.kind === "human_line" && <label>{tr("Caption color")}
                  <input type="color" value={captionColor(d, t)}
                    onChange={e => editCast({captionColor: e.target.value})} />
                </label>}
                {!developer && <CastingFields value={member ?? {}} change={editCast} />}
                <label>{tr("Pitch (semitones)")} <input type="number" min="-6" max="6" step="0.5"
                  value={member?.pitch ?? ""} placeholder="0"
                  onChange={e => editCast({pitch: e.target.value ? Number(e.target.value) : undefined})} /></label>
                {t.kind === "human_line" && !track && <label>{tr("Watch-mode recording")}
                  <select value={t.watchAudioAssetId ?? ""} onChange={e => turn({watchAudioAssetId: e.target.value || undefined})}>
                    <option value="">{tr("Text to speech")}</option>
                    {d.assets.filter(a => a.type === "audio").map(a => <option key={a.id} value={a.id}>{a.uri}</option>)}
                  </select>
                </label>}
              </details>
              <label>
                {tr("Script line")}{" "}
                <textarea
                  dir="auto"
                  ref={scriptLine}
                  value={localized?.expectedText ?? t.expectedText}
                  onChange={(e) => {
                    const expectedText = e.target.value;
                    if (track || t.role !== "announcer") return editLine({ expectedText });
                    turn({ expectedText, actions: t.actions.map(a =>
                      a.type === "text_to_speech" && a.text === t.expectedText
                        ? { ...a, text: expectedText, assetId: undefined, previousAssetId: developer ? a.assetId ?? a.previousAssetId : undefined } : a) });
                  }}
                />
              </label>
              {t.kind === "human_line" && (
                <div className="optional-edit">
                  <p>
                    {tr("Wrap optional words in # signs, for example")}{" "}
                    <bdi dir="rtl">#לעשות עם זה#</bdi>
                    {tr(". You can say them or leave them out.")}{" "}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      const field = scriptLine.current;
                      if (!field) return;
                      const {
                        selectionStart: start,
                        selectionEnd: end,
                        value,
                      } = field;
                      if (start === end || !value.slice(start, end).trim()) {
                        field.focus();
                        note(tr("Select words in the script line first."));
                        return;
                      }
                      editLine({
                        expectedText:
                          value.slice(0, start) +
                          "#" +
                          value.slice(start, end) +
                          "#" +
                          value.slice(end),
                      });
                      field.focus();
                    }}
                  >
                    {tr("Mark selection optional")}{" "}
                  </button>
                </div>
              )}
              <AlternativePhrasings
                key={history.revision+":"+t.id}
                values={localized ? localized.alternatives ?? [] : t.alternatives}
                onChange={(alternatives) => editLine({ alternatives })}
              />
              {t.kind === "human_line" && <p>{tr("Reach 70% coverage. Misheard words between exact matches earn half credit. A misheard ending counts when recognition finishes.")}</p>}
              <h3>{tr("Cue actions")}</h3>
              <div className="action-picker">
                <label htmlFor="cue-action-type">{tr("Action type")}</label>
                <select
                  id="cue-action-type"
                  value={actionType}
                  onChange={(e) =>
                    setActionType(e.target.value as ActionChoice)
                  }
                >
                  <option value="play_audio">{tr("Play audio")}</option>
                  <option value="text_to_speech">{tr("Text to speech")}</option>
                  <option value="show_image">{tr("Show image")}</option>
                  <option value="play_video">{tr("Play video")}</option>
                  <option value="wait">{tr("Wait")}</option>
                  {!developer && <option value="youtube">{tr("YouTube clip")}</option>}
                  <option value="scenemax">{tr("SceneMax broadcast")}</option>
                </select>
                <button type="button" onClick={addAction}>
                  <Plus />
                  {tr("Add action")}
                </button>
              </div>
              <label>
                {tr("Action timing")}{" "}
                <select
                  value={t.actionMode ?? "sequential"}
                  onChange={(e) =>
                    turn({ actionMode: e.target.value as Turn["actionMode"] })
                  }
                >
                  <option value="sequential">{tr("Run in sequence")}</option>
                  <option value="parallel">{tr("Run in parallel")}</option>
                </select>
              </label>
              {t.actions.length > 0 && (
                <table
                  className="actionlist"
                  dir="ltr"
                  aria-label={tr("Cue actions")}
                >
                  <colgroup>
                    <col className="action-type-col" />
                    <col />
                    <col className="action-order-col" />
                    <col className="action-delete-col" />
                  </colgroup>
                  <tbody>
                    {t.actions.map((a, i) => (
                      <tr key={i}>
                        <th scope="row">
                          <div className="action-content">
                            {tr(developer && a.type==="text_to_speech" ? "Speech" : a.type.replaceAll("_", " "))}
                          </div>
                        </th>
                        <td>
                          <div className="action-content">
                            {a.type === "youtube" ? (
                              <label>
                                {tr("YouTube link")}{" "}
                                <input
                                  value={a.url}
                                  placeholder="https://youtu.be/…"
                                  onChange={(e) =>
                                    turn({
                                      actions: t.actions.map((x, j) =>
                                        j === i
                                          ? { ...a, url: e.target.value }
                                          : x,
                                      ),
                                    })
                                  }
                                />
                              </label>
                            ) : a.type === "scenemax" ? (
                              <div className="fields">
                                <label>
                                  {tr("Event name")}{" "}
                                  <input
                                    list="scenemax-events"
                                    value={a.event}
                                    placeholder="animation_cue"
                                    onChange={(e) =>
                                      turn({
                                        actions: t.actions.map((x, j) =>
                                          j === i
                                            ? { ...a, event: e.target.value }
                                            : x,
                                        ),
                                      })
                                    }
                                  />
                                </label>
                                <details>
                                  <summary>{tr("Advanced settings")}</summary>
                                  <label>
                                    {tr("Message")}{" "}
                                    <input
                                      dir="auto"
                                      value={a.message}
                                      onChange={(e) =>
                                        turn({
                                          actions: t.actions.map((x, j) =>
                                            j === i
                                              ? { ...a, message: e.target.value }
                                              : x,
                                          ),
                                        })
                                      }
                                    />
                                  </label>
                                </details>
                              </div>
                            ) : a.type === "text_to_speech" ? (
                              <div>
                                {developer ? <SpeechAudio show={d} cue={t} action={a}
                                  disabled={uploadingMedia} replace={replaceSpeech}
                                  select={assetId=>turn({actions:t.actions.map(item=>item===a ? {...a,assetId,previousAssetId:assetId ? undefined : a.assetId ?? a.previousAssetId} : item)})}
                                /> : <>
                                <label>
                                  {tr("Voice")}
                                  <select
                                    value={a.voice}
                                    disabled={uploadingMedia}
                                    onChange={(e) =>
                                      turn({
                                        actions: t.actions.map((item, j) =>
                                          j === i
                                            ? {
                                                ...a,
                                                voice: e.target
                                                  .value as typeof a.voice,
                                                assetId: undefined,
                                              }
                                            : item,
                                        ),
                                      })
                                    }
                                  >
                                    {!developer && (hostedSpeech || multilingual || a.voice === "windows") && (
                                      <option value="windows">{tr(hostedSpeech ? "Studio voice for adventure language" : "Windows voice for adventure language")} ({d.language})</option>
                                    )}
                                    {!developer && (!multilingual || a.voice === "noa" || (hostedSpeech && d.language.startsWith("he"))) && <option value="noa">
                                      {tr("Noa · Hebrew")}
                                    </option>}
                                    {!developer && (!multilingual || a.voice === "omer" || (hostedSpeech && d.language.startsWith("he"))) && <option value="omer">
                                      {tr("Omer · bundled Hebrew")}
                                    </option>}
                                    {!developer && (!hostedSpeech || a.voice === "asaf") && <option value="asaf">
                                      {tr(hostedSpeech ? "Asaf (performed by Omer)" : "Asaf · Windows Hebrew")}
                                    </option>}
                                  </select>
                                </label>
                                <CastingFields value={a} inherited={member} disabled={uploadingMedia} change={patch =>
                                  turn({ actions: t.actions.map((item, j) => j === i ? { ...a, ...patch, assetId: undefined } : item) })
                                } />
                                </>}
                                {(!developer || !a.assetId) && (["speed", "pitch"] as const).map((key) => {
                                  const speed = key === "speed";
                                  const value = a[key] ?? (speed ? 1 : 0);
                                  const label = tr(
                                    speed
                                      ? "Speaking speed"
                                      : "Pitch (semitones)",
                                  );
                                  return (
                                    <label key={key}>
                                      {label} · {value}
                                      {speed ? "×" : ""}
                                      <input
                                        type="range"
                                        aria-label={label}
                                        min={speed ? 0.75 : -6}
                                        max={speed ? 1.5 : 6}
                                        step={speed ? 0.05 : 1}
                                        disabled={uploadingMedia}
                                        value={value}
                                        onChange={(e) =>
                                          turn({
                                            actions: t.actions.map((item, j) =>
                                              i === j
                                                ? {
                                                    ...a,
                                                    [key]: Number(
                                                      e.target.value,
                                                    ),
                                                    assetId: undefined,
                                                  }
                                                : item,
                                            ),
                                          })
                                        }
                                      />
                                    </label>
                                  );
                                })}
                                <label>
                                  {tr("Spoken text")}
                                  {developer && a.assetId && <small>{tr("Editing spoken text switches to live speech.")}</small>}
                                  <textarea
                                    dir="auto"
                                    maxLength={2000}
                                    value={a.text}
                                    disabled={uploadingMedia}
                                    onChange={(e) =>
                                      turn({
                                        actions: t.actions.map((item, j) =>
                                          j === i
                                            ? {
                                                ...a,
                                                text: e.target.value,
                                                previousAssetId: developer ? a.assetId ?? a.previousAssetId : undefined,
                                                assetId: undefined,
                                              }
                                            : item,
                                        ),
                                      })
                                    }
                                  />
                                </label>
                                {!developer && <button
                                  type="button"
                                  disabled={
                                    !a.text.trim() ||
                                    uploadingMedia ||
                                    !!a.assetId
                                  }
                                  onClick={() => void generateSpeech([a])}
                                >
                                  {a.assetId
                                    ? tr("Speech ready")
                                    : tr("Generate speech")}
                                </button>}
                              </div>
                            ) : "assetId" in a ? (
                              <div className="action-media">
                                {developer && a.type==="play_audio" && <SpeechAudio show={d} cue={t} action={a}
                                  disabled={uploadingMedia} replace={replaceSpeech} />}
                                <select
                                  aria-label={tr("Media file")}
                                  value={a.assetId}
                                  onChange={(e) =>
                                    turn({
                                      actions: t.actions.map((item, j) =>
                                        i === j
                                          ? { ...a, assetId: e.target.value }
                                          : item,
                                      ),
                                    })
                                  }
                                >
                                  <option value="" disabled>
                                    {tr("Choose from library")}
                                  </option>
                                  {d.assets
                                    .filter(
                                      (asset) =>
                                        asset.type === mediaTypes[a.type],
                                    )
                                    .map((asset) => (
                                      <option key={asset.id} value={asset.id}>
                                        {asset.uri.split("/").at(-1)}
                                      </option>
                                    ))}
                                </select>
                                {(!developer || a.type!=="play_audio") && <label className="action-upload">
                                  {tr("Browse files…")}
                                  <input
                                    type="file"
                                    disabled={uploadingMedia}
                                    accept={mediaTypes[a.type] + "/*"}
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      e.target.value = "";
                                      if (file) void uploadActionFile(a, file);
                                    }}
                                  />
                                </label>}
                                {(a.type === "play_audio" || a.type === "play_video") && <label>{tr("Start delay (seconds)")}
                                  <input type="number" min="0" max="3600" step="0.001" value={(a.delayMs ?? 0) / 1000}
                                    onChange={e => turn({actions:t.actions.map((item,j) => j===i ? {...a, delayMs:Math.round(Number(e.target.value)*1000)} : item)})}/>
                                </label>}
                                {a.type === "show_image" && (
                                  <label className="image-duration">
                                    {tr("Image duration (seconds)")}
                                    <input
                                      type="number"
                                      min="0"
                                      max="3600"
                                      step="0.001"
                                      placeholder="0"
                                      aria-label={tr("Image duration (seconds)")}
                                      value={a.durationMs === undefined ? "" : a.durationMs / 1000}
                                      onChange={e => {
                                        const durationMs = e.target.value === "" ? undefined : Math.round(e.target.valueAsNumber * 1000);
                                        turn({ actions: t.actions.map((item, j) => i === j ? { ...a, durationMs } : item) });
                                      }}
                                    />
                                    <small>{tr("0 keeps the image visible until replaced.")}</small>
                                    {(a.durationMs ?? 0) > 0 && t.actionMode !== "parallel" && i < t.actions.length - 1 && (
                                      <small>{tr("The next action starts when this timer ends.")}</small>
                                    )}
                                  </label>
                                )}
                              </div>
                            ) : a.type === "wait" ? (
                              <label>
                                {tr("Wait (seconds)")}
                                <input
                                  type="number"
                                  min="0"
                                  max="3600"
                                  step="0.001"
                                  value={
                                    Number.isFinite(a.durationMs)
                                      ? a.durationMs / 1000
                                      : ""
                                  }
                                  onChange={(e) =>
                                    turn({
                                      actions: t.actions.map((item, j) =>
                                        i === j
                                          ? {
                                              ...a,
                                              durationMs: Math.round(
                                                e.target.valueAsNumber * 1000,
                                              ),
                                            }
                                          : item,
                                      ),
                                    })
                                  }
                                />
                              </label>
                            ) : (
                              a.event
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="action-order">
                            <button
                              type="button"
                              title={tr("Move action up")}
                              aria-label={tr("Move action up")}
                              disabled={i === 0}
                              onClick={() => moveAction(i, -1)}
                            >
                              <ChevronUp size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              title={tr("Move action down")}
                              aria-label={tr("Move action down")}
                              disabled={i === t.actions.length - 1}
                              onClick={() => moveAction(i, 1)}
                            >
                              <ChevronDown size={16} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                        <td className="action-delete">
                          <button
                            title={tr("Delete action")}
                            aria-label={tr("Delete action")}
                            onClick={() =>
                              turn({
                                actions: t.actions.filter((_, j) => j !== i),
                              })
                            }
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <button
                disabled={
                  !actionsValid ||
                  !settingsValid ||
                  !result.success ||
                  !t.actions.length
                }
                onClick={() =>
                  testing ? controller.current?.abort() : void testCue()
                }
              >
                {testing ? <Square /> : <Play />}
                {testing ? tr("Stop test") : tr("Test cue")}
              </button>
              <div className="preview" ref={visual} />
              {player.current?.stage && !testing && (
                <button
                  onClick={() => {
                    player.current?.dispose();
                    visual.current?.replaceChildren();
                    note(tr("Preview closed"));
                  }}
                >
                  {tr("Close preview")}{" "}
                </button>
              )}
              <details>
                <summary>{tr("Advanced cue settings")}</summary>
                <label>{tr("Scene entry event")}
                  <input list="scenemax-events" value={t.sceneEntryEvent ?? ""} onChange={e => turn({sceneEntryEvent:e.target.value || undefined})}/>
                </label>
                <label>
                  {tr("Cue ID")}{" "}
                  <input
                    value={t.id}
                    onChange={(e) => {
                      const v = e.target.value;
                      patch({
                        startStateId: d.startStateId === t.id ? v : d.startStateId,
                        translations: d.translations && Object.fromEntries(Object.entries(d.translations).map(([tag, track]) =>
                          [tag, {...track, cues:Object.fromEntries(Object.entries(track.cues).map(([id, line]) => [id === t.id ? v : id, line]))}])),
                        states: d.states.map((s, i) => ({
                          ...s,
                          id: i === idx ? v : s.id,
                          nextStateId:
                            s.nextStateId === t.id ? v : s.nextStateId,
                        })),
                      });
                    }}
                  />
                </label>
                <label>
                  {tr("Next cue")}{" "}
                  <select
                    value={t.nextStateId ?? ""}
                    onChange={(e) =>
                      turn({ nextStateId: e.target.value || null })
                    }
                  >
                    <option value="">{tr("End adventure")}</option>
                    {d.states.map((s) => (
                      <option key={s.id}>{s.id}</option>
                    ))}
                  </select>
                </label>
                <JsonField
                  key={t.id}
                  onValid={setActionsValid}
                  label={tr("Cue actions (JSON)")}
                  value={t.actions}
                  apply={(v) =>
                    turn({
                      actions:
                        schema.shape.states.element.shape.actions.parse(v),
                    })
                  }
                />
              </details>
            </div>
          </div>
          <details>
            <summary>
              {tr("Media library ·")} {d.assets.length} {tr("assets")}
            </summary>
            <p className="hint">
              {tr(
                "Upload matching filenames to reconnect imported media. Files stay in this browser.",
              )}{" "}
            </p>
            <button onClick={() => media.current?.click()}>
              <Upload />
              {tr("Add or reconnect media")}{" "}
            </button>
            <input
              hidden
              type="file"
              multiple
              ref={media}
              accept="audio/*,image/*,video/*"
              onChange={async (e) => {
                const files = Array.from(e.target.files ?? []);
                setUploadingMedia(true);
                e.target.value = "";
                try {
                  const assets = [...d.assets];
                  for (const f of files) {
                    const type = f.type.split("/")[0] as
                      "audio" | "image" | "video";
                    if (!["audio", "image", "video"].includes(type))
                      throw Error(tr("Unsupported file") + " " + f.name);
                    const matches = assets.filter(
                      (a) => a.uri.split("/").at(-1) === f.name,
                    );
                    if (matches.length > 1)
                      throw Error(tr("Ambiguous file mapping:") + " " + f.name);
                    let a = matches[0] ?? {
                      id: crypto.randomUUID(),
                      uri: "assets/" + f.name,
                      type,
                    };
                    if (a.type !== type) throw Error(tr("Media type mismatch"));
                    if (developer && matches.length) {
                      a = {...a,uri:"assets/"+crypto.randomUUID()+"/"+f.name};
                      assets[assets.indexOf(matches[0])]=a;
                    }
                    await (packageEditor?.putMedia ?? putMedia)(d.showId, a.uri, f);
                    if (!matches.length) assets.push(a);
                  }
                  patch({ assets });
                } catch (ex) {
                  note(String(ex));
                } finally {setUploadingMedia(false)}
              }}
            />
            {d.assets.map((a) => (
              <div className="assetrow" key={a.id}>
                <span>{a.uri}</span>
                <button
                  onClick={async () => {
                    setPreviewType(a.type);
                    setPreview(await (packageEditor?.mediaUrl ?? mediaUrl)(d, a));
                  }}
                >
                  {tr("Preview")}{" "}
                </button>
              </div>
            ))}
            {preview && (
              <div className="preview">
                {previewType === "image" ? (
                  <img src={preview} />
                ) : (
                  <video
                    src={preview}
                    controls
                    onError={() =>
                      note(
                        tr("Preview unavailable. Reconnect the matching file."),
                      )
                    }
                  />
                )}
              </div>
            )}
          </details>
          <details>
            <summary>{tr("Recognition settings")}</summary>
            <JsonField
              onValid={setSettingsValid}
              label={tr(
                "Provider, speech detection, thresholds and history weights",
              )}
              value={d.recognition}
              apply={(v) =>
                patch({ recognition: schema.shape.recognition.parse(v) })
              }
            />
          </details>
          {missing.length > 0 && (
            <div className="error">
              {tr("Reconnect missing media in the library:")}{" "}
              {missing.join(", ")}
            </div>
          )}
          {!result.success && (
            <div className="error" role="alert">
              {result.error.issues.map((v, i) => (
                <div key={i}>
                  {v.path.join(".")} {v.message}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
