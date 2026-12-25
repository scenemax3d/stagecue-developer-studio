import { installed, developer } from "./localhost";
import { tr } from "./language";
import { message } from "./language";
import { canChooseFolder, chooseFolder, folderName, linkOpenedFile, saveToFolder, watchFolder } from "./saveFolder";
import { projects } from "./storage";
import { useState, useRef, useEffect } from "react";
import { importSrs, exportSrs } from "./srs";
import type { Show } from "./model";
export function StageCueFiles({
  draft,
  opened,
  disabled = false,
}: {
  draft?: Show;
  opened: (s: Show) => void;
  disabled?: boolean;
}) {
  const file = useRef<HTMLInputElement>(null),
    [itch, setItch] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [folder,setFolder] = useState<string>();
  const [status,setStatus] = useState("");
  useEffect(()=>{
    if (!developer || !canChooseFolder) return;
    const refresh = () => folderName().then(setFolder).catch(()=>setError("Cannot read the save folder. Export an Adventure File instead."));
    void refresh();
    return watchFolder(refresh);
  },[]);
  async function selectFolder(remove=false) {
    try {
      await chooseFolder(remove);
      setStatus(remove ? "Folder disconnected. Files on disk are unchanged." : "");
    } catch (error) {
      if (!(error instanceof DOMException && error.name==="AbortError")) throw error;
    }
  }
  async function run(fn: () => Promise<void>, exporting = false) {
    setStatus("");
    setItch(exporting);
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stagecue-files">
      <button disabled={busy} onClick={() => file.current?.click()}>
        {tr(developer ? "Open scene file" : "Open Adventure file")}
      </button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".srs"
        onChange={(e) => {
          const selected = e.target.files?.[0];
          e.target.value = "";
          if (selected) void run(async () => {
            const show = await importSrs(selected);
            if (developer && canChooseFolder) await linkOpenedFile(show,selected).catch(()=>{});
            opened(show);
          });
        }}
      />
      {draft && (
        <button
          disabled={busy || disabled}
          onClick={() => void run(() => exportSrs(draft))}
        >
          {tr("Export Adventure File")}
        </button>
      )}
      {draft && developer && (
        <button disabled={busy || disabled} onClick={() => void run(() => exportSrs(draft, "html"))} title="Save a single offline file with all roles and local speech models">
          Export standalone HTML
        </button>
      )}
      {draft && (installed || developer) && (
        <button disabled={busy || disabled} onClick={() => void run(() => exportSrs(draft, true), true)} title="Package all roles in their base languages. Only public player components are downloaded.">
          Export itch.io ZIP
        </button>
      )}
      {developer && canChooseFolder && <div className="save-folder">
        <button disabled={busy} onClick={()=>void run(()=>selectFolder())}>{folder ? "Change folder" : "Choose save folder"}</button>
        {folder && <>
          <strong dir="auto">{folder}</strong>
          {!draft && projects().length>0 && <button disabled={busy} onClick={()=>void run(async()=>{
            setStatus(await saveToFolder() ?? "Choose a folder first.");
          })}>Save all adventures to folder</button>}
          <button disabled={busy} onClick={()=>void run(()=>selectFolder(true))}>Disconnect</button>
        </>}
        <small>{folder ? "Click Save adventure to write a complete .srs file here. Reopen it with Open scene file." : "Without a folder, Save adventure stores changes in this browser only."}</small>
      </div>}
      {developer && !canChooseFolder && <small>Direct folder saving is unavailable here. Use Export Adventure File in Edit to save a copy on your computer.</small>}
      {status && <small role="status">{status}</small>}
      {itch && !error && <small role="status">{busy
        ? "Checking roles and downloading the current SceneMax player…"
        : "Upload the ZIP as HTML on itch.io. Enable browser playback and Mobile friendly. Leave orientation on Default."}</small>}
      {!itch && busy && <small role="status">{tr("Preparing package…")}</small>}
      {error && <small role="alert">{message(error)}</small>}
    </div>
  );
}
