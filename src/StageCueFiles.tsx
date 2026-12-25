import { installed, developer } from "./localhost";
import { tr } from "./language";
import { message } from "./language";
import { useState, useRef } from "react";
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
  async function run(fn: () => Promise<void>, exporting = false) {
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
        {tr("Open Adventure file")}
      </button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".srs"
        onChange={(e) => {
          const selected = e.target.files?.[0];
          e.target.value = "";
          if (selected) void run(async () => opened(await importSrs(selected)));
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
      {itch && !error && <small role="status">{busy
        ? "Checking roles and downloading the current SceneMax player…"
        : "Upload the ZIP as HTML on itch.io. Enable browser playback and Mobile friendly. Leave orientation on Default."}</small>}
      {!itch && busy && <small role="status">{tr("Preparing package…")}</small>}
      {error && <small role="alert">{message(error)}</small>}
    </div>
  );
}
