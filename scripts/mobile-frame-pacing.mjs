// Used only by the SceneMax WASM scheduler binding in the Android player.
export function scheduleEngineTask(scheduler, task, options) {
  const signal = options?.signal;
  if (!signal || options.delay !== undefined || document.hidden || signal.aborted)
    return scheduler.postTask(task, options);

  // Winit polls continuously. Let Chrome present the previous frame before
  // queuing the next poll, while preserving native priority and cancellation.
  return new Promise((resolve, reject) => {
    const frame = requestAnimationFrame(dispatch);
    function cleanup() {
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", abort);
      document.removeEventListener("visibilitychange", dispatch);
    }
    function abort() {
      cleanup();
      reject(signal.reason);
    }
    function dispatch() {
      cleanup();
      try { resolve(scheduler.postTask(task, options)); }
      catch (error) { reject(error); }
    }
    signal.addEventListener("abort", abort, {once: true});
    document.addEventListener("visibilitychange", dispatch);
  });
}
