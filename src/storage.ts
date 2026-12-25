import { developer } from "./localhost";
import { browserBlob, restoreBlob, type StoredBlob } from "./browserBlob";
import { spokenText } from "./engine";
import { hosted, localGateway } from "./localhost";
import { diskLibrary, libraryRequest, library, commitCatalog, loadCatalog } from "./diskLibrary";
import { deleteScenePackages, loadLegacyPackage, writePackage } from "./sceneLibrary";
import { schema, type Show } from "./model";
export const demo = schema.parse({
  schemaVersion: "1.0", showId: "new-script", title: "New script", version: "1",
  language: import.meta.env.VITE_STAGECUE_EDITION === "hebrew" ? "he-IL" : "en-US",
  recognition: {}, assets: [], startStateId: "start",
  states: [{id: "start", actor: "You", kind: "human_line", expectedText: "Ready.", actions: [], nextStateId: null}]
});
const defaultScripts: Show[] = [];
function storedIds(key: string): string[] {
  if (diskLibrary) return key === removedKey ? library.removed : library.deletedDefaults;
  return JSON.parse(localStorage.getItem(key) || "[]");
}
const removedKey = "stagecue.removedScenes";
const deletedDefaultsKey = "stagecue.deletedDefaults";
function allProjects(): Show[] {
  const deletedDefaults = storedIds(deletedDefaultsKey);
  const list: unknown[] = diskLibrary ? library.scripts : JSON.parse(
    localStorage.getItem("stagecue.projects") || "[]",
  );
  return [
    ...defaultScripts.filter(s => !deletedDefaults.includes(s.showId)),
    ...list.map(x => schema.parse(x)),
  ].filter((s, i, a) => a.findLastIndex((t) => t.showId === s.showId) === i);
}
export function projects(removed = false): Show[] {
  const hidden = new Set(storedIds(removedKey));
  // Old desktop releases cached gallery imports. Keep them on disk, outside
  // both library views, role selectors and direct show-ID navigation.
  const all = allProjects();
  const catalog = new Set(hosted ? [] : all.filter(s => sceneOf(s).added?.gallerySlug).map(s => sceneOf(s).id));
  return all.filter(s => !catalog.has(sceneOf(s).id) && hidden.has(sceneOf(s).id) === removed);
}
export async function setSceneRemoved(id: string, removed: boolean) {
  const hidden = new Set(storedIds(removedKey));
  if (removed) hidden.add(id);
  else hidden.delete(id);
  if (diskLibrary) return commitCatalog({removed: [...hidden]});
  localStorage.setItem(removedKey, JSON.stringify([...hidden]));
}
export function sceneOf(show: Show): NonNullable<Show["collection"]> {
  if (show.collection) return show.collection;
  return { id: show.showId, title: show.title };
}
export function sceneScripts(show: Show, list = projects()) {
  return list.filter((s) => sceneOf(s).id === sceneOf(show).id);
}
// Older files can contain different rooms per script. Apply a scene-wide room
// when the editor changes the connection, preserving older files on ordinary saves.
export function scriptsWithDraft(draft: Show) {
  const members = sceneScripts(draft);
  const previous = members.find((s) => s.showId === draft.showId);
  if (!previous) return [...members, draft];
  const changed =
    JSON.stringify(previous.sceneMax) !== JSON.stringify(draft.sceneMax);
  const listingChanged = JSON.stringify(previous.galleryListing) !== JSON.stringify(draft.galleryListing);
  return members.map(s=>developer && draft.collection ? {...s,collection:draft.collection} : s).map((s) => listingChanged ? {...s, galleryListing: draft.galleryListing} : s).map((s) =>
    s.showId === draft.showId
      ? draft
      : changed
        ? { ...s, sceneMax: draft.sceneMax }
        : s,
  );
}
// Old browser imports retained the package hash but discarded source IDs.
// Archive duplicate imports once, keeping their media and edit history recoverable.
export function archiveRepeatedImports() {
  const marker = "stagecue.imports-v2";
  if (!developer || localStorage.getItem(marker)) return;
  const hidden = new Set(storedIds(removedKey));
  const seen = new Set<string>();
  const scenes = [...new Map(projects().map(s=>[sceneOf(s).id,sceneOf(s)])).values()];
  scenes.reverse().sort((a,b)=>Date.parse(b.added?.at ?? "")-Date.parse(a.added?.at ?? ""));
  for (const scene of scenes) {
    const receipt = scene.added;
    if (receipt?.via!=="imported" || !receipt.packageHash) continue;
    if (seen.has(receipt.packageHash)) hidden.add(scene.id);
    seen.add(receipt.packageHash);
  }
  if (scenes.length) localStorage.setItem(removedKey,JSON.stringify([...hidden]));
  localStorage.setItem(marker,"1");
}

function matchingAdventure(incoming:Show) {
  const scene = sceneOf(incoming);
  const receipt = scene.added!;
  const active = projects();
  const groups = new Map<string,Show[]>();
  for (const show of active) {
    const id=sceneOf(show).id;
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id)!.push(show);
  }
  // Prefer an exported workspace ID, then exact bytes, then stable source IDs.
  // Titles and filenames alone are not reliable identifiers.
  const candidates = [...groups.values()].map(group=>{
    const prior=sceneOf(group[0]);
    const added=prior.added;
    let score=0;
    if (receipt.sourceCollection===prior.id) score=4;
    else if (receipt.packageHash && receipt.packageHash===added?.packageHash) score=3;
    else if (receipt.sourceCollection && receipt.sourceCollection===added?.sourceCollection) score=2;
    else if (!receipt.sourceCollection && !added?.sourceCollection && added?.sourceScripts &&
      JSON.stringify(receipt.sourceScripts)===JSON.stringify(added.sourceScripts) &&
      (receipt.fileName===added.fileName || scene.title===prior.title)) score=1;
    return {group,score,at:Date.parse(added?.at ?? "") || 0};
  });
  return candidates.filter(x=>x.score).sort((a,b)=>b.score-a.score || b.at-a.at)[0]?.group ?? [];
}

// Publish the entire role set in one write, only after every media file is staged.
export async function replaceBrowserImport(scripts:Show[]) {
  const previous=matchingAdventure(scripts[0]);
  if (previous.length) {
    const prior=sceneOf(previous[0]);
    for (const script of scripts) {
      const scene=script.collection!;
      scene.id=prior.id;
      if (scene.added!.sourceCollection===prior.id && prior.added?.sourceScripts) {
        // Reopening a local export should still allow importing the author's next revision.
        scene.added!.sourceCollection=prior.added.sourceCollection;
        scene.added!.sourceScripts=prior.added.sourceScripts;
        scene.added!.fileName=prior.added.fileName;
      }
    }
  }
  const replaced=new Set(previous.map(s=>s.showId));
  const updated=[...allProjects().filter(s=>!replaced.has(s.showId)),...scripts];
  localStorage.setItem("stagecue.projects",JSON.stringify(updated));
  if (previous.length) await discardImportFiles(previous).catch(()=>{});
}

export async function discardImportFiles(obsolete:Show[]) {
  const stored=allProjects();
  const tx=(await openMedia()).transaction("files","readwrite");
  for (const script of obsolete) {
    const prefix=script.showId+"/";
    if (!stored.some(s=>s.showId===script.showId || s.showId.startsWith(prefix)))
      tx.objectStore("files").delete(IDBKeyRange.bound(prefix,script.showId+"0",false,true));
  }
  await new Promise<void>((ok,fail)=>{
    tx.oncomplete=()=>ok();
    tx.onabort=()=>fail(tx.error);
  });
  const retained=new Set(stored.map(s=>s.scenePackage?.id));
  const unused=obsolete.flatMap(s=>s.scenePackage && !retained.has(s.scenePackage.id)?[s.scenePackage.id]:[]);
  await deleteScenePackages(unused);
}

// Publish the newly staged cast together, including revisions that add or drop roles.
export async function replaceImportedScene(scripts: Show[]) {
  await loadCatalog();
  const incoming = sceneOf(scripts[0]);
  const receipt = incoming.added!;
  const groups = new Map<string, Show[]>();
  for (const show of allProjects()) {
    const id = sceneOf(show).id;
    const group = groups.get(id) ?? [];
    group.push(show);
    groups.set(id, group);
  }
  const matches = [...groups.values()].filter(group => {
    if (!hosted && group.some(s => sceneOf(s).added?.gallerySlug)) return false;
    const scene = sceneOf(group[0]), prior = scene.added;
    if (receipt.gallerySlug && prior?.gallerySlug && prior.gallerySlug !== receipt.gallerySlug) return false;
    if (receipt.sourceCollection && (receipt.sourceCollection === scene.id ||
        receipt.sourceCollection === prior?.sourceCollection)) return true;
    if (prior?.packageHash === receipt.packageHash || (receipt.gallerySlug && receipt.gallerySlug === prior?.gallerySlug)) return true;
    if (receipt.fileName && prior?.fileName === receipt.fileName) return true;
    const ids = prior?.sourceScripts ?? group.map(s => s.showId).sort();
    if (JSON.stringify(ids) === JSON.stringify(receipt.sourceScripts)) return true;
    // Legacy imports discarded both the filename and the original script IDs.
    return prior?.via === "imported" && !prior.fileName && !prior.sourceScripts &&
      scene.title.trim().normalize("NFC").toLowerCase() === incoming.title.trim().normalize("NFC").toLowerCase();
  });
  const previous = matches.flat();
  const oldIds = new Set(previous.map(s => s.showId));
  const sceneIds = new Set(matches.map(group => sceneOf(group[0]).id));
  const existing = matches.at(-1);
  if (existing) {
    const scene = sceneOf(existing[0]);
    for (const show of scripts) {
      show.collection!.id = scene.id;
      show.collection!.added!.gallerySlug ??= scene.added?.gallerySlug;
    }
  }
  await commitCatalog({
    scripts: [...library.scripts.filter(s => !oldIds.has(s.showId)), ...scripts],
    removed: library.removed.filter(id => !sceneIds.has(id)),
    deletedDefaults: [...new Set([...library.deletedDefaults, ...defaultScripts.filter(s => oldIds.has(s.showId)).map(s => s.showId)])],
  });
  if (previous.length) await libraryRequest("clean", JSON.stringify({
    scripts: [...oldIds], packages: previous.flatMap(s => s.scenePackage ? [s.scenePackage.id] : []),
  }));
}

export async function saveScripts(scripts: Show[]) {
  const byId = new Map(allProjects().map((s) => [s.showId, s]));
  for (const s of scripts) byId.set(s.showId, schema.parse(s));
  const titles = new Map(
    scripts
      .filter((s) => s.collection)
      .map((s) => [s.collection!.id, s.collection!]),
  );
  const updated = [...byId.values()].map(s => {
    const collection = titles.get(sceneOf(s).id);
    return collection ? {...s, collection} : s;
  });
  if (diskLibrary) await commitCatalog({scripts: updated});
  else localStorage.setItem("stagecue.projects", JSON.stringify(updated));
}
export function save(s: Show) {
  return saveScripts(scriptsWithDraft(s));
}
let legacyDb: Promise<IDBDatabase> | undefined;
const openMedia = () => legacyDb ??= new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open("stagecue-media", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("files");
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
// Reserved per-script key outside assets/. Permanent scene deletion also
// clears this record through the existing script prefix cleanup.
export async function readEditHistory<T>(id:string) {
  const store = (await openMedia()).transaction("files").objectStore("files");
  return readRequest<T|undefined>(store.get(id+"/.history-v1"));
}
export async function writeEditHistory(id:string, timeline:unknown) {
  const tx = (await openMedia()).transaction("files","readwrite");
  tx.objectStore("files").put(timeline,id+"/.history-v1");
  await new Promise<void>((ok,fail)=>{
    tx.oncomplete=()=>ok();
    tx.onabort=()=>fail(tx.error);
  });
}

export async function hasBrowserSceneMedia(show: Show) {
  const files = (await openMedia()).transaction("files").objectStore("files");
  const complete = await Promise.all(sceneScripts(show).map(async script => {
    const prefix = script.showId + "/";
    const keys = await readRequest(files.getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff")));
    const available = new Set(keys);
    return script.assets.every(asset => available.has(prefix + asset.uri));
  }));
  return complete.every(Boolean);
}
export async function deleteLocalScene(id: string) {
  const all = allProjects();
  const members = all.filter(s => sceneOf(s).id === id);
  const remaining = all.filter(s => sceneOf(s).id !== id);
  const referenced = new Set(remaining.map(s => s.scenePackage?.id));
  const packages = new Set(members.flatMap(s => s.scenePackage ? [s.scenePackage.id] : []));
  if (diskLibrary) {
    const ids = new Set(members.map(s => s.showId));
    const defaults = defaultScripts.filter(s => ids.has(s.showId));
    await commitCatalog({
      scripts: library.scripts.filter(s => !ids.has(s.showId)),
      removed: library.removed.filter(key => key !== id),
      deletedDefaults: [...new Set([...library.deletedDefaults, ...defaults.map(s => s.showId)])],
    });
    await libraryRequest("clean", JSON.stringify({scripts:[...ids], packages:[...packages].filter(key => !referenced.has(key))}));
    return;
  }
  const tx = (await openMedia()).transaction("files", "readwrite");
  for (const s of members) {
    // All media for this script, including recordings superseded during editing.
    const prefix = s.showId + "/";
    const range = IDBKeyRange.bound(prefix, s.showId + "0", false, true);
    const store = tx.objectStore("files");
    const nested = remaining.filter(other => other.showId.startsWith(prefix));
    if (!nested.length) store.delete(range);
    else {
      const req = store.openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (!nested.some(other => String(cursor.key).startsWith(other.showId + "/")))
          store.delete(cursor.primaryKey);
        cursor.continue();
      };
    }
  }
  await new Promise<void>((ok, fail) => {
    tx.oncomplete = () => ok();
    tx.onabort = () => fail(tx.error);
  });
  await deleteScenePackages([...packages].filter(key => !referenced.has(key)));
  const ids = new Set(members.map(s => s.showId));
  const defaults = defaultScripts.filter(s => ids.has(s.showId));
  if (defaults.length) localStorage.setItem(deletedDefaultsKey, JSON.stringify(
    [...new Set([...storedIds(deletedDefaultsKey), ...defaults.map(s => s.showId)])]
  ));
  const saved: Show[] = JSON.parse(localStorage.getItem("stagecue.projects") || "[]");
  localStorage.setItem("stagecue.projects", JSON.stringify(saved.filter(s => !ids.has(s.showId))));
  await setSceneRemoved(id, false);
}
export async function putMedia(showId: string, uri: string, file: File) {
  if (diskLibrary) {
    await libraryRequest("putMedia", file, {id:showId, uri, type:file.type});
    return;
  }
  const record = await browserBlob(file);
  const tx = (await openMedia()).transaction("files", "readwrite");
  tx.objectStore("files").put(record, showId + "/" + uri);
  await new Promise<void>((ok, no) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => no(tx.error);
  });
}
export async function importMedia(showId: string, files: Map<string, Blob>) {
  if (diskLibrary) {
    for (const [uri, blob] of files) await libraryRequest("putMedia", blob, {id:showId, uri, type:blob.type});
    return;
  }
  const records = await Promise.all(Array.from(files, async ([uri, blob]) => [uri, await browserBlob(blob)] as const));
  const tx = (await openMedia()).transaction("files", "readwrite");
  for (const [uri, blob] of records)
    tx.objectStore("files").put(blob, showId + "/" + uri);
  await new Promise<void>((ok, fail) => {
    tx.oncomplete = () => ok();
    tx.onabort = () => fail(tx.error);
  });
}
export async function mediaUrl(show: Show, asset: Show["assets"][number]) {
  if (diskLibrary) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await libraryRequest("getMedia", undefined, {id:show.showId, uri:asset.uri});
        return res.ok ? URL.createObjectURL(await res.blob()) : "/" + asset.uri;
      } catch (error) {
        if (!(error instanceof TypeError) || attempt >= 2)
          throw new Error(`Could not load ${asset.uri} from the local library. ${error instanceof Error ? error.message : String(error)}`);
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }
  const req = (await openMedia())
    .transaction("files")
    .objectStore("files")
    .get(show.showId + "/" + asset.uri);
  const blob = await new Promise<StoredBlob | undefined>((ok, no) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });
  if (developer && !blob) throw Error("Missing local media: " + asset.uri);
  return blob ? URL.createObjectURL(restoreBlob(blob)) : "/" + asset.uri;
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve,reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function openDesktopLibrary() {
  if (!diskLibrary || await loadCatalog()) return;
  // Publish the catalog only after every legacy script, asset and attachment is copied.
  // A failed migration can retry without changing the original workspace.
  const scripts: Show[] = JSON.parse(localStorage.getItem("stagecue.projects") || "[]").map((s:unknown) => schema.parse(s));
  const media = await openMedia();
  const keys = await readRequest(media.transaction("files").objectStore("files").getAllKeys());
  const owners = [...new Set([...scripts, demo, ...allProjects()].map(s => s.showId))].sort((a,b) => b.length-a.length);
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const owner = owners.find(id => key.startsWith(id + "/assets/"));
    if (!owner) continue;
    const blob = restoreBlob(await readRequest<StoredBlob>(media.transaction("files").objectStore("files").get(key)));
    await libraryRequest("putMedia", blob, {id:owner, uri:key.slice(owner.length+1), type:blob.type});
  }
  for (const id of new Set(scripts.flatMap(s => s.scenePackage ? [s.scenePackage.id] : [])))
    await writePackage(id, await loadLegacyPackage(id));
  await commitCatalog({scripts, removed: JSON.parse(localStorage.getItem(removedKey) || "[]"),
    deletedDefaults: JSON.parse(localStorage.getItem(deletedDefaultsKey) || "[]")});
}
