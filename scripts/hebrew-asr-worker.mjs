import { createOnlineRecognizer, initASRModule } from "./sherpa/index.js";

let recognizer,
  stream,
  generation = 0;
let previous = "";
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "load") {
      const module = await initASRModule(data.local?.["asr.wasm"]);
      await Promise.all(
        ["encoder", "decoder", "joiner", "tokens"].map(async (name) => {
          const file = name === "tokens" ? "tokens.txt" : name + ".int8.onnx";
          const response = data.local ? new Response(data.local[file]) : await fetch(
            new URL("./he/" + file, import.meta.url),
          );
          if (!response.ok) throw Error("Cannot load " + file);
          module.FS_createDataFile(
            "/",
            file,
            new Uint8Array(await response.arrayBuffer()),
            true,
            false,
            true,
          );
        }),
      );
      recognizer = createOnlineRecognizer(module, {
        modelConfig: {
          transducer: {
            encoder: "encoder.int8.onnx",
            decoder: "decoder.int8.onnx",
            joiner: "joiner.int8.onnx",
          },
          modelType: "zipformer2",
          debug: 0,
        },
        rule2MinTrailingSilence: 0.48,
      });
      self.postMessage({ type: "ready" });
    } else if (data.type === "reset") {
      stream?.free();
      stream = undefined;
      generation = data.generation;
      previous = "";
    } else if (data.generation === generation) {
      stream ??= recognizer.createStream();
      stream.acceptWaveform(16000, data.samples);
      while (recognizer.isReady(stream)) recognizer.decode(stream);
      const final = recognizer.isEndpoint(stream);
      const text = recognizer.getResult(stream).text;
      if (text !== previous || final) self.postMessage({ generation, text, final });
      previous = final ? "" : text;
      if (final) recognizer.reset(stream);
    }
  } catch (error) {
    self.postMessage({ type: "error", message: String(error) });
  }
};
