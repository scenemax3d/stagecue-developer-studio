import { sha256 } from "./sceneIdentity";
import { packageSrs } from "./srs";
import { projects, sceneOf } from "./storage";
import type { Show } from "./model";

type Directory = FileSystemDirectoryHandle & {
  requestPermission(options:{mode:"readwrite"}):Promise<PermissionState>;
};
type Selection = {dir:Directory; id:string};
type Link = {name:string; hash:string};
const picker = (globalThis as {
  showDirectoryPicker?:(options:{mode:"readwrite";id:string})=>Promise<Directory>;
}).showDirectoryPicker;
export const canChooseFolder = !!picker;
const changed = "stagecue-folder-changed";
const channel = canChooseFolder && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(changed) : undefined;
channel?.addEventListener("message",()=>window.dispatchEvent(new Event(changed)));
export function watchFolder(refresh:()=>void) {
  window.addEventListener(changed,refresh);
  return () => window.removeEventListener(changed,refresh);
}

// Remember the folder handle separately from the browser project library.
function selection(update?:Selection|null) {
  return new Promise<Selection|undefined>((ok,fail)=>{
    const req = indexedDB.open("stagecue.saveFolder",1);
    req.onupgradeneeded = () => req.result.createObjectStore("settings");
    req.onerror = () => fail(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("settings", update === undefined ? "readonly":"readwrite");
      const store = tx.objectStore("settings");
      if (update === null) store.clear();
      else if (update) store.put(update,"folder");
      const read = store.get("folder");
      tx.oncomplete = () => {db.close();ok(read.result)};
      tx.onabort = () => {db.close();fail(tx.error)};
    };
  });
}
export async function folderName() {return (await selection())?.dir.name}
export async function chooseFolder(remove=false) {
  const dir = remove ? null : await picker!.call(window,{mode:"readwrite",id:"stagecue-adventures"});
  await navigator.locks.request("stagecue-save-folder",async()=>{
    const old = await selection();
    await selection(dir ? {dir,id:old && await old.dir.isSameEntry(dir) ? old.id : crypto.randomUUID()} : null);
  });
  window.dispatchEvent(new Event(changed));
  channel?.postMessage("refresh");
}
function linksKey(folder:Selection) {return "stagecue.files."+folder.id}
function links(folder:Selection):Map<string,Link> {
  return new Map(JSON.parse(localStorage.getItem(linksKey(folder)) || "[]"));
}

async function existing(dir:Directory,name:string) {
  try {return await dir.getFileHandle(name)}
  catch(e) {if(e instanceof DOMException && e.name==="NotFoundError") return; throw e}
}
async function fingerprint(blob:Blob) {return sha256(await blob.arrayBuffer())}

// Remember an explicitly opened .srs only when its name AND contents match.
// With cleared browser data this reconnects Save to the original file.
export async function linkOpenedFile(show:Show,file:File) {
  const scene = sceneOf(show);
  const hash = scene.added?.packageHash;
  if (!hash || !/\.srs$/i.test(file.name)) return;
  await navigator.locks.request("stagecue-save-folder", async()=>{
    const folder = await selection();
    if (!folder) return;
    const target = await existing(folder.dir,file.name);
    if (!target || await fingerprint(await target.getFile()) !== hash) return;
    const map = links(folder);
    if ([...map.values()].some(link=>link.name === target.name)) return;
    map.set(scene.id,{name:target.name,hash});
    localStorage.setItem(linksKey(folder),JSON.stringify([...map]));
  });
}

async function write(folder:Selection,show:Show) {
  const scene = sceneOf(show);
  const map = links(folder);
  const prior = map.get(scene.id);
  const data = await packageSrs(show);
  const hash = await fingerprint(data);
  const stem = scene.title.replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").trim().slice(0,100).replace(/[. ]+$/,"")
    .replace(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i,"_$&") || "Stagecue";
  // Keep stable filenames on rename. Never clobber unrelated or externally edited files.
  let target = prior && await existing(folder.dir,prior.name);
  if (target && prior && await fingerprint(await target.getFile()) !== prior.hash) target = undefined;
  let name = prior?.name ?? stem+".srs";
  if (!target) {
    for(let n=2;await existing(folder.dir,name);n++) name = stem+" ("+n+").srs";
    target = await folder.dir.getFileHandle(name,{create:true});
  }
  const stream = await target.createWritable();
  try {
    await stream.write(data);
    await stream.close();
  } catch(error) {
    await stream.abort().catch(()=>{});
    throw error;
  }
  map.set(scene.id,{name:target.name,hash});
  localStorage.setItem(linksKey(folder),JSON.stringify([...map]));
  return target.name;
}

export async function saveToFolder(show?:Show) {
  if (!canChooseFolder) return;
  const folder = await selection();
  if (!folder) return;
  if (await folder.dir.requestPermission({mode:"readwrite"}) !== "granted")
    throw Error("Folder access denied. Choose a folder again or export an Adventure File.");
  return navigator.locks.request("stagecue-save-folder", async()=>{
    if ((await selection())?.id !== folder.id) throw Error("Save folder changed. Try again.");
    const list = show ? [show] : [...new Map(projects().map(s=>[sceneOf(s).id,s])).values()];
    let count = 0;
    let name = "";
    for (const item of list) {
      try {name = await write(folder,item);count++}
      catch(e) {throw Error("Could not save "+sceneOf(item).title+" to "+folder.dir.name+". "+String(e))}
    }
    const result = show ? name : count+(count===1 ? " adventure" : " adventures");
    return "Saved "+result+" in "+folder.dir.name;
  });
}
