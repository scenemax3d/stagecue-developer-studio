import type { Show, Turn } from "./model";
import {
  alignLine,
  lineParts,
  normalize,
  displayText,
  directionPattern,
  type LinePart,
  type WordMark,
} from "./lineMatch";
export { normalize } from "./lineMatch";
export type Feedback = {
  turnId: string;
  parts: LinePart[];
  marks: WordMark[];
  alternative: boolean;
};
// The imported play keeps blocking and dialogue together for display.
export function spokenText(turn: Turn) {
  return displayText(
    turn.expectedText
      .replace(directionPattern(turn.scriptedTurn), " ")
      .replace(/\s+([.,!?])/g, "$1")
      .replace(/\s+/g, " ")
      .trim(),
  );
}
export type Hyp = {
  id: string;
  text: string;
  final: boolean;
  at: number;
  endpoint?: number;
  earlyProbe?: boolean;
  feedbackOnly?: boolean;
  decodeMs?: number;
  silenceMs?: number;
};
type History = { stateId: string; at: number; score: number; text: string };
export type Phase =
  | "IDLE"
  | "LISTENING"
  | "CANDIDATE"
  | "EXECUTING"
  | "WAITING_FOR_PLAYBACK"
  | "PAUSED"
  | "ERROR"
  | "FINISHED";
// A small spelling difference is useful evidence on a completed short utterance.
function closeWord(expected: string, heard: string) {
  if (expected === heard) return true;
  if (Math.min(expected.length, heard.length) < 4 || Math.abs(expected.length - heard.length) > 1) return false;
  let i = 0;
  while (i < expected.length && expected[i] === heard[i]) i++;
  return expected.slice(i + Number(expected.length >= heard.length)) ===
    heard.slice(i + Number(heard.length >= expected.length));
}

export class Engine {
  phase: Phase = "IDLE";
  history: History[] = [];
  id: string;
  last?: Turn;
  serial = 0;
  epoch = 0;
  armed = false;
  seen = new Set<string>();
  lastFire = -Infinity;
  hypothesis = "";
  speechCursor = 0;
  awaitingContinuation = false;
  score = 0;
  current = 0;
  context = 0;
  reason = "Ready";
  decision = 0;
  feedback?: Feedback;
  private candidates() {
    const t = this.turn;
    return [
      lineParts(t.expectedText, t.scriptedTurn),
      ...t.alternatives.map((text) => lineParts(text, t.scriptedTurn)),
    ]
      .map((parts, index) => ({ parts, alternative: index > 0 }))
      .filter((c) => c.parts.some((p) => p.kind === "word"));
  }
  expectsContinuation(text: string) {
    const fragment = normalize(text);
    return (
      !!fragment &&
      this.candidates().some(({ parts }) => {
        const { input, line, marks } = alignLine(parts, fragment);
        if (input && line.startsWith(input + " ")) return true;
        // A missed or substituted word inside a sentence need not end a long turn.
        return marks.length >= 8 && marks.at(-1) === "pending" &&
          marks.filter(mark => mark === "heard").length >= 3;
      })
    );
  }
  get spokenWordCount() {
    return this.turn.kind === "human_line" ? normalize(spokenText(this.turn)).split(" ").filter(Boolean).length : 0;
  }
  get shortSpokenCue() {
    const count = this.spokenWordCount;
    return count > 0 && count <= 3;
  }
  retryOffered = false;
  private confirmedPrefix = "";
  constructor(public show: Show) {
    this.id = show.startStateId;
  }
  get turn() {
    return this.show.states.find((s) => s.id === this.id)!;
  }
  enter(id: string) {
    this.epoch++;
    this.awaitingContinuation = false;
    this.confirmedPrefix = "";
    this.retryOffered = false;
    this.id = id;
    this.armed = true;
    this.phase = "LISTENING";
    this.hypothesis = "";
    this.score = this.current = this.context = 0;
    this.reason = "Waiting for a line";
  }
  stop() {
    this.enter(this.show.startStateId);
    this.phase = "IDLE";
    this.armed = false;
    this.history = [];
    this.seen.clear();
    this.feedback = undefined;
    this.last = undefined;
    this.lastFire = -Infinity;
  }
  pause() {
    this.epoch++;
    this.armed = false;
    this.phase = "PAUSED";
  }
  jump(id: string) {
    this.feedback = undefined;
    this.epoch++;
    this.history = [];
    this.enter(id);
  }
  accept(h: Hyp, epoch = this.epoch) {
    this.speechCursor = 0;
    if (
      !this.armed ||
      epoch !== this.epoch ||
      this.seen.has(h.id) ||
      this.turn.kind !== "human_line"
    )
      return false;
    const r = this.show.recognition,
      t = this.turn,
      fragment = normalize(h.text);
    if (!fragment) return false;
    const inputs = this.confirmedPrefix
      ? [fragment, this.confirmedPrefix + " " + fragment]
      : [fragment];
    const options = this.candidates()
      .flatMap(({ parts, alternative }) =>
        inputs.map((raw) => {
          // English ASR can spell the greeting "high". Only fold it when the
          // script calls for "hi" and the rest of this short phrase is exact.
          let aligned = alignLine(parts, raw);
          const namedGreeting = /^en\b/i.test(this.show.language) && /^hi \S+$/.test(aligned.line);
          if (namedGreeting && raw === aligned.line.replace(/^hi /, "high "))
            aligned = alignLine(parts, aligned.line);
          const words = aligned.line.split(" ");
          const short = words.length <= 2;
          const heard = raw.split(" ");
          if (short && /^en\b/i.test(this.show.language) && words.includes("flower") && heard.includes("flour")) {
            aligned = alignLine(parts, heard.map(w => w === "flour" ? "flower" : w).join(" "));
          }
          const spoken = aligned.input.split(" ");
          const shortMatch = short && h.final && !namedGreeting && (
            (words.length === spoken.length && words.every((word, i) => closeWord(word, spoken[i]))) ||
            (words.length === 2 && spoken.length <= 2 && words.some((word, i) =>
              word.length >= 3 && (spoken.length === 2 ? word === spoken[i] :
                (i === 1 || this.retryOffered || this.confirmedPrefix === fragment) && closeWord(word, spoken[0]))))
          );
          const weakEnding = h.final && !short && !namedGreeting && aligned.endingSubstitution;
          const hasEnding = aligned.marks.at(-1) === "heard" || weakEnding;
          const endingCredit = Number(weakEnding);
          const total = aligned.credits.reduce((sum, credit) => sum + credit, endingCredit);
          const fullScore = total / aligned.credits.length;
          const ending = aligned.credits.slice(Math.floor(aligned.credits.length / 2));
          // A clipped opening can be lost to the microphone. Require two actual
          // ending words before using the ending alone as evidence for a cue.
          const endingScore = ending.filter(credit => credit === 1).length >= 2
            ? ending.reduce((sum, credit) => sum + credit, endingCredit) / ending.length
            : 0;
          const score = Math.max(fullScore, endingScore);
          return {
            ...aligned,
            parts,
            alternative,
            raw,
            score,
            fullScore,
            hasEnding,
            weakEnding,
            matches: (score >= 0.7 && hasEnding) || shortMatch,
          };
        }),
      )
      .sort((a, b) => Number(b.matches) - Number(a.matches) || b.score - a.score ||
        Number(a.weakEnding) - Number(b.weakEnding) || b.fullScore - a.fullScore);
    const best = options[0];
    if (!best) return false;
    let last = best.marks.length;
    while (last && best.marks[last - 1] === "pending") last--;
    this.speechCursor = last / Math.max(1, best.marks.length);
    const input = best.input;
    this.feedback = {
      turnId: t.id,
      parts: best.parts,
      marks: best.marks,
      alternative: best.alternative,
    };
    this.awaitingContinuation = h.final && !best.matches && best.score > 0 && best.marks.at(-1) !== "heard";
    if (this.awaitingContinuation) {
      // Keep useful evidence across speech endpoints until this cue completes.
      this.confirmedPrefix = best.raw.split(" ").slice(-2 * best.marks.length).join(" ");
      this.remember(h.id);
    }
    this.hypothesis = best.raw;
    this.current = this.score = best.score;
    const prior: Turn[] = [];
    let prev = t;
    while (prior.length < r.windowSize) {
      const found = this.show.states.find((s) => s.nextStateId === prev.id);
      if (!found) break;
      prev = found;
      if (found.kind === "human_line") prior.push(found);
    }
    const recent = this.history.slice().reverse().slice(0, r.windowSize);
    let evidence = 0;
    prior.forEach((p, i) => {
      const item = recent[i];
      if (item?.stateId === p.id && h.at - item.at <= r.maxHistoryAgeMs)
        evidence +=
          item.score *
          (1 -
            (Math.max(0, h.at - item.at) / Math.max(r.maxHistoryAgeMs, 1)) *
              0.25);
    });
    this.context = prior.length ? evidence / prior.length : 0;
    this.reason = !best.matches
      ? !best.hasEnding ? "Waiting for line ending" : "Below cue threshold"
      : h.at - this.lastFire < r.cooldownMs ? "Cooldown" : "Matched";
    this.phase = this.current >= 0.45 ? "CANDIDATE" : "LISTENING";
    if (this.reason !== "Matched") return false;
    this.remember(h.id);
    this.history.push({
      stateId: t.id,
      at: h.at,
      score: this.current,
      text: t.scriptedTurn ? input : h.text,
    });
    if (this.history.length > Math.max(32, r.windowSize)) this.history.shift();
    this.lastFire = h.at;
    this.fire();
    return true;
  }
  retryLine(id: string) {
    this.remember(id);
    this.awaitingContinuation = false;
    this.confirmedPrefix = "";
    this.feedback = undefined;
    this.speechCursor = 0;
    this.retryOffered = true;
    this.reason = "Repeat the whole line";
    this.phase = "LISTENING";
  }
  private remember(id: string) {
    this.seen.add(id);
    if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value!);
  }
  fire() {
    if (!this.armed) return false;
    this.armed = false;
    this.phase = "EXECUTING";
    this.last = this.turn;
    this.serial++;
    return true;
  }
  complete(epoch: number) {
    if (epoch !== this.epoch || this.armed) return;
    if (this.turn.nextStateId) this.enter(this.turn.nextStateId);
    else {
      this.epoch++;
      this.phase = "FINISHED";
      this.armed = false;
    }
  }
}
