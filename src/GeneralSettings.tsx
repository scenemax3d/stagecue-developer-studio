import { developer } from "./localhost";
import { hosted } from "./localhost";
import { languageOptions, tr, type Language } from "./language";
import { useEffect, useRef, useState } from "react";
import { describe, watchGamepads, type ButtonBinding } from "./joystick";

import { MicrophonePicker } from "./MicrophonePicker";
import { AudioOutputSettings } from "./AudioOutputSettings";

export function GeneralSettings({
  locale,
  changeLanguage,
  binding,
  change,
  close,
}: {
  locale: Language;
  changeLanguage: (value: Language) => void;
  binding: ButtonBinding | null;
  change: (b: ButtonBinding | null) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [capture, setCapture] = useState(false);
  const [devices, setDevices] = useState<string[]>([]);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    let accepted = false;
    function assign(next: ButtonBinding) {
      if (!capture || accepted) return;
      accepted = true;
      change(next);
      setCapture(false);
    }
    function key(ev: KeyboardEvent) {
      if (
        !capture ||
        ev.repeat ||
        !ev.code ||
        ["Escape", "Tab"].includes(ev.code) ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey
      )
        return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      assign({ kind: "key", code: ev.code });
    }
    window.addEventListener("keydown", key, true);
    const stop = watchGamepads(assign, setDevices);
    return () => {
      stop();
      window.removeEventListener("keydown", key, true);
    };
  }, [capture, change]);
  return (
    <dialog
      className="general-settings"
      ref={dialog}
      onCancel={close}
      aria-labelledby="settings-title"
    >
      <h2 id="settings-title">{tr("General settings")}</h2>
      {languageOptions.length > 1 && (
        <label>
          {tr("System language")}{" "}
          <select
            value={locale}
            onChange={(e) => changeLanguage(e.target.value as Language)}
          >
            {languageOptions.map(({ code, name }) => (
              <option key={code} value={code} lang={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <section className="audio-output-settings">
        <MicrophonePicker />
        <small>{tr("Stagecue uses this input when you start rehearsal or retry a cue. Browser speech recognition uses the browser’s microphone.")}</small>
      </section>
      <AudioOutputSettings />
      {!hosted && !developer && <VoiceProvider />}
      <h3>{tr("Simulator cue button")}</h3>
      <p>
        {tr(
          "Assign a button on your paired joystick to fire the current cue. Remotes that send keyboard presses also work.",
        )}{" "}
      </p>
      <p aria-live="polite">
        <strong>{describe(binding)}</strong>
      </p>
      <p>
        {devices.length
          ? devices.join(", ")
          : tr(
              "If your controller is asleep, press and release a button to wake it.",
            )}
      </p>
      <p role="status">
        {capture
          ? tr(
              "Press and release the button you want to use. If this is its first press, press it again.",
            )
          : ""}
      </p>
      <div className="settings-controls">
        <button onClick={() => setCapture(!capture)}>
          {capture ? tr("Cancel assignment") : tr("Assign button")}
        </button>
        {binding && (
          <button
            onClick={() => {
              change(null);
              setCapture(false);
            }}
          >
            {tr("Clear assignment")}{" "}
          </button>
        )}
        <button onClick={close}>{tr("Done")}</button>
      </div>
    </dialog>
  );
}

function VoiceProvider() {
  const input = useRef<HTMLInputElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  async function configure(key?: string) {
    setBusy(true);
    setError(false);
    try {
      const res = await fetch("/api/voice-provider", {
        method: "POST",
        headers: {"Content-Type":"application/json", "X-Stagecue-Settings":"1"},
        body: JSON.stringify({key}),
      });
      if (!res.ok) throw Error();
      setEnabled((await res.json()).enabled);
      if (input.current) input.current.value = "";
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void configure(); }, []);
  return <section className="audio-output-settings">
    <h3>{tr("Text to speech")}</h3>
    <p>{enabled ? tr("ElevenLabs is active for this session.") : tr("Local text to speech is the default.")}</p>
    <small>{tr("Optional. ElevenLabs receives the lines you synthesize and may charge your account. Your key is cleared when Studio closes.")}</small>
    {enabled ? <button disabled={busy} onClick={() => void configure("")}>{tr("Clear key and use local voices")}</button> :
      <form autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const key = input.current?.value.trim();
        if (key) void configure(key);
      }}>
        <label>{tr("Your ElevenLabs API key")}
          <input ref={input} type="password" autoComplete="off" spellCheck={false} maxLength={512} required disabled={busy} />
        </label>
        <button type="submit" disabled={busy}>{tr("Use ElevenLabs for this session")}</button>
      </form>}
    {error && <small role="alert">{tr("Could not update speech settings.")}</small>}
  </section>;
}
