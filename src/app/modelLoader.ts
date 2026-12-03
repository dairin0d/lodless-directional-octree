/**
 * Loads models through a Web Worker built from the inlined worker bundle (the build script puts
 * its source in __WORKER_SOURCE__). If workers are unavailable, the pipeline runs on the main thread.
 */
import { prepareModel, type ModelRequest, type PreparedModel } from "./modelPipeline.ts";

// eslint-disable-next-line @typescript-eslint/naming-convention -- replaced by the build script (esbuild define)
declare const __WORKER_SOURCE__: string;

let worker: Worker | null | undefined;

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const url = URL.createObjectURL(new Blob([__WORKER_SOURCE__], { type: "text/javascript" }));
    worker = new Worker(url);
  } catch {
    worker = null;
  }
  return worker;
}

export function loadModel(request: ModelRequest): Promise<PreparedModel> {
  const activeWorker = getWorker();
  if (!activeWorker) return new Promise((resolve) => setTimeout(() => resolve(prepareModel(request)), 0));
  return new Promise((resolve, reject) => {
    activeWorker.onmessage = (
      event: MessageEvent<{ ok: true; model: PreparedModel } | { ok: false; error: string }>,
    ) => {
      if (event.data.ok) resolve({ ...event.data.model, ranInWorker: true });
      else reject(new Error(event.data.error));
    };
    activeWorker.onerror = (event) => {
      // Workers blocked by the page's security policy fail here; retry on the main thread.
      event.preventDefault();
      worker = null;
      resolve(prepareModel(request));
    };
    // Send a copy of any file bytes, so the original survives a fallback to the main thread.
    const sent: ModelRequest =
      request.source.kind === "scene"
        ? request
        : { ...request, source: { ...request.source, bytes: request.source.bytes.slice(0) } };
    activeWorker.postMessage(sent, sent.source.kind === "scene" ? [] : [sent.source.bytes]);
  });
}
