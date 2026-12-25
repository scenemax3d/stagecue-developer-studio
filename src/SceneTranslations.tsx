import { developer } from "./localhost";
import { SpeechAudio, type ReplaceSpeech } from "./SpeechAudio";
import { CastingFields } from "./CastingFields";
import { hostedSpeech } from "./speech";
import { useState } from "react";
import { tr } from "./language";
import type { Show, Translation } from "./model";

type Tracks = NonNullable<Show["translations"]>;
export function SceneTranslations({
  show,
  change, replace, disabled,
}: {
  replace: ReplaceSpeech;
  disabled: boolean;
  show: Show;
  change: (tracks: Tracks) => void;
}) {
  const tracks = show.translations ?? {};
  const tags = Object.keys(tracks);
  const [selected, select] = useState("");
  const [newTag, setTag] = useState("");
  const [error, setError] = useState("");
  const [cueId, selectCue] = useState("");
  const tag = tags.includes(selected) ? selected : tags[0];
  const track = tracks[tag];
  const cue = show.states.find((s) => s.id === cueId) ?? show.states[0];
  const line = track?.cues[cue.id] ?? { expectedText: "" };
  const update = (patch: Partial<Translation>) =>
    change({ ...tracks, [tag]: { ...track, ...patch } });
  const edit = (patch: Partial<typeof line>) =>
    update({ cues: { ...track.cues, [cue.id]: { ...line, ...patch } } });
  const spoken = cue.actions.filter((a) => a.type === "text_to_speech");
  function add() {
    let language: string;
    try {
      [language] = Intl.getCanonicalLocales(newTag.trim());
      if (!language) throw Error();
    } catch {
      setError(tr("Enter a language tag such as de-DE."));
      return;
    }
    if (
      [show.language, ...tags].some(
        (key) => key.toLowerCase() === language.toLowerCase(),
      )
    ) {
      setError(tr("This language already exists."));
      return;
    }
    change({
      ...tracks,
      [language]: {
        cues: Object.fromEntries(
          show.states.map((s) => [s.id, { expectedText: "" }]),
        ),
      },
    });
    select(language);
    setTag("");
    setError("");
  }
  return (
    <details className="scene-import">
      <summary>{tr("Adventure translations")}</summary>
      <label>
        {tr("New language tag")}{" "}
        <input
          data-native-undo=""
          placeholder="de-DE"
          value={newTag}
          onChange={(e) => setTag(e.target.value)}
        />
      </label>
      <button type="button" onClick={add}>
        {tr("Add language")}
      </button>
      {error && <p role="alert">{error}</p>}
      {track && (
        <>
          <label>
            {tr("Translation language")}{" "}
            <select
              aria-label={tr("Translation language")}
              value={tag}
              onChange={(e) => select(e.target.value)}
            >
              {tags.map((key) => (
                <option key={key}>{key}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              if (!window.confirm(tr("Remove this translation?"))) return;
              const next = { ...tracks };
              delete next[tag];
              change(next);
            }}
          >
            {tr("Remove translation")}
          </button>
          <label>
            {tr("Translated title")}{" "}
            <input
              dir="auto"
              value={track.title ?? ""}
              placeholder={show.title}
              onChange={(e) => update({ title: e.target.value || undefined })}
            />
          </label>
          <label>
            {tr("Cue")}{" "}
            <select value={cue.id} onChange={(e) => selectCue(e.target.value)}>
              {show.states.map((s, i) => (
                <option key={s.id} value={s.id}>
                  {i + 1}. {s.actor} · {s.expectedText.slice(0, 48)}
                </option>
              ))}
            </select>
          </label>
          <p dir="auto">{cue.expectedText}</p>
          <label>
            {tr("Translated actor")}{" "}
            <input
              dir="auto"
              value={line.actor ?? ""}
              placeholder={cue.actor}
              onChange={(e) => edit({ actor: e.target.value || undefined })}
            />
          </label>
          <label>
            {tr("Translated line")}{" "}
            <textarea aria-label={tr("Translated line")}
              lang={tag}
              dir="auto"
              value={line.expectedText}
              onChange={(e) => edit({ expectedText: e.target.value })}
            />
          </label>
          <label>
            {tr("Alternative phrasings (one per line)")}{" "}
            <textarea
              lang={tag}
              dir="auto"
              value={line.alternatives?.join("\n") ?? ""}
              onChange={(e) =>
                edit({
                  alternatives: e.target.value
                    ? e.target.value.split("\n")
                    : [],
                })
              }
            />
          </label>
          {spoken.map((action, i) => {
            const speech = line.speech?.[i] ?? {};
            const setSpeech = (patch: typeof speech) =>
              edit({
                speech: spoken.map((_, j) =>
                  j === i ? { ...speech, ...patch, ...(developer && "assetId" in patch && {
                    previousAssetId:patch.assetId ? undefined : speech.assetId ?? speech.previousAssetId
                  }) } : (line.speech?.[j] ?? {}),
                ),
              });
            return (
              <div className="fields" key={i}>
                <label>
                  {tr("Spoken text")} {i + 1}
                  {developer && speech.assetId && <small>{tr("Editing spoken text switches to live speech.")}</small>}
                  <textarea
                    dir="auto"
                    lang={tag}
                    placeholder={line.expectedText}
                    value={speech.text ?? ""}
                    onChange={(e) =>
                      setSpeech({ text: e.target.value || undefined, ...(developer && {assetId:undefined}) })
                    }
                  />
                </label>
                {developer ? <SpeechAudio show={show} cue={cue} tag={tag} action={action}
                  disabled={disabled} replace={replace} select={assetId=>setSpeech({assetId})} /> : <>
                <label>
                  {tr("Voice")}{" "}
                  <select
                    value={speech.voice ?? "windows"}
                    onChange={(e) =>
                      setSpeech({
                        voice: e.target.value as typeof speech.voice,
                      })
                    }
                  >
                    <option value="windows">
                      {tr(hostedSpeech ? "Studio voice for adventure language" : "Windows voice for adventure language")}
                    </option>
                    {tag.split("-")[0] === "he" &&
                      ["noa", "asaf", "omer"].filter(v => v !== "asaf" || !hostedSpeech || speech.voice === "asaf").map((v) => (
                        <option key={v} value={v}>{hostedSpeech && v === "asaf" ? tr("Asaf (performed by Omer)") : v}</option>
                      ))}
                  </select>
                </label>
                <CastingFields value={speech} inherited={spoken[i]} change={patch => setSpeech({ ...patch, assetId: undefined })} />
                </>}
                <label>
                  {tr("Voice recording")}{" "}
                  <select
                    value={speech.assetId ?? ""}
                    onChange={(e) =>
                      setSpeech({ assetId: e.target.value || undefined })
                    }
                  >
                    <option value="">
                      {tr("Synthesize in rehearsal language")}
                    </option>
                    {show.assets
                      .filter((a) => a.type === "audio")
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {developer ? a.uri.split("/").at(-1) : a.id}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
            );
          })}
          {Array.from(
            new Set(
              cue.actions.flatMap((a) =>
                a.type !== "text_to_speech" && "assetId" in a
                  ? [a.assetId]
                  : [],
              ),
            ),
          ).map((id) => (
            <label key={id}>
              {tr("Media replacement")} · {id}{" "}
              <select
                value={track.media?.[id] ?? ""}
                onChange={(e) => {
                  const media = { ...track.media };
                  if (e.target.value) media[id] = e.target.value;
                  else delete media[id];
                  update({ media });
                }}
              >
                <option value="">{tr("Use shared media")}</option>
                {show.assets
                  .filter(
                    (a) =>
                      a.type === show.assets.find((s) => s.id === id)?.type,
                  )
                  .map((a) => (
                    <option key={a.id}>{a.id}</option>
                  ))}
              </select>
            </label>
          ))}
        </>
      )}
    </details>
  );
}
