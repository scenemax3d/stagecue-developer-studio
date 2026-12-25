import { zip, unzip, strToU8, strFromU8 } from "fflate";
import { scriptIdentity, sha256 } from "./sceneIdentity";
import { schema, type Show } from "./model";
import {
  mediaUrl,
  importMedia,
  saveScripts,
  replaceImportedScene, replaceBrowserImport, discardImportFiles,
  sceneOf,
  sceneScripts,
  scriptsWithDraft,
} from "./storage";
import { loadScene, storeSceneEntries } from "./sceneLibrary";

import { developer } from "./localhost";
import { diskLibrary, libraryRequest } from "./diskLibrary";

type Entries = Record<string, Uint8Array<ArrayBuffer>>;
const maxSize = 1024 ** 3;
async function read(url: string) {
  const res = await fetch(url);
  if (!res.ok || res.headers.get("content-type")?.includes("text/html"))
    throw Error("Missing file: " + url);
  return res;
}
export async function scriptEntries(draft: Show) {
  const show = schema.parse(draft);
  // The time this workspace received the scene belongs to the local library.
  if (show.collection) delete show.collection.added;
  for (const cue of show.states) for (const action of cue.actions)
    if (action.type==="text_to_speech") delete action.previousAssetId;
  for (const track of Object.values(show.translations ?? {}))
    for (const line of Object.values(track.cues)) for (const speech of line.speech ?? [])
      delete speech.previousAssetId;
  const entries: Entries = Object.create(null);
  const media: Record<string, string> = Object.create(null);
  for (const asset of show.assets) {
    if (Object.hasOwn(media, asset.uri)) continue;
    const url = await mediaUrl(show, asset);
    try {
      const blob = await (await read(url)).blob();
      media[asset.uri] = blob.type;
      entries[asset.uri] = new Uint8Array(await blob.arrayBuffer());
    } finally {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  }
  let sceneName: string | undefined;
  if (show.scenePackage) {
    const bundle = await loadScene(show.scenePackage.id);
    sceneName = show.scenePackage.name;
    entries["scene/game-manifest.json"] = strToU8(
      JSON.stringify(bundle.manifest),
    );
    for (const [path, blob] of bundle.assets)
      entries["scene/" + path] = new Uint8Array(await blob.arrayBuffer());
  }
  entries["show.json"] = strToU8(JSON.stringify(show));
  entries["stagecue.json"] = strToU8(
    JSON.stringify({ format: "StageCue", version: 1, media, sceneName }),
  );
  return entries;
}
export async function packageSrs(draft: Show) {
  const scene = sceneOf(draft);
  const scripts = scriptsWithDraft(draft);
  let entries: Entries = Object.create(null);
  if (scripts.length === 1) entries = await scriptEntries(draft);
  else {
    entries["stagecue.json"] = strToU8(
      JSON.stringify({
        format: "StageCue",
        version: 2,
        title: scene.title,
        scriptCount: scripts.length,
        active: scripts.findIndex((s) => s.showId === draft.showId),
      }),
    );
    for (const [i, script] of scripts.entries()) {
      for (const [path, bytes] of Object.entries(await scriptEntries(script)))
        entries["scripts/" + i + "/" + path] = bytes;
    }
  }
  if (Object.values(entries).reduce((n, v) => n + v.byteLength, 0) > maxSize)
    throw Error("StageCue package exceeds 1 GB.");
  const data = await new Promise<Uint8Array<ArrayBuffer>>((ok, fail) =>
    zip(entries, { level: 3 }, (err, bytes) =>
      err ? fail(err) : ok(bytes as Uint8Array<ArrayBuffer>),
    ),
  );
  return new Blob([data], { type: "application/zip" });
}
export async function exportSrs(draft: Show, itch: boolean | "html" = false) {
  const scene = sceneOf(draft);
  const browser = import.meta.env.MODE === "developer";
  let file = browser && itch
    ? await (await import("./browserExport")).buildPlayer(scriptsWithDraft(draft), scene.title, itch === "html")
    : await packageSrs(draft);
  if (itch && !browser) {
    const response = await fetch("/api/export-itch", {
      method: "POST", headers: {"X-Stagecue-Export": "1"}, body: file,
    });
    if (!response.ok) throw Error(await response.text());
    file = await response.blob();
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download =
    (scene.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "StageCue") + (itch === "html" ? ".html" : itch ? " - itch.io.zip" : ".srs");
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export async function importSrs(file: File, source?: {slug: string; checksum: string}, repair?: Show) {
  if (developer && navigator.locks)
    return navigator.locks.request("stagecue-browser-import",()=>unpackSrs(file,source,repair));
  if (diskLibrary)
    return navigator.locks.request("stagecue-desktop-import", () => unpackSrs(file, source));
  return unpackSrs(file, source, repair);
}
async function unpackSrs(file: File, source?: {slug: string; checksum: string}, repair?: Show) {
  let size = 0,
    invalid = false;
  const paths = new Set<string>();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const packageHash = await sha256(bytes.buffer);
  if (source && packageHash !== source.checksum) throw Error("Package checksum mismatch");
  const entries = await new Promise<Entries>((ok, fail) =>
    unzip(
      bytes,
      {
        filter: (f) => {
          if (f.name.endsWith("/")) return false;
          size += f.originalSize;
          if (
            size > maxSize ||
            paths.has(f.name) ||
            /[\\:\x00-\x1f]/.test(f.name) ||
            f.name.split("/").some((p) => !p || p === "." || p === "..")
          )
            invalid = true;
          paths.add(f.name);
          return !invalid;
        },
      },
      (err, result) =>
        err
          ? fail(err)
          : invalid
            ? fail(Error("Invalid or oversized StageCue package."))
            : ok(result as Entries),
    ),
  );
  if (!entries["stagecue.json"])
    throw Error("This file is not a StageCue package.");
  const manifest = JSON.parse(strFromU8(entries["stagecue.json"]));
  if (manifest.format !== "StageCue" || ![1, 2].includes(manifest.version))
    throw Error("Unsupported StageCue package version.");
  const collected = [];
  if (manifest.version === 1) collected.push(await readScript(entries));
  else {
    const groups = new Map<string, Entries>();
    for (const [key, val] of Object.entries(entries)) {
      const match = /^scripts\/(0|[1-9]\d*)\/(.+)$/.exec(key);
      if (!match) continue;
      if (!groups.has(match[1])) groups.set(match[1], Object.create(null));
      groups.get(match[1])![match[2]] = val;
    }
    if (
      !groups.size ||
      groups.size !== manifest.scriptCount ||
      typeof manifest.title !== "string" ||
      !manifest.title.trim()
    )
      throw Error("Invalid scene file.");
    for (let i = 0; i < groups.size; i++) {
      const part = groups.get(String(i));
      if (!part) throw Error("Invalid scene file.");
      collected.push(await readScript(part));
    }
  }
  if (repair) {
    const sources = new Map(await Promise.all(collected.map(async entry =>
      [await scriptIdentity([entry.show]), entry.files] as const)));
    const roles = await Promise.all(sceneScripts(repair).map(async script => ({
      script, files: sources.get(await scriptIdentity([script])),
    })));
    if (roles.length && roles.every(({script, files}) =>
      files && script.assets.every(asset => files.has(asset.uri)))) {
      for (const {script, files} of roles) await importMedia(script.showId, files!);
      return repair;
    }
  }
  const collection = {
    id: crypto.randomUUID(),
    added: { at: new Date().toISOString(), via: "imported", packageHash, gallerySlug: source?.slug,
      ...((developer || diskLibrary) && {
        fileName: file.name.normalize("NFC").toLowerCase(),
        sourceScripts: collected.map(({show}) => show.showId).sort(),
        sourceCollection: collected[0].show.collection?.id,
      }),
    },
    title:
      manifest.version === 2
        ? manifest.title
        : sceneOf(collected[0].show).title,
  };
  const scripts = collected.map(({ show }) =>
    schema.parse({ ...show, collection, showId: crypto.randomUUID() }),
  );
  try {
    for (const [i, s] of scripts.entries())
      await importMedia(s.showId, collected[i].files);
    if (diskLibrary) await replaceImportedScene(scripts);
    else if (developer) await replaceBrowserImport(scripts);
    else await saveScripts(scripts);
  } catch (error) {
    if (developer) await discardImportFiles(scripts).catch(()=>{});
    if (diskLibrary) await libraryRequest("clean", JSON.stringify({scripts: scripts.map(s => s.showId), packages: []}));
    throw error;
  }
  return (
    (Number.isInteger(manifest.active) && scripts[manifest.active]) ||
    scripts[0]
  );
}
async function readScript(entries: Entries) {
  if (!entries["stagecue.json"] || !entries["show.json"])
    throw Error("This file is not a StageCue package.");
  const header = JSON.parse(strFromU8(entries["stagecue.json"]));
  if (header.format !== "StageCue" || header.version !== 1)
    throw Error("Unsupported StageCue package version.");
  const show = schema.parse(JSON.parse(strFromU8(entries["show.json"])));
  const files = new Map<string, Blob>();
  for (const asset of show.assets) {
    const content = entries[asset.uri];
    if (!content) throw Error("Missing file: " + asset.uri);
    files.set(
      asset.uri,
      new Blob([content], { type: header.media?.[asset.uri] || "" }),
    );
  }
  if (header.sceneName || show.scenePackage) {
    if (!entries["scene/game-manifest.json"])
      throw Error("Missing SceneMax scene.");
    const parts = new Map<string, Blob>();
    for (const [key, value] of Object.entries(entries))
      if (key.startsWith("scene/")) parts.set(key.slice(6), new Blob([value]));
    const scene = await storeSceneEntries(
      parts,
      header.sceneName || "SceneMax",
    );
    if (show.scenePackage && scene.id !== show.scenePackage.id)
      throw Error("SceneMax scene does not match the script.");
    show.scenePackage = scene;
  }
  return { show: schema.parse(show), files };
}
