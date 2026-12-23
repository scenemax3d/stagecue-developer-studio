import { useId } from "react";
import { tr } from "./language";

type Casting = { elevenVoiceId?: string; delivery?: string };
export function CastingFields({ value, inherited, disabled, change }: {
  value: Casting;
  inherited?: Casting;
  disabled?: boolean;
  change: (patch: Partial<Casting>) => void;
}) {
  const list = useId();
  return <>
    <label>{tr("ElevenLabs character voice ID")}
      <input list={list} dir="ltr" value={value.elevenVoiceId ?? ""} placeholder={inherited?.elevenVoiceId}
        maxLength={20} disabled={disabled} onChange={e => change({ elevenVoiceId: e.target.value.trim() || undefined })} />
    </label>
    <datalist id={list}>
      <option value="pqHfZKP75CvOlQylNhV4">Bill · {tr("Older male voice")}</option>
      <option value="JBFqnCBsd6RMkjVDRZzb">George</option>
      <option value="Xb7hH8MSUJpSbSDYk0k2">Alice</option>
    </datalist>
    <label>{tr("Line delivery")}
      <input dir="auto" value={value.delivery ?? ""} placeholder={inherited?.delivery ?? tr("e.g. low and alert")}
        maxLength={100} disabled={disabled} onChange={e => change({ delivery: e.target.value || undefined })} />
    </label>
  </>;
}
