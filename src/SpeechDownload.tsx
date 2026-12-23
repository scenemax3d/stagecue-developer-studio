import { language, tr } from "./language";
import type { DownloadProgress } from "./providers";

export function SpeechDownload({
  progress,
  locale,
}: {
  progress: DownloadProgress;
  locale: string;
}) {
  const percent = Math.min(
    99,
    Math.floor((progress.loaded * 100) / progress.total),
  );
  const label = tr("Downloading speech model");
  const name = new Intl.DisplayNames([language], { type: "language" }).of(
    locale.split("-")[0],
  );
  const mb = (bytes: number) => (bytes / 1000000).toFixed(1);
  return (
    <div className="speech-download">
      <strong>
        {label} · {name}
      </strong>
      <progress
        aria-label={label}
        max={progress.total}
        value={progress.loaded}
      />
      <div>
        <span dir="ltr">
          {mb(progress.loaded)} / {mb(progress.total)} MB
        </span>
        <b>{percent}%</b>
      </div>
    </div>
  );
}
