import React from "react";
import {createRoot} from "react-dom/client";
import {AdventureLoading, type LoadingState} from "../../src/AdventureLoading";
import {switchLanguage, type Language} from "../../src/language";
export {OnDeviceRecognition} from "../../src/onDeviceRecognition";

// Bundle the player and warm-up together so they can hand off the same mic.
export function loadingScreen(locale: string, title: string, art?: string) {
  const code = locale.split("-")[0] as Language;
  switchLanguage(code, false);
  const host = document.createElement("div");
  host.dir = code === "he" ? "rtl" : "ltr";
  host.lang = code;
  document.body.append(host);
  const root = createRoot(host);
  const data: LoadingState = {title, art, speech: 0, scene: 0};
  let closed = false;
  function update(patch: LoadingState) {
    if (closed) return;
    Object.assign(data, patch);
    root.render(<AdventureLoading data={{...data}} covered={false} update={update}/>);
  }
  update({});
  return {update, close() {
    closed = true;
    root.unmount();
    host.remove();
  }};
}
