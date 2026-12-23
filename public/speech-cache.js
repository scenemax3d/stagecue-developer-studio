const name = "stagecue-speech-v1";
self.addEventListener("install", (event) =>
  event.waitUntil(self.skipWaiting()),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);
// Keep one transfer per versioned engine alive across portal navigation.
// Stream to Cache Storage rather than holding a second WASM copy in JS.
const engineCache = "stagecue-runtime-v1";
const engines = new Map();
const enginePath =
  /^\/scenemax\/(?:webgl2\/)?runtime_bg\.wasm(?:\.gz)?\?v=[a-f0-9]{8,64}$/;
async function engineStatus(path, state, fraction = 0) {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of windows)
    client.postMessage({ type: "stagecue-runtime", path, state, fraction });
}

// A trickle of bytes can keep an idle timeout alive indefinitely. Retrieve
// the static gzip in bounded ranges so a poor connection only costs one part.
// The two in-flight parts are consumed in order by the streaming decoder.
async function packedEngine(cache, path) {
  const url = path.replace(".wasm?", ".wasm.gz?");
  const size = 1024 * 1024;
  let total = 0,
    tag,
    received = 0,
    stopped = false;
  const active = new Set();
  async function part(start) {
    for (let retry = 0; ; retry++) {
      if (stopped) throw Error("Cancelled");
      const ctrl = new AbortController();
      active.add(ctrl);
      const timeout = setTimeout(() => ctrl.abort(), 10000);
      try {
        const end = total ? Math.min(start + size, total) - 1 : size - 1;
        const res = await fetch(url, {
          headers: { Range: "bytes=" + start + "-" + end },
          cache: "no-store",
          signal: ctrl.signal,
        });
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
          res.headers.get("content-range"),
        );
        if (
          res.status !== 206 ||
          !range ||
          res.headers.has("content-encoding")
        ) {
          if (res.status >= 500) throw Error("Retry range");
          return null;
        }
        if (!total) {
          total = Number(range[3]);
          tag = res.headers.get("etag");
        }
        if (
          Number(range[1]) !== start ||
          Number(range[2]) !== Math.min(total - 1, end) ||
          Number(range[3]) !== total ||
          tag !== res.headers.get("etag")
        )
          return null;
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length !== Number(range[2]) - start + 1)
          throw Error("Short range");
        received += bytes.length;
        void engineStatus(path, "loading", received / total);
        return bytes;
      } catch (error) {
        if (retry >= 2 || stopped) throw error;
        void engineStatus(path, "retry", received / total);
      } finally {
        clearTimeout(timeout);
        ctrl.abort();
        active.delete(ctrl);
      }
    }
  }
  try {
    const first = await part(0);
    if (!first) return false;
    const queue = [Promise.resolve(first)];
    let next = size;
    const compressed = new ReadableStream({
      async pull(controller) {
        const chunk = await queue.shift();
        if (!chunk) throw Error("Engine version changed");
        controller.enqueue(chunk);
        while (queue.length < 2 && next < total) {
          queue.push(part(next).catch(() => null));
          next += size;
        }
        if (!queue.length) controller.close();
      },
    });
    await cache.put(
      path,
      new Response(compressed.pipeThrough(new DecompressionStream("gzip")), {
        headers: { "Content-Type": "application/wasm" },
      }),
    );
    return true;
  } finally {
    stopped = true;
    for (const ctrl of active) ctrl.abort();
  }
}

// An idle timer covers both waiting for headers and a stalled response body.
// Keep healthy slow connections alive. Never publish a partial module.
async function transferEngine(cache, path, attempt) {
  const ctrl = new AbortController();
  const limit = setTimeout(() => ctrl.abort(), 45000);
  let timer,
    last = -Infinity;
  function heartbeat() {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), 10000);
    if (performance.now() - last > 1000) {
      last = performance.now();
      void engineStatus(path, "loading");
    }
  }
  try {
    heartbeat();
    const response = await fetch(path, {
      signal: ctrl.signal,
      cache: attempt ? "reload" : "default",
    });
    if (response.status !== 200 || !response.body)
      throw Error("Engine unavailable");
    const stream = response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          heartbeat();
          controller.enqueue(chunk);
        },
      }),
      { signal: ctrl.signal },
    );
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    await cache.put(path, new Response(stream, { headers }));
  } finally {
    clearTimeout(timer);
    clearTimeout(limit);
    ctrl.abort();
  }
}
async function cacheEngine(path) {
  const cache = await caches.open(engineCache);
  if (await cache.match(path, { ignoreVary: true })) return;
  const packed =
    self.DecompressionStream &&
    path.includes(".wasm?") &&
    (await packedEngine(cache, path).catch(() => false));
  if (!packed)
    for (let attempt = 0; ; attempt++) {
      try {
        await transferEngine(cache, path, attempt);
        break;
      } catch (error) {
        if (attempt >= 2 || error.name === "QuotaExceededError") throw error;
        void engineStatus(path, "retry");
        await new Promise((resolve) =>
          setTimeout(resolve, 500 * (attempt + 1)),
        );
      }
    }
  for (const key of await cache.keys()) {
    const url = new URL(key.url);
    if (
      url.pathname === path.split("?")[0] &&
      url.pathname + url.search !== path
    )
      await cache.delete(key);
  }
}
self.addEventListener("message", (event) => {
  const { type, path } = event.data || {};
  if (
    type !== "prepare-runtime" ||
    typeof path !== "string" ||
    !enginePath.test(path)
  )
    return;
  if (!engines.has(path)) {
    const task = cacheEngine(path)
      .then(
        () => engineStatus(path, "ready"),
        () => engineStatus(path, "fallback"),
      )
      .finally(() => engines.delete(path));
    engines.set(path, task);
  }
  event.waitUntil(engines.get(path));
});
async function runtimeResponse(request, path) {
  await engines.get(path);
  const saved = await caches
    .match(request, { cacheName: engineCache, ignoreVary: true })
    .catch(() => undefined);
  return saved || fetch(request);
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const path = url.pathname + url.search;
  if (
    event.request.method === "GET" &&
    url.origin === self.location.origin &&
    enginePath.test(path) &&
    !event.request.headers.has("range")
  ) {
    event.respondWith(runtimeResponse(event.request, path));
    return;
  }
  if (
    event.request.method !== "GET" ||
    event.request.headers.has("X-Stagecue-Download") ||
    url.origin !== self.location.origin ||
    !url.pathname.startsWith("/speech-models/v1/")
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(name).catch(() => undefined);
      const saved = await cache
        ?.match(event.request, { ignoreVary: true })
        .catch(() => undefined);
      if (saved) return saved;
      const response = await fetch(event.request);
      if (cache && response.ok) {
        // Start decoding as the model arrives. The cache write can finish in parallel.
        event.waitUntil(
          cache.put(event.request, response.clone()).catch(() => {}),
        );
      }
      return response;
    })(),
  );
});

// Keep downloads alive across navigation and share them between clients.
const jobs = new Map();
self.addEventListener("message", (event) => {
  const { type, language } = event.data || {};
  const port = event.ports[0];
  if (!port || type !== "prepare-speech" || !/^(en|de|es|he)$/.test(language))
    return;
  let job = jobs.get(language);
  if (!job) {
    const ports = new Set();
    job = { ports, progress: {} };
    jobs.set(language, job);
    job.done = download(language, (progress) => {
      job.progress = progress;
      for (const client of ports) client.postMessage(progress);
    })
      .catch(() => {
        // The decoder can retry from the network if prefetch or storage fails.
      })
      .finally(() => {
        jobs.delete(language);
        for (const client of ports) client.postMessage({ done: true });
      });
  }
  job.ports.add(port);
  port.postMessage(job.progress);
  event.waitUntil(job.done);
});
async function download(language, report) {
  const assets = "/speech-models/v1/";
  const cache = await caches.open(name);
  const manifest = await fetch(assets + language + ".json");
  if (!manifest.ok) return;
  const sizes = await manifest.json();
  const missing = [];
  let total = 0;
  for (const [file, bytes] of Object.entries(sizes)) {
    const path = assets + file;
    if (await cache.match(path, { ignoreVary: true })) continue;
    total += bytes;
    missing.push(path);
  }
  if (!total) return;
  let loaded = 0;
  let lastUpdate = 0;
  report({ loaded, total });
  // Start the model alongside its decoder. A slow script should not block
  // the archive, and a failed attempt must not count the same bytes twice.
  async function getFile(path) {
    const script = path.endsWith("/vosk.js");
    let counted = 0;
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      let timer;
      function watch() {
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), 12000);
      }
      try {
        watch();
        const response = await fetch(path, {
          signal: ctrl.signal,
          priority: "low",
          cache: attempt ? "reload" : "default",
          headers: { "X-Stagecue-Download": "1" },
        });
        if (!response.ok || !response.body)
          throw Error("Speech model unavailable");
        const saving = cache.put(path, response.clone()).catch(() => {});
        const reader = response.body.getReader();
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          // Retry a trickling script once, then allow slower links to finish.
          if (!script || attempt) watch();
          received += value.byteLength;
          if (received > counted) {
            loaded += received - counted;
            counted = received;
          }
          const now = performance.now();
          if (now - lastUpdate > 80 && loaded < total) {
            report({ loaded, total });
            lastUpdate = now;
          }
        }
        clearTimeout(timer);
        await saving;
        return;
      } catch (error) {
        if (attempt) throw error;
      } finally {
        clearTimeout(timer);
        ctrl.abort();
      }
    }
  }
  async function nextFile() {
    while (missing.length) await getFile(missing.shift());
  }
  await Promise.allSettled([nextFile(), nextFile()]);
}
