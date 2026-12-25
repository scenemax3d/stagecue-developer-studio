import messages from "./interface-text.json";
import { sceneLabels } from "./sceneLabels";
const languages = {
  he: "עברית",
  en: "English",
  de: "Deutsch",
  es: "Español",
};
export type Language = keyof typeof languages;
declare global {
  interface Window {
    stagecueDefaultLanguage?: Language;
    stagecueDefaultShowId?: string;
  }
}
const edition = import.meta.env.VITE_STAGECUE_EDITION;
export const languageOptions = (Object.keys(languages) as Language[])
  .filter(code => edition === "hebrew" ? code === "he" : edition !== "multilingual" || code !== "he")
  .map(code => ({ code, name: languages[code] }));

function allowed(value: unknown): value is Language {
  return languageOptions.some(option => option.code === value);
}

const embedded = import.meta.env.MODE === "itch";
const saved = embedded ? null : localStorage.getItem("stagecue.interface-language");
const initial = window.stagecueDefaultLanguage;
const requestedLanguage = import.meta.env.MODE === "developer" || (import.meta.env.MODE === "hosted" && location.hash.startsWith("#play/"))
  ? new URLSearchParams(location.search).get("lang") : null;
export const galleryLanguage = allowed(requestedLanguage) ? requestedLanguage : undefined;
export let language: Language = galleryLanguage ?? (allowed(saved) ? saved : allowed(initial) ? initial : languageOptions[0].code);
function apply() {
  if (embedded) return;
  document.documentElement.lang = language;
  document.documentElement.dir = language === "he" ? "rtl" : "ltr";
  document.title = import.meta.env.MODE === "hosted" ? "Stagecue · " + tr("Rehearsal studio") : "Stagecue Developer Studio";
}
export function switchLanguage(value: Language, remember = true) {
  if (!allowed(value)) return;
  language = value;
  if (remember) localStorage.setItem("stagecue.interface-language", value);
  apply();
}
export function tr(key: string): string {
  if (import.meta.env.MODE === "developer" && Object.hasOwn(sceneLabels,key))
    return sceneLabels[key][{en:0,he:1,de:2,es:3}[language]];
  if (language === "en") return key;
  return (
    (messages as Record<string, string[]>)[key]?.[
      { he: 0, de: 1, es: 2 }[language]
    ] ?? key
  );
}
export function message(value: string): string {
  if (value.startsWith("Error: ") && language !== "en")
    return message(value.slice(7));
  const exact = tr(value);
  if (exact !== value || language === "en") return exact;
  for (const key of [
    "Rehearsal started",
    "Cue fired",
    "Selected",
    "Replay",
    "Missing file:",
    "Import failed:",
  ]) {
    if (value.startsWith(key + " "))
      return tr(key) + value.slice(key.length).split(" · ").map(tr).join(" · ");
  }
  return value;
}
if (galleryLanguage) switchLanguage(galleryLanguage);
else apply();
