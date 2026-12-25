import type { Hooks } from "./providers";

async function activeWorker() {
  // ready can still refer to the previous worker when other tabs are
  // open. Only the new worker understands prepare-speech messages.
  const registration = await navigator.serviceWorker.register(
    import.meta.env.BASE_URL + "speech-cache.js?v=7",
  );
  const worker =
    registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) return;
  if (worker.state !== "activated") {
    await new Promise<void>((resolve) => {
      const changed = () => {
        if (worker.state === "activated" || worker.state === "redundant") {
          worker.removeEventListener("statechange", changed);
          resolve();
        }
      };
      worker.addEventListener("statechange", changed);
      changed();
    });
  }
  return worker.state === "activated" ? worker : undefined;
}

// Match load-runtime.mjs and the Apple mobile compressed WebGL fallback.
// Probe the device without compiling the engine or creating a game instance.
export async function prepareRuntime() {
  try {
    const apple =
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const gpu = (
      navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }
    ).gpu;
    const webgl = apple || !(await gpu?.requestAdapter().catch(() => null));
    const urls = import.meta.env.VITE_RUNTIME_URLS;
    let path = urls?.[webgl ? 1 : 0];
    if (!path) return;
    if (apple && window.DecompressionStream)
      path = path.replace(".wasm?", ".wasm.gz?");
    const worker = await activeWorker();
    worker?.postMessage({ type: "prepare-runtime", path });
  } catch {
    // The normal player fetch remains available when caching is blocked.
  }
}

// The gallery frame and the player join the same worker job. Fall back to
// normal decoder requests if storage is blocked or an older worker is active.
export async function prepareSpeech(
  language: string,
  report?: Hooks["download"],
  signal?: AbortSignal,
) {
  if (!/^(en|de|es|he)$/.test(language)) return;
  await new Promise<void>((resolve) => {
    let port: MessagePort | undefined;
    let closed = false;
    let timer = setTimeout(finish, 5000);
    function finish() {
      closed = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      port?.close();
      report?.();
      resolve();
    }
    async function join() {
      if (signal?.aborted || !navigator.serviceWorker || !window.caches)
        return finish();
      signal?.addEventListener("abort", finish, { once: true });
      const worker = await activeWorker();
      if (closed || !worker) return finish();
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }) => {
        if (data.done) return finish();
        clearTimeout(timer);
        timer = setTimeout(finish, 30000);
        if (data.total) report?.(data);
      };
      worker.postMessage({ type: "prepare-speech", language }, [channel.port2]);
    }
    void join().catch(finish);
  });
}
