type Cue = {id: string; sceneEntryEvent?: string; watchAudioAssetId?: string};
export class SpeechPerformance {
  send?: (hold: string, take: string, fallback: string, cursor: number) => void;
  private cursor = 0;
  private last = -Infinity;
  private active = false;
  follow(cue: Cue, language: string, cursor: number, now = performance.now()) {
    if (!this.send || !cue.sceneEntryEvent || !Number.isFinite(cursor)) return;
    if (cursor < 0 ? now - this.last < 180 : cursor <= this.cursor) return;
    this.last = now;
    if (cursor >= 0) this.cursor = cursor;
    this.active = true;
    const fallback = cue.id + "-" + language.split("-")[0].toLowerCase();
    this.send(cue.sceneEntryEvent, cue.watchAudioAssetId ?? fallback, fallback, cursor);
  }
  reset() {
    if (this.active) this.send?.("", "", "", -1);
    this.last = -Infinity;
    this.cursor = 0;
    this.active = false;
  }
}
