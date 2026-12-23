// Volume and timing only. No recognition or recordings during the warm-up.
export const challenges = [
  { prompt: "Say hello to the stars!", kind: "normal", praise: "Great start!" },
  {
    prompt: "Use a big voice like a lion!",
    kind: "loud",
    praise: "What a roar!",
  },
  {
    prompt: "Whisper a secret to the moon.",
    kind: "soft",
    praise: "Lovely whisper!",
  },
  {
    prompt: "Hold a long “oooh” like a ghost.",
    kind: "hold",
    praise: "Great breath!",
  },
  {
    prompt: "Say “hey” twice with a pause.",
    kind: "twice",
    praise: "Perfect rhythm!",
  },
  {
    prompt: "Give a tiny mouse a quiet voice.",
    kind: "soft",
    praise: "So gentle!",
  },
] as const;

export class VoiceChallenges {
  index = 0;
  count = 0;
  celebrating = false;
  hint = "";
  private reference = 0.025;
  private floor = 0.003;
  private peak = 0;
  private elapsed = 0;
  private voiced = 0;
  private quiet = 0;
  private second = false;
  private armed = true;

  get task() {
    return challenges[this.index];
  }
  get target() {
    const soft = this.task.kind === "soft";
    const min = soft
      ? this.floor
      : this.task.kind === "loud"
        ? Math.max(this.floor * 2.5, this.reference * 1.15)
        : Math.max(this.floor * 1.5, Math.min(0.008, this.reference * 0.3));
    const max = soft ? Math.max(this.floor * 2, this.reference * 0.55) : 1;
    return { min, max };
  }
  level(rms: number) {
    return Math.min(1, Math.sqrt(rms / (this.reference * 2)));
  }
  private advance() {
    this.index = (this.index + 1) % challenges.length;
    this.celebrating = false;
    this.voiced = this.peak = this.elapsed = 0;
    this.second = false;
    this.hint = "";
    this.armed = this.quiet >= 120;
  }
  sample(rms: number, ms: number) {
    const dt = Math.max(0, Math.min(80, ms));
    this.elapsed += dt;
    this.quiet = rms < this.floor ? this.quiet + dt : 0;
    if (this.celebrating) {
      if (this.elapsed >= 950) this.advance();
      return;
    }
    // A challenge that is too difficult for this mic never blocks the next one.
    if (this.elapsed >= 8500) {
      this.advance();
      return;
    }
    if (!this.armed) {
      if (this.quiet >= 120) this.armed = true;
      else {
        this.hint = "Pause for a moment.";
        return;
      }
    }
    const { min, max } = this.target;
    const kind = this.task.kind;
    const good = rms >= min && rms <= max;
    this.hint =
      this.elapsed > 1500 && !good
        ? rms > max
          ? "A little softer…"
          : kind === "loud"
            ? "A little louder…"
            : ""
        : "";
    if (good) {
      this.voiced += dt;
      this.peak = Math.max(rms, this.peak);
    } else if (
      (kind === "hold" && this.quiet > 120) ||
      (kind === "soft" && rms > max)
    ) {
      this.voiced = 0;
    } else if (this.quiet > 400) {
      this.voiced = 0;
    }
    const duration = kind === "hold" ? 800 : kind === "twice" ? 120 : 220;
    if (this.voiced < duration) return;
    if (kind === "twice" && !this.second) {
      this.second = true;
      this.armed = false;
      this.voiced = 0;
      return;
    }
    if (kind === "normal") {
      this.reference = Math.max(0.009, Math.min(0.1, this.peak));
      this.floor = Math.min(0.004, this.reference * 0.14);
    }
    this.count++;
    this.celebrating = true;
    this.elapsed = 0;
    this.hint = "";
  }
}
