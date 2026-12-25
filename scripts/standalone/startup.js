export { OnDeviceRecognition, inputs, microphoneId, selectMicrophone, acquire } from "./input.js";

export function loadingScreen(locale, title) {
  const screen = document.createElement("div");
  screen.id = "opening";
  const bar = document.createElement("progress");
  screen.append("Preparing the stage…", bar);
  document.body.append(screen);
  return {
    update({scene, speech, retrying}) {
      if (retrying) screen.firstChild.textContent = "Reopening the stage…";
      if (scene != null) bar.value = (scene * 4 + speech) / 5;
    },
    close() { screen.remove(); }
  };
}
