import { useEffect, useRef, useState } from "react";
import { Download, Play, Square, Upload } from "lucide-react";
import { tr } from "./language";
import { castSpeech } from "./cast";
import { schema, type Show, type Turn } from "./model";
import { mediaUrl, putMedia } from "./storage";
import { speakLocal } from "./speakLocal";

type Speech = Extract<Turn["actions"][number],{type:"text_to_speech" | "play_audio"}>;
export type ReplaceSpeech = (cue:Turn, action:Speech, file:File, tag?:string) => Promise<void>;

async function validateAudio(file:File) {
  if (!file.size || (file.type && !file.type.startsWith("audio/")))
    throw Error(tr("Choose a playable audio file."));
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    await new Promise<void>((resolve,reject)=>{
      const fail = () => reject(Error(tr("Choose a playable audio file.")));
      const timer = window.setTimeout(fail,15000);
      audio.onerror = () => {clearTimeout(timer);fail()};
      audio.oncanplay = () => {clearTimeout(timer);resolve()};
      audio.preload = "auto";
      audio.src = url;
    });
  } finally {
    audio.onerror = audio.oncanplay = null;
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
}

// A new path keeps the last saved copy intact until the user saves the draft.
export async function storeRecording(show:Show, file:File) {
  const id = crypto.randomUUID();
  const asset = schema.shape.assets.element.parse({id,type:"audio",uri:"assets/"+id+"/"+file.name});
  await validateAudio(file);
  await putMedia(show.showId,asset.uri,file);
  return asset;
}

export function attachRecording(show:Show, cue:Turn, action:Speech, asset:Show["assets"][number], tag?:string):Show {
  const assetId = asset.id;
  let next = {...show,assets:[...show.assets,asset]};
  let old = action.assetId;
  if (tag) {
    if (action.type!=="text_to_speech") throw Error("Only speech can be translated here.");
    const track = show.translations![tag];
    const line = track.cues[cue.id];
    const spoken = cue.actions.filter(a=>a.type==="text_to_speech");
    old = line.speech?.[spoken.indexOf(action)]?.assetId;
    const speech = spoken.map((a,i)=>a===action ? {...line.speech?.[i],assetId,previousAssetId:undefined} : line.speech?.[i] ?? {});
    next.translations = {...show.translations,[tag]:{...track,cues:{...track.cues,[cue.id]:{...line,speech}}}};
  } else {
    next.states = show.states.map(t=>t!==cue ? t : {...t,actions:t.actions.map(a=>a===action ? {...action,assetId,previousAssetId:undefined} : a)});
  }
  // Don't include a superseded take in future exports unless another cue or language needs it.
  if (old && !next.states.some(t=>t.watchAudioAssetId===old || t.actions.some(a=>
      ("assetId" in a && a.assetId===old) || (a.type==="text_to_speech" && a.previousAssetId===old) || (a.type==="play_video" && a.soundtrackAssetId===old))) &&
      !Object.values(next.translations ?? {}).some(track=>
        Object.values(track.cues).some(line=>line.speech?.some(a=>a.assetId===old || a.previousAssetId===old)) ||
        [track.media,track.soundtracks].some(map=>map && (Object.hasOwn(map,old) || Object.values(map).includes(old!)))))
    next.assets = next.assets.filter(a=>a.id!==old);
  return next;
}

let current:AbortController|undefined;
export function SpeechAudio({show,cue,action,tag,replace,disabled,select}:{
  show:Show; cue:Turn; action:Speech; tag?:string; replace:ReplaceSpeech;
  disabled:boolean; select?:(id?:string)=>void;
}) {
  const line = tag ? show.translations![tag].cues[cue.id] : undefined;
  const translated = action.type==="text_to_speech" ? line?.speech?.[cue.actions.filter(a=>a.type==="text_to_speech").indexOf(action)] : undefined;
  const speech = action.type==="text_to_speech" ?
    castSpeech(show,cue,tag ? {...action,assetId:translated?.assetId,text:translated?.text ?? line?.expectedText ?? ""} : action)
    : {assetId:action.assetId,text:"",pitch:undefined,speed:undefined};
  const live = action.type==="text_to_speech" && !speech.assetId;
  const language = tag ?? show.language;
  const asset = show.assets.find(a=>a.id===speech.assetId);
  const previousId = tag ? translated?.previousAssetId : action.type==="text_to_speech" ? action.previousAssetId : undefined;
  const previous = live && show.assets.find(a=>a.type==="audio" && a.id===previousId);
  const filename = asset?.uri.split("/").at(-1);
  const input = useRef<HTMLInputElement>(null);
  const ref = useRef<AbortController|undefined>(undefined);
  const [playing,setPlaying] = useState(false);
  const [error,setError] = useState("");
  useEffect(()=>{
    setError("");
    return ()=>ref.current?.abort();
  },[cue.id,asset?.uri,language,speech.text,speech.pitch,speech.speed]);
  async function preview(){
    setError("");
    if (playing) return ref.current?.abort();
    current?.abort();
    const ctrl = current = ref.current = new AbortController();
    const {signal} = ctrl;
    setPlaying(true);
    signal.onabort = ()=>setPlaying(false);
    let url:string|undefined;
    try {
      if (!asset) await speakLocal(speech,language,signal);
      else {
        url = await mediaUrl(show,asset);
        signal.throwIfAborted();
        const audio = new Audio(url);
        await new Promise<void>((resolve,reject)=>{
          signal.addEventListener("abort",()=>{audio.pause();resolve()},{once:true});
          audio.onended = ()=>resolve();
          audio.onerror = ()=>reject(Error(tr("Choose a playable audio file.")));
          audio.play().catch(reject);
        });
      }
    } catch(e) {if (!signal.aborted) setError(String(e))}
    finally {
      if(url) URL.revokeObjectURL(url);
      if(current===ctrl) current=undefined;
      if(ref.current===ctrl) {ref.current=undefined;setPlaying(false)}
    }
  }
  async function download(){
    if(!asset) return;
    try {
      const a = document.createElement("a");
      a.href = await mediaUrl(show,asset);
      a.download = filename!;
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    } catch(e) {setError(String(e))}
  }
  return <section className="speech-audio" data-recorded={!!asset}>
    <strong>{tr(asset ? "Prerecorded audio" : live ? "Generated live" : "Choose a playable audio file.")}</strong>
    {asset ? <bdi title={asset.uri}>{filename}</bdi> : live && <span>{tr("Local device voice")} ({language})</span>}
    <div>
      <button type="button" disabled={disabled || (!asset && (!live || !speech.text.trim()))} onClick={preview}>
        {playing ? <Square size={15}/> : <Play size={15}/>}{tr(playing ? "Stop preview" : "Preview")}
      </button>
      <button type="button" disabled={disabled} onClick={()=>input.current?.click()}>
        <Upload size={15}/>{tr(asset ? "Replace" : "Add recording")}
      </button>
      <input type="file" accept="audio/*" hidden ref={input} onChange={async e=>{
        const file=e.target.files?.[0];
        e.target.value="";
        if(!file) return;
        ref.current?.abort();
        setError("");
        try {await replace(cue,action,file,tag)} catch(error){setError(String(error))}
      }}/>
      {asset && <button type="button" disabled={disabled} onClick={download}><Download size={15}/>{tr("Download")}</button>}
    </div>
    <small>{tr("Choose your own recording or audio from any service. Files stay on your device.")}</small>
    {asset && select && <button className="switch-live" type="button" disabled={disabled} onClick={()=>select()}>{tr("Use live voice")}</button>}
    {previous && select && <button type="button" className="restore-recording" disabled={disabled}
      onClick={()=>select(previous.id)}>
      {tr("Restore previous recording")} <bdi>({previous.uri.split("/").at(-1)})</bdi>
    </button>}
    {live && select && !tag && show.assets.some(a=>a.type==="audio") &&
      <select aria-label={tr("Voice recording")} disabled={disabled} value="" onChange={e=>select(e.target.value)}>
        <option value="" disabled>{tr("Choose from library")}</option>
        {show.assets.filter(a=>a.type==="audio").map(a=><option key={a.id} value={a.id}>{a.uri.split("/").at(-1)}</option>)}
      </select>}
    {error && <small role="alert">{error}</small>}
  </section>
}
