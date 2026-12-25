import {strFromU8, zip} from "fflate";
import type {Show} from "./model";
import {scriptEntries} from "./srs";
import {soloStage} from "./soloStage";

const escape = (v:string) => v.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const base = import.meta.env.BASE_URL;
const speech = "speech-models/v1/";
async function resource(path:string) {
  const response = await fetch(base + path, {credentials:"omit"});
  if (!response.ok || response.headers.get("content-type")?.includes("text/html"))
    throw Error("Could not load public player component " + path);
  const blob = await response.blob();
  // Some static servers mark .gz downloads as encoded and the browser inflates them.
  if (path.endsWith(".gz") && new Uint8Array(await blob.slice(0,1).arrayBuffer())[0] !== 31)
    return new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  return blob;
}
function cover() {
  const canvas = document.createElement("canvas");
  canvas.width = 1200; canvas.height = 630;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(550,50,10,600,300,730);
  gradient.addColorStop(0,"#258b83"); gradient.addColorStop(.65,"#173653"); gradient.addColorStop(1,"#0c152b");
  ctx.fillStyle = gradient; ctx.fillRect(0,0,1200,630);
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b ? resolve(b) : reject(Error("Cannot render cover")), "image/jpeg"));
}

// All filenames supplied by the project stay inside the local package.
export async function buildPlayer(scripts:Show[], title:string, single:boolean) {
  const files = new Map<string,Blob>();
  const index = Object.create(null) as Record<string,[string,string]>;
  const languages = new Set<string>();
  const buttons:string[] = [];
  let stageId:string|undefined;
  let handlers = new Map<string,string>();
  let artwork:Blob|undefined;
  const add = (name:string, data:Blob) => {
    if (files.has(name) || name.split("/").some(s=>!s || s===".." || s==="." || s.includes("\\")))
      throw Error("Invalid or repeated path: " + name);
    files.set(name,data);
  };
  const json = (name:string,v:unknown)=>add(name,new Blob([JSON.stringify(v)],{type:"application/json"}));
  for(const [i, show] of scripts.entries()){
    const language = show.language.split("-")[0].toLowerCase();
    if (!["he","en","de","es"].includes(language)) throw Error("No offline recognition model for "+show.language);
    languages.add(language);
    const entries = await scriptEntries(show);
    if (i && stageId!==show.scenePackage?.id) throw Error("All roles must share one stage.");
    stageId = show.scenePackage?.id;
    if (!i && stageId) {
      const manifest = JSON.parse(strFromU8(entries["scene/game-manifest.json"]));
      if (manifest.effects) throw Error("Offline WebGL exports cannot include WebGPU effects.");
      for (const path of manifest.files as string[]) {
        const bytes = entries["scene/"+(manifest.aliases?.[path] ?? path)];
        if (!path.startsWith("game/") || !bytes) throw Error("Missing stage resource "+path);
        if (path === manifest.entry) {
          const solo = soloStage(strFromU8(bytes));
          handlers = solo.handlers;
          add(path,new Blob([solo.entrySource]));
        } else {
          if (/\.(smx|code)$/i.test(path) && /\bnetwork\./i.test(strFromU8(bytes))) throw Error("Unsupported network script: "+path);
          const image = /\.(png|webp|jpe?g)$/i.test(path);
          const blob = new Blob([bytes], {type:image ? "image/"+path.split(".").pop()!.replace(/^jpg$/i,"jpeg") : ""});
          if (image && /\/sprites\//i.test(path) && blob.size>50000) artwork ??= blob;
          add(path,blob);
        }
      }
      json("stage.json",{entry:manifest.entry, files:manifest.files, handlers:Object.fromEntries(handlers),livePictures:true});
    } else if (!i) json("stage.json",{textOnly:true,handlers:{}});
    const prefix = "scripts/"+i+"/";
    const actors = new Set<string>();
    const turns = [];
    const states = new Map(show.states.map(t=>[t.id,t]));
    let id:string|null = show.startStateId;
    const check = (event:string) => {
      if (!handlers.has(event)) throw Error("Missing SceneMax handler "+event+" at cue "+id);
    };
    while(id!==null){
      const t = states.get(id);
      if (!t) throw Error("Missing or repeated cue "+id);
      states.delete(id);
      if(t.sceneEntryEvent) check(t.sceneEntryEvent);
      const actions = t.actions.map(a=>{
        if(a.type==="wait") return a;
        if(a.type==="scenemax"){check(a.event);return a;}
        if(a.type==="text_to_speech" && !a.assetId) return {speech:{text:a.text,pitch:a.pitch,speed:a.speed}};
        if(a.type==="youtube" || a.type==="emit_ws" || (a.type==="play_video" && a.soundtrackAssetId))
          throw Error("Use local media with a mixed soundtrack at cue "+id+" before exporting.");
        const asset = show.assets.find(asset=>asset.id===a.assetId);
        if (!asset || !asset.uri.startsWith("assets/") || !entries[asset.uri]) throw Error("Missing media at "+id);
        const path = prefix + asset.uri;
        if (!files.has(path)) add(path, new Blob([entries[asset.uri]],{type:asset.type+"/"+(path.split(".").pop() || "").replace(/^mp3$/i,"mpeg").replace(/^jpg$/i,"jpeg")}));
        if(a.type==="show_image"){
          artwork ??= files.get(path);
          return {image:path, durationMs:a.durationMs};
        }
        return {audio:path, video:a.type==="play_video", delayMs:"delayMs" in a?a.delayMs:0,volume:a.type==="play_audio"?a.volume:1};
      });
      const human = t.kind==="human_line";
      if(human) actors.add(t.actor);
      if(!human && !actions.length) throw Error("Add a partner action at "+id);
      turns.push({id,actor:t.actor,event:t.sceneEntryEvent,text:t.expectedText.replace(/\[[^\]]*\]/g,"").trim(),
        direction:t.expectedText.match(/\[[^\]]*\]/g)?.join(" ") || "",mode:t.actionMode,actions,
        audio:human?undefined:actions.flatMap(a=>"audio" in a && a.audio ? [a.audio] : [])[0] || true});
      id=t.nextStateId;
    }
    if(!actors.size || states.size) throw Error("Each role needs a human line and one connected cue chain.");
    const sheet = prefix+"turns.json";
    json(sheet,turns);
    buttons.push('<button value="'+i+'" lang="'+escape(show.language)+'" data-sheet="'+sheet+'">'+escape([...actors].join(" / "))+'</button>');
  }
  add("cover.jpg",artwork || await cover());
  const get = async (name:string, path:string) => add(name,await resource(path));
  const text = async (name:string)=>(await resource("export/"+name)).text();
  const [shell, boot, player, stage] = await Promise.all(["shell.txt","boot.txt","index.html.txt","stage.html.txt"].map(text));
  await get("theater.js","export/theater.js");
  await get("recognition.js","export/recognition.js");
  if(stageId) {
    await get("stage.js","export/stage.js");
    await get("engine/runtime-gzip.bin","scenemax/webgl2/runtime_bg.wasm.gz");
  }
  await get("Apache-2.0.txt",speech+"Apache-2.0.txt");
  await get(speech+"capture.js",speech+"capture.js");
  for (const lang of languages){
    if(lang==="he"){
      await get(speech+"hebrew-asr-worker.mjs","export/hebrew.js");
      for(const model of ["encoder.int8.onnx","decoder.int8.onnx","joiner.int8.onnx","tokens.txt","README.md"])
        await get(speech+"he/"+model,speech+"he/"+model);
      await get(speech+"he/asr.wasm",speech+"sherpa/prebuilt/asr.wasm");
    }else{
      if(!files.has(speech+"vosk.js")) await get(speech+"vosk.js","export/vosk.js");
      await get(speech+lang+".tgz",speech+lang+".tar.gz");
    }
  }
  const render = (s:string)=>s.replace(/__TITLE__|__VALUES__|__ROLES__/g, key=>key==="__TITLE__"?escape(title):key==="__ROLES__"?buttons.join(""):"");
  const parts:BlobPart[] = [render(shell).replace("connect-src blob:",single?"connect-src blob:":"connect-src 'self' blob:")];
  const zipFiles:Record<string,Uint8Array>={};
  const seen = new Map<string,string>();
  for(const [path,blob] of files){
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join("-");
    const n = seen.get(hash) ?? String(seen.size);
    index[path]=[n,blob.type || "application/octet-stream"];
    if(seen.has(hash)) continue;
    seen.set(hash,n);
    if(!single){zipFiles["data/"+n+".bin"]=bytes;continue;}
    for(let offset=0;offset<bytes.length;offset+=768*1024){
      const data = await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result).split(",")[1]);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob.slice(offset,offset+768*1024));
      });
      parts.push('<script type="application/octet-stream" data-part="'+n+'">',data,'</script>\n');
    }
  }
  const config=JSON.stringify({index,external:!single,player:render(player),stage}).replaceAll("<","\\u003c");
  parts.push('<script>\nconst packed = ',config,';\n(async()=>{\n',boot,'\n})().catch(error=>document.querySelector("main").textContent=String(error));</script></body></html>');
  const page=new Blob(parts,{type:"text/html"});
  if(single)return page;
  zipFiles["index.html"]=new Uint8Array(await page.arrayBuffer());
  return new Promise<Blob>((resolve,reject)=>zip(zipFiles,{level:0},(error,data)=>
    error ? reject(error) : resolve(new Blob([data as Uint8Array<ArrayBuffer>],{type:"application/zip"}))));
}
