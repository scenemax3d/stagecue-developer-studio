import type { Action, Show, Turn } from "./model";
import { spokenText } from "./engine";

export function castMember(show: Show, turn: Turn) {
  return show.cast?.find(member => member.actor === (turn.castActor ?? turn.actor));
}

export function captionColor(show: Show, turn: Turn) {
  if (turn.kind !== "human_line") return undefined;
  const chosen = castMember(show, turn)?.captionColor;
  if (chosen) return chosen;
  const speakers = new Set(show.states.filter(cue => cue.kind === "human_line").map(cue => cue.castActor ?? cue.actor));
  const index = [...speakers].indexOf(turn.castActor ?? turn.actor);
  const palette = ["#ffdc65", "#80e5ff", "#ffa8d9", "#9cf4ab", "#d2b8ff"];
  if (index < palette.length) return palette[index];
  // Spread successive hues around the wheel and keep them bright on the stage.
  const hue = (index * 137.508) * Math.PI / 180;
  return "#" + [0, -2 * Math.PI / 3, 2 * Math.PI / 3].map(offset =>
    Math.round(194 + 60 * Math.cos(hue + offset)).toString(16).padStart(2, "0")).join("");
}

// Hosted rehearsals identify the participant consistently across role and language changes.
export function hostedCaptionColor(show: Show, turn: Turn) {
  if (turn.kind === "human_line") return "#fff";
  const virtual = show.states.filter(cue => cue.kind === "virtual_line");
  const actor = (cue: Turn) => cue.castActor ?? cue.actor;
  const speakers = [...new Set([
    ...virtual.filter(cue => cue.role !== "announcer").map(actor),
    ...virtual.map(actor),
  ])];
  const index = speakers.indexOf(actor(turn));
  return ["#ffdc65", "#80e5ff", "#ffb6dc", "#aff0ae", "#d7bdff"][index]
    ?? `hsl(${(index * 137.508) % 360} 80% 80%)`;
}

export function castSpeech(show: Show, turn: Turn, action: Extract<Action, {type: "text_to_speech"}>) {
  const member = castMember(show, turn);
  if (!member) return action;
  return { ...action, elevenVoiceId: action.elevenVoiceId ?? member.elevenVoiceId,
    delivery: action.delivery ?? member.delivery, pitch: action.pitch ?? member.pitch };
}

export function watchDialogue(show: Show, turn: Turn, voice: "noa" | "windows" = "windows"): Action[] {
  const text = spokenText(turn);
  if (turn.watchAudioAssetId) return [{type: "play_audio", assetId: turn.watchAudioAssetId}];
  // The speech service accepts at most 2,000 characters per request.
  const actions: Action[] = [];
  let rest = text;
  while (rest) {
    let end = Math.min(rest.length, 2000);
    if (end < rest.length) {
      const space = rest.lastIndexOf(" ", end);
      if (space > 0) end = space;
      else if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    }
    actions.push(castSpeech(show, turn, { type: "text_to_speech", voice, text: rest.slice(0, end) }));
    rest = rest.slice(end).trimStart();
  }
  return actions;
}
