/** Web Worker entry: prepares models off the main thread (see modelPipeline.ts). */
import { prepareModel, transferables, type ModelRequest } from "./modelPipeline.ts";

const workerScope = self as unknown as {
  onmessage: (event: MessageEvent<ModelRequest>) => void;
  postMessage: (message: unknown, transfer?: ArrayBuffer[]) => void;
};

workerScope.onmessage = (event) => {
  try {
    const model = prepareModel(event.data);
    workerScope.postMessage({ ok: true, model }, transferables(model));
  } catch (error) {
    workerScope.postMessage({ ok: false, error: (error as Error).message });
  }
};
