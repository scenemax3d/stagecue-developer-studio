import { localGateway } from "./localhost";
import { lineParts } from "./lineMatch";
import { youtubeEmbed } from "./youtube";
import { z } from "zod";
const id = z.string().trim().min(1);
const score = z.number().min(0).max(1);
const ms = z.number().int().min(0).max(3600000);
export const recognition = z.object({
  provider: z
    .enum(["mock", "browser", "local-hebrew-asr"])
    .default("local-hebrew-asr"),
  windowSize: z.number().int().min(0).max(20).default(3),
  maxHistoryAgeMs: ms.default(30000),
  currentLineWeight: score.default(0.7),
  historyWeight: score.default(0.3),
  matchThreshold: score.default(0.82),
  minCurrentLineScore: score.default(0.65),
  requireTerminalEvidence: z.boolean().default(true),
  endpointSilenceMs: ms.min(100).default(400),
  vadThreshold: score.default(0.012),
  gateMicDuringPlayback: z.boolean().default(true),
  cooldownMs: ms.default(220),
});
const asset = z.object({
  id,
  type: z.enum(["audio", "video", "image"]),
  uri: z
    .string()
    .regex(/^assets\/(?!.*\.\.)(?!.*[\\:]).+$/, "Use an assets/ relative path"),
});
const wireText = (max: number) =>
  z
    .string()
    .refine(
      (s) => !s.includes("\0") && new TextEncoder().encode(s).length <= max,
      "Text exceeds the SceneMax packet field",
    );
const room = z.object({
  gateway: z
    .string()
    .optional()
    .transform(() => localGateway),
  projectGuid: wireText(63).refine(Boolean, "Enter a project GUID"),
  sessionId: z.number().int().min(0).max(4294967295),
  scene: wireText(127).refine(Boolean, "Enter a scene name"),
});
const casting = {
  elevenVoiceId: z.string().regex(/^[A-Za-z0-9]{20}$/).optional(),
  delivery: z.string().trim().min(1).max(100).regex(/^[^\[\]\r\n]+$/).optional(),
};
const castMember = z.object({
  actor: id,
  ...casting,
  captionColor: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  pitch: z.number().min(-6).max(6).optional(),
});
const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("youtube"),
    url: z
      .string()
      .refine((s) => !!youtubeEmbed(s), "Enter a YouTube video link"),
  }),
  z.object({
    type: z.literal("scenemax"),
    event: wireText(1189).refine(Boolean, "Enter an event name"),
    message: wireText(1189),
  }),
  z.object({
    type: z.literal("play_audio"),
    assetId: id,
    volume: score.optional(),
    delayMs: ms.optional(),
  }),
  z.object({
    type: z.literal("play_video"),
    assetId: id,
    soundtrackAssetId: id.optional(),
    delayMs: ms.optional(),
  }),
  z.object({
    type: z.literal("show_image"),
    assetId: id,
    durationMs: ms.optional(),
  }),
  z.object({
    type: z.literal("text_to_speech"),
    ...casting,
    text: id.max(2000),
    voice: z.enum(["noa", "omer", "asaf", "windows"]),
    speed: z.number().min(0.75).max(1.5).optional(),
    pitch: z.number().min(-6).max(6).optional(),
    assetId: id.optional(),
    previousAssetId: id.optional(),
  }),
  z.object({ type: z.literal("wait"), durationMs: ms }),
  z.object({
    type: z.literal("emit_ws"),
    event: id,
    payload: z.record(z.string(), z.unknown()).default({}),
  }),
]);
const state = z.object({
  id,
  kind: z.enum(["human_line", "virtual_line"]),
  role: z.literal("announcer").optional(),
  actor: id,
  castActor: id.optional(),
  watchAudioAssetId: id.optional(),
  expectedText: z.string(),
  scriptedTurn: z.boolean().optional(),
  alternatives: z.array(id).default([]),
  trigger: z
    .object({
      mode: z.literal("composite").default("composite"),
      threshold: score.optional(),
      minCurrentLineScore: score.optional(),
      requireTerminalEvidence: z.boolean().optional(),
      requireCurrentLine: z.boolean().default(true),
    })
    .default({ mode: "composite", requireCurrentLine: true }),
  sceneEntryEvent: wireText(1189).refine(Boolean).optional(),
  actionMode: z.enum(["sequential", "parallel"]).optional(),
  actions: z.array(action).default([]),
  nextStateId: id.nullable(),
});
const translatedSpeech = z.object({
  ...casting,
  text: id.max(2000).optional(),
  voice: z.enum(["noa", "omer", "asaf", "windows"]).optional(),
  assetId: id.optional(),
  previousAssetId: id.optional(),
});
const translation = z.object({
  title: id.optional(),
  cues: z.record(
    id,
    z.object({
      expectedText: z.string(),
      actor: id.optional(),
      alternatives: z.array(id).optional(),
      sceneEntryEvent: wireText(1189).refine(Boolean).optional(),
      speech: z.array(translatedSpeech).optional(),
    }),
  ),
  media: z.record(id, id).optional(),
  soundtracks: z.record(id, id).optional(),
});
export const structure = z.object({
  schemaVersion: z.literal("1.0"),
  galleryListing: z.record(z.string(), z.object({
    title: z.string().max(200),
    description: z.string().max(4000),
  })).optional(),
  showId: id,
  collection: z
    .object({
      id,
      title: id,
      added: z
        .object({
          at: z.iso.datetime(),
          via: z.enum(["created", "imported"]),
          packageHash: z.string().optional(),
          gallerySlug: z.string().optional(),
          fileName: z.string().optional(),
          sourceScripts: z.array(id).optional(),
          sourceCollection: id.optional(),
        })
        .optional(),
    })
    .optional(),
  title: id,
  language: id.default("he-IL"),
  translations: z.record(id, translation).optional(),
  version: id.default("1.0"),
  cast: z.array(castMember).optional(),
  startStateId: id,
  recognition,
  sceneViewport: z.literal("full-hd").optional(),
  sceneMax: room.optional(),
  scenePackage: z
    .object({ id: z.string().regex(/^[a-f0-9]{64}$/), name: id })
    .optional(),
  assets: z.array(asset),
  states: z.array(state).min(1),
});
export type Show = z.infer<typeof structure>;
export type Turn = Show["states"][number];
export type Action = Turn["actions"][number];
const baseSchema = structure.superRefine((s, c) => {
  const issue = (message: string) => c.addIssue({ code: "custom", message });
  if (s.scenePackage && !s.sceneMax)
    issue("The attached scene needs a SceneMax connection.");
  for (const group of [s.states, s.assets])
    if (new Set(group.map((i) => i.id)).size !== group.length)
      issue("IDs must be unique within cues and within assets.");
  if (!s.recognition.currentLineWeight)
    issue("Current line weight must be positive.");
  if (new Set(s.cast?.map(member => member.actor)).size !== (s.cast?.length ?? 0))
    issue("Each cast member needs a unique speaker name.");
  for (const t of s.states) {
    if (t.watchAudioAssetId && !s.assets.some(a => a.type === "audio" && a.id === t.watchAudioAssetId))
      issue(t.id + " has a missing watch-mode recording.");
    if (t.role === "announcer" && t.kind !== "virtual_line")
      issue(t.id + " must play announcer narration automatically.");
    if (t.kind === "human_line" && !/[\p{L}\p{N}]/u.test(t.expectedText))
      issue(t.id + " needs an actor line.");
    if (
      t.kind === "virtual_line" &&
      !t.actions.some(
        (a) =>
          a.type === "play_audio" ||
          a.type === "play_video" ||
          a.type === "text_to_speech",
      )
    )
      issue(t.id + " needs an audio, video or text-to-speech response.");
    if (
      t.kind === "human_line" &&
      t.expectedText.includes("#") &&
      !lineParts(t.expectedText, t.scriptedTurn).some((p) => p.kind === "word")
    )
      issue(t.id + " needs at least one required spoken word.");
    if (t.nextStateId && !s.states.some((n) => n.id === t.nextStateId))
      issue(t.id + " has a missing next cue.");
    if (t.sceneEntryEvent && !s.sceneMax)
      issue("Configure the SceneMax connection");
    for (const a of t.actions) {
      if (a.type === "play_video" && a.soundtrackAssetId && !s.assets.some(b => b.type === "audio" && b.id === a.soundtrackAssetId))
        issue(t.id + " has a missing video soundtrack.");
      if (a.type === "scenemax") {
        if (!s.sceneMax) issue("Configure the SceneMax connection");
        if (new TextEncoder().encode(a.event + "\0" + a.message).length > 1190)
          issue(t.id + " exceeds the SceneMax event packet limit");
      }
    }
    for (const a of t.actions)
      if (
        "assetId" in a &&
        a.assetId !== undefined &&
        !s.assets.some(
          (b) =>
            b.id === a.assetId &&
            b.type ===
              {
                text_to_speech: "audio",
                play_audio: "audio",
                play_video: "video",
                show_image: "image",
              }[a.type],
        )
      )
        issue(t.id + " has a missing or incompatible asset: " + a.assetId);
  }
  const seen = new Set<string>();
  let p: string | null = s.startStateId;
  while (p && !seen.has(p)) {
    seen.add(p);
    const t = s.states.find((n) => n.id === p);
    if (!t) {
      issue("Missing cue " + p);
      break;
    }
    p = t.nextStateId;
  }
  if (p && s.states.some((t) => t.id === p))
    issue("The MVP requires a linear sequence without cycles.");
  for (const t of s.states)
    if (!seen.has(t.id)) issue("Unreachable cue " + t.id);
});

export type Translation = z.infer<typeof translation>;

export function rehearsalShow(source: Show, language: string): Show {
  const track = source.translations?.[language];
  if (
    !Object.hasOwn(source.translations ?? {}, language) ||
    !track ||
    language === source.language
  )
    return source;
  return {
    ...source,
    title: track.title ?? source.title,
    language,
    translations: undefined,
    states: source.states.map((cue) => {
      const line = track.cues[cue.id];
      let index = 0;
      return {
        ...cue,
        expectedText: line.expectedText,
        actor: line.actor ?? cue.actor,
        castActor: cue.castActor ?? cue.actor,
        watchAudioAssetId: cue.watchAudioAssetId && track.media?.[cue.watchAudioAssetId],
        sceneEntryEvent: line.sceneEntryEvent ?? cue.sceneEntryEvent,
        alternatives: line.alternatives ?? [],
        actions: cue.actions.map((action) => {
          if (action.type === "text_to_speech") {
            const speech = line.speech?.[index++];
            return {
              ...action,
              text: speech?.text ?? line.expectedText,
              voice: speech?.voice ?? "windows",
              ...(speech?.elevenVoiceId && { elevenVoiceId: speech.elevenVoiceId }),
              ...(speech?.delivery && { delivery: speech.delivery }),
              assetId: speech?.assetId,
            };
          }
          if (action.type === "play_video" && track.soundtracks?.[action.assetId])
            return { ...action, assetId: track.media?.[action.assetId] ?? action.assetId, soundtrackAssetId: track.soundtracks[action.assetId] };
          if ("assetId" in action && track.media?.[action.assetId])
            return { ...action, assetId: track.media[action.assetId] };
          return action;
        }),
      };
    }),
  };
}

export const schema = baseSchema.superRefine((show, ctx) => {
  const locales = new Set([show.language.toLowerCase()]);
  for (const [language, track] of Object.entries(show.translations ?? {})) {
    const path = ["translations", language];
    const issue = (message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    let canonical: string;
    try {
      canonical = Intl.getCanonicalLocales(language)[0].toLowerCase();
    } catch {
      issue("Invalid translation language tag.");
      continue;
    }
    if (locales.has(canonical))
      issue("Each rehearsal language must be unique.");
    locales.add(canonical);
    if (
      Object.keys(track.cues).length !== show.states.length ||
      show.states.some((c) => !Object.hasOwn(track.cues, c.id))
    ) {
      issue("Supply a translation for every cue ID in the script.");
      continue;
    }
    for (const cue of show.states) {
      const line = track.cues[cue.id];
      if (cue.expectedText.trim() && !line.expectedText.trim())
        issue("Missing translated line for " + cue.id);
      const speech = line.speech;
      const count = cue.actions.filter(
        (a) => a.type === "text_to_speech",
      ).length;
      if (
        (speech && speech.length !== count) ||
        (count > 1 && !speech?.every((a) => a.text))
      )
        issue(
          "Translate each speech action in " + cue.id + " in playback order.",
        );
    }
    for (const [from, to] of Object.entries(track.media ?? {})) {
      const asset = show.assets.find((a) => a.id === from);
      if (
        !asset ||
        !show.assets.some((a) => a.id === to && a.type === asset.type)
      )
        issue("Incompatible translated media for " + from);
    }
    for (const [video,audio] of Object.entries(track.soundtracks ?? {}))
      if (!show.assets.some(a=>a.type==="video" && a.id===video) || !show.assets.some(a=>a.type==="audio" && a.id===audio))
        issue("Invalid translated video soundtrack for " + video);
    const localized = baseSchema.safeParse(rehearsalShow(show, language));
    if (!localized.success)
      for (const problem of localized.error.issues)
        ctx.addIssue({
          code: "custom",
          path: [...path, ...problem.path],
          message: problem.message,
        });
  }
});
