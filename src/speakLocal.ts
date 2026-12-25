// Never fall back to a remote Web Speech voice.
export async function speakLocal(action: {text:string; speed?:number; pitch?:number}, language:string, signal?:AbortSignal) {
  const engine = window.speechSynthesis;
  if (engine && !engine.getVoices().length) {
    await new Promise<void>(resolve => {
      const done = () => { engine.removeEventListener("voiceschanged", done); clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, 1200);
      engine.addEventListener("voiceschanged", done);
    });
  }
  signal?.throwIfAborted();
  const voices = engine?.getVoices().filter(v => v.localService);
  const voice = voices?.find(v => v.lang === language) ??
    voices?.find(v => v.lang.split(/[-_]/)[0] === language.split("-")[0]);
  if (!voice) throw Error("No local voice for " + language + ". Install a device voice or attach a recording.");
  const utterance = new SpeechSynthesisUtterance(action.text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = action.speed ?? 1;
  utterance.pitch = 2 ** ((action.pitch ?? 0) / 12);
  return new Promise<void>((resolve,reject) => {
    function stop() { engine.cancel(); reject(signal?.reason); }
    function finish() { signal?.removeEventListener("abort",stop); }
    signal?.addEventListener("abort",stop,{once:true});
    utterance.onend = () => { finish(); resolve(); };
    utterance.onerror = e => { finish(); reject(Error("Device voice failed: " + e.error)); };
    engine.speak(utterance);
  });
}
