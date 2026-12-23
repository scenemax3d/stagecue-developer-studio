import { SpeechDownload } from "./SpeechDownload";
import { type DownloadProgress, studioRecognition, multilingualEdition } from "./providers";
import { MicrophonePicker } from "./MicrophonePicker";
import { tr, message } from "./language";
import { useEffect, useState } from "react";
import {
  openMicrophone,
  inputThreshold,
} from "./microphone";

export function MicrophoneControls({
  sceneLanguage,
  locked,
  activeName,
  threshold,
}: {
  sceneLanguage: string;
  locked: boolean;
  activeName: string;
  threshold: number;
}) {
  const [quiet, setQuiet] = useState(
    () => localStorage.getItem("stagecue.quietMic") === "1",
  );
  const [download,setDownload] = useState<DownloadProgress>();
  const [testing, test] = useState(false);
  const [status, setStatus] = useState("");
  const [level, setLevel] = useState(0);
  const [refresh, update] = useState(0);
  useEffect(() => {
    if (locked) {
      test(false);
      setStatus("");
      return;
    }
    if (!testing) return;
    let closed = false,
      ctx: AudioContext | undefined,
      stream: MediaStream | undefined;
    let frame = 0,
      timeout = 0;
    let recognizer: ReturnType<typeof studioRecognition> | undefined;
    function release() {
      recognizer?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx.state !== "closed") void ctx.close();
    }
    async function check() {
      try {
        setStatus(tr("Opening microphone…"));
        setLevel(0);
        if (multilingualEdition) {
          const finish = (message: string) => {
            if (closed) return;
            setStatus(message);
            test(false);
          };
          recognizer = studioRecognition({
            epoch: () => 0, gate: () => false, expectsContinuation: () => false,
            level: setLevel,
            download: progress => { if (!closed) setDownload(progress); },
            transcribing: () => {
              setStatus(tr("Transcribing…"));
              clearTimeout(timeout);
              timeout = window.setTimeout(() => finish(tr("Transcription timed out. Try again.")), 60000);
            },
            result: h => {
              if (h.final) finish(h.text || tr("No speech recognized. Try again."));
              else if (!closed && h.text) setStatus(h.text);
            },
            error: finish,
          }, { language: sceneLanguage, vadThreshold: threshold, endpointSilenceMs: 800 });
          await recognizer.start();
          if (closed) return;
          update(n => n + 1);
          setStatus(tr("Speak into") + " " + recognizer.inputName + ".");
          timeout = window.setTimeout(() => finish(tr("No speech recognized. Try again.")), 20000);
          return;
        }
        stream = await openMicrophone();
        if (closed) {
          release();
          return;
        }
        update((n) => n + 1);
        const track = stream.getAudioTracks()[0];
        ctx = new AudioContext({ sampleRate: 16000 });
        await ctx.resume();
        if (closed) return;
        const node = ctx.createAnalyser();
        node.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(node);
        const data = new Float32Array(node.fftSize);
        let peak = 0,
          last = 0;
        setStatus(tr("Speak into") + " " + track.label + ".");
        function meter(time: number) {
          if (time - last >= 80) {
            last = time;
            node.getFloatTimeDomainData(data);
            const rms = Math.sqrt(
              data.reduce((sum, n) => sum + n * n, 0) / data.length,
            );
            peak = Math.max(peak, rms);
            setLevel(rms);
          }
          frame = requestAnimationFrame(meter);
        }
        frame = requestAnimationFrame(meter);
        timeout = window.setTimeout(() => {
          setStatus(
            track.label +
              " · " +
              (peak >= inputThreshold(threshold)
                ? tr("Signal reaches the speech threshold.")
                : peak > 0.0001
                  ? tr(
                      "Signal is low. Try Quiet input or raise the Windows input volume.",
                    )
                  : tr("No signal. Check mute or select another microphone.")),
          );
          test(false);
        }, 5000);
      } catch (err) {
        if (!closed) {
          setStatus(String(err));
          test(false);
        }
      }
    }
    void check();
    return () => {
      closed = true;
      clearTimeout(timeout);
      cancelAnimationFrame(frame);
      release();
    };
  }, [testing, locked, threshold, sceneLanguage]);
  return (
    <div className="mic-controls">
      <MicrophonePicker disabled={locked} refreshKey={activeName + refresh} onSelect={() => { test(false); setStatus(""); }} />
      <label>
        <input
          type="checkbox"
          disabled={locked || testing}
          checked={quiet}
          onChange={(e) => {
            setQuiet(e.target.checked);
            localStorage.setItem(
              "stagecue.quietMic",
              e.target.checked ? "1" : "0",
            );
          }}
        />{" "}
        {tr("Quiet input")}{" "}
      </label>
      <button
        type="button"
        disabled={locked}
        onClick={() => {
          setDownload(undefined);
          if (testing) setStatus("");
          test(!testing);
        }}
      >
        {testing ? tr("Stop check") : tr("Check microphone")}
      </button>
      {testing && download && <SpeechDownload progress={download} locale={sceneLanguage}/>}
      {testing && !download && (
        <meter
          aria-label={tr("Test input level")}
          min={0}
          max={1}
          value={Math.min(
            1,
            level / Math.max(0.001, inputThreshold(threshold) * 3),
          )}
        />
      )}
      {(!testing || !download) && (activeName || status) && (
        <small role="status">
          {activeName ? tr("Listening on") + " " + activeName : message(status)}
        </small>
      )}
    </div>
  );
}
