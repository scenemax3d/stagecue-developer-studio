import { useEffect, useState, useSyncExternalStore } from "react";
import { message, tr } from "./language";
import { microphoneId, openMicrophone, selectMicrophone, subscribeMicrophone } from "./microphone";

export function MicrophonePicker({ disabled = false, refreshKey = "", onSelect }: {
  disabled?: boolean; refreshKey?: string; onSelect?: () => void;
}) {
  const id = useSyncExternalStore(subscribeMicrophone, microphoneId);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const media = navigator.mediaDevices;
  useEffect(() => {
    let version = 0;
    async function list() {
      const current = ++version;
      try {
        const devices = await media.enumerateDevices();
        if (current === version) {
          setInputs(devices.filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default"));
          setError("");
        }
      } catch {
        if (current === version) setError("The microphone list is unavailable.");
      }
    }
    void list();
    media?.addEventListener("devicechange", list);
    return () => { ++version; media?.removeEventListener("devicechange", list); };
  }, [media, refreshKey, refresh]);
  async function reveal() {
    setBusy(true);
    try {
      const stream = await openMicrophone("");
      stream.getTracks().forEach(track => track.stop());
      setRefresh(n => n + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <div className="microphone-picker">
    <label>{tr("Microphone")}{" "}
      <select value={id} disabled={disabled || busy} onChange={e => { selectMicrophone(e.target.value); onSelect?.(); }}>
        <option value="">{tr("System default")}</option>
        {id && !inputs.some(d => d.deviceId === id) && <option value={id} disabled>{tr("Saved microphone unavailable")}</option>}
        {inputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || tr("Microphone") + " " + (i + 1)}</option>)}
      </select>
    </label>
    {media && !inputs.some(d => d.label) && <button type="button" disabled={disabled || busy} onClick={() => void reveal()}>{tr("Show available microphones")}</button>}
    {error && <small role="status">{message(error)}</small>}
  </div>;
}
