/**
 * The demo page: one canvas, switchable renderers, a control panel (lil-gui), statistics,
 * a click-to-inspect panel and the 2D explainer.
 *
 * State lives in `settings` (edited by the panel); any change calls requestRender().
 */
import GUI, { type Controller } from "lil-gui";
import { LdoModel } from "../core/decoder.ts";
import { Octree } from "../core/octree.ts";
import { SCENES } from "../core/scenes/index.ts";
import type { SortedPointCloud } from "../core/sortedPointCloud.ts";
import type { DifferenceReference, PlainFootprint, PointCloudMode } from "../gpu/pointCloudRenderer.ts";
import { OrbitCamera, type Projection } from "../render/camera.ts";
import { castRay } from "../render/rayCaster.ts";
import type { DetailSettings } from "../render/splatRenderer.ts";
import { AveragedCursor, LdoColorCursor, type VoxelLookup } from "../render/treeCursors.ts";
import { stepTableFor } from "../core/stepTable.ts";
import { FrameTimes, describeFrameTimes } from "./frameTimes.ts";
import { Explainer2D } from "./explainer2d.ts";
import { GpuView } from "./gpuView.ts";
import { explainNode, type InspectedNode } from "./inspector.ts";
import { loadModel } from "./modelLoader.ts";
import type { ModelSource, PreparedModel } from "./modelPipeline.ts";
import { SoftwareView, type SoftwareStats } from "./softwareView.ts";

type Renderer = "software" | "rayCaster" | "pointCloud" | "explainer2d";

const settings = {
  model: "embedded",
  tiled: false,
  mergeSubtrees: true,
  renderer: "software" as Renderer,
  projection: "orthographic" as Projection,
  fieldOfView: 50,
  colors: "ldo" as "ldo" | "averaged",
  channel: "color" as "color" | "normal",
  split: false,
  limitByScreenSize: true,
  maxNodePixels: 1,
  maxDepth: 7,
  occlusionCulling: true,
  pixelSize: 1,
  resolutionScale: 1,
  showDifferences: false,
  faceShading: true,
  rayView: 0,
  pointMode: "prefix" as PointCloudMode,
  plainFootprint: "voxel" as PlainFootprint,
  differenceReference: "sameDrawing" as DifferenceReference,
  redrawContinuously: false,
  /** Hides the panels, for screen recordings (key P). */
  presentation: false,
  pathSeconds: 6,
  /** Orbits the camera around the model on its own, in degrees per second. */
  /** How LDO colors find their voxel: walk up the tree, use a step table, or skip (timing only). */
  voxelLookup: "walkUp" as VoxelLookup,
  /**
   * GPU ray caster: LDO descent through the compact child table (gpuTables.ts). On by default: on a
   * GTX 1650 Ti it brought every LDO lookup to the averaged octree's time (5.9 ms vs 7.8–10.5 ms).
   */
  compactDescent: true,
  autoSpin: false,
  spinSpeed: 20,
};

/** Keyframes recorded with the "Camera path" panel. */
const cameraPath: CameraKeyframe[] = [];

// ------------------------------------------------------------------ page elements

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const softwareCanvas = byId<HTMLCanvasElement>("software-canvas");
const gpuCanvas = byId<HTMLCanvasElement>("gpu-canvas");
const statsPanel = byId("stats");
const statusLine = byId("status");
const inspectorPanel = byId("inspector");
const fileInput = byId<HTMLInputElement>("file-input");
const explainerHost = byId("explainer-host");

const camera = new OrbitCamera();
const softwareView = new SoftwareView(softwareCanvas);
const gpuView = new GpuView(gpuCanvas);
let explainer: Explainer2D | null = null;

interface LoadedModel {
  prepared: PreparedModel;
  octree: Octree;
  model: LdoModel;
  cloud: SortedPointCloud | null;
}
let loaded: LoadedModel | null = null;
let lastFile: ModelSource | null = null;

// ------------------------------------------------------------------ model loading

const embeddedBase64 = document.getElementById("embedded-model")?.textContent?.trim() ?? "";

function sourceForSelection(): ModelSource {
  if (settings.model === "embedded")
    return { kind: "packed", name: "Test model (embedded)", bytes: base64ToBuffer(embeddedBase64) };
  if (settings.model === "file" && lastFile) return lastFile;
  return { kind: "scene", name: settings.model };
}

/** Incremented per load, so a slow load that finishes after a newer one is ignored. */
let loadGeneration = 0;

async function reloadModel(): Promise<void> {
  const generation = ++loadGeneration;
  const source = sourceForSelection();
  const label = source.kind === "scene" ? SCENES[source.name].label : source.name;
  showStatus(`Loading ${label}: building the octree and encoding…`);
  try {
    const prepared = await loadModel({
      source,
      tiled: settings.tiled,
      mergeSubtrees: settings.mergeSubtrees,
    });
    if (generation !== loadGeneration) return;
    const octree = Octree.fromPackedBytes(prepared.octreeBytes);
    const model = LdoModel.parse(prepared.ldoBytes);
    loaded = { prepared, octree, model, cloud: prepared.pointCloud };
    softwareView.setModel(model, octree);
    gpuView.setModel(model, octree, prepared.pointCloud, channelIndex());
    maxDepthController.max(model.maxDepth);
    settings.maxDepth = model.maxDepth;
    maxDepthController.updateDisplay();
    camera.reset(octree.gridSize);
    statusLine.hidden = true;
  } catch (error) {
    if (generation === loadGeneration) showStatus(`Could not load ${label}: ${(error as Error).message}`);
  }
  requestRender();
}

function showStatus(text: string): void {
  statusLine.textContent = text;
  statusLine.hidden = false;
}

function base64ToBuffer(base64: string): ArrayBuffer {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes.buffer;
}

/** The kind of a dropped or opened file, by its first bytes (falling back to the extension). */
function fileKind(name: string, bytes: ArrayBuffer): ModelSource["kind"] {
  const magic = new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength)));
  if (magic === "LDO4") return "ldo";
  if (magic === "VOX " || name.toLowerCase().endsWith(".vox")) return "vox";
  return "packed";
}

async function openFile(file: File): Promise<void> {
  showStatus(`Reading ${file.name}…`);
  const bytes = await file.arrayBuffer();
  const kind = fileKind(file.name, bytes);
  lastFile = { kind, name: file.name, bytes } as ModelSource;
  // Update the dropdown without triggering its change handler, then load explicitly (the value may
  // already be "file" when a second file is opened).
  modelController.options(modelOptions());
  settings.model = "file";
  modelController.updateDisplay();
  await reloadModel();
}

/** Saves the current model's LDO file (structure plus color and normal channels). */
function exportLdo(): void {
  if (!loaded) return;
  const baseName =
    loaded.prepared.name
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase() || "model";
  const suffix = settings.mergeSubtrees ? "" : "-tree";
  const blob = new Blob([loaded.prepared.ldoBytes as Uint8Array<ArrayBuffer>], {
    type: "application/octet-stream",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${baseName}${suffix}.ldo`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const channelIndex = () => (loaded ? loaded.model.channelIndex(settings.channel) : 0);

// ------------------------------------------------------------------ rendering

const detailSettings = (): DetailSettings => ({
  limitByScreenSize: settings.limitByScreenSize,
  maxNodePixels: settings.maxNodePixels,
  maxDepth: settings.maxDepth,
});

let renderRequested = false;
/** Time of the previous auto-spin step (null: spinning has just started). */
let lastSpinTime: number | null = null;
/** True while playCameraPath() moves the camera; auto-spin pauses meanwhile. */
let pathPlaying = false;

function requestRender(): void {
  if (renderRequested) return;
  renderRequested = true;
  requestAnimationFrame((now) => {
    renderRequested = false;
    const spinning = settings.autoSpin && !pathPlaying && settings.renderer !== "explainer2d";
    if (spinning) spinStep(now);
    else lastSpinTime = null;
    render();
    if (spinning || (settings.redrawContinuously && settings.renderer !== "explainer2d")) requestRender();
  });
}

/** Turns the camera around the model by the time since the previous step (at most 0.1 s). */
function spinStep(now: number): void {
  const seconds = lastSpinTime === null ? 0 : Math.min(0.1, (now - lastSpinTime) / 1000);
  lastSpinTime = now;
  camera.yaw += (settings.spinSpeed * Math.PI * seconds) / 180;
}

/** Frame times, restarted whenever a setting that affects the cost changes (see frameTimes.ts). */
const softwareTimes = new FrameTimes();
const gpuTimes = new FrameTimes();
const SETTINGS_WITHOUT_COST = new Set([
  "presentation",
  "pathSeconds",
  "autoSpin",
  "spinSpeed",
  "redrawContinuously",
]);

function timingKey(): string {
  const relevant = Object.entries(settings).filter(([name]) => !SETTINGS_WITHOUT_COST.has(name));
  return `${loadGeneration}:${innerWidth}x${innerHeight}:${JSON.stringify(relevant)}`;
}

function render(): void {
  const usesGpu = settings.renderer === "rayCaster" || settings.renderer === "pointCloud";
  softwareCanvas.hidden = settings.renderer !== "software";
  gpuCanvas.hidden = !usesGpu;
  explainerHost.hidden = settings.renderer !== "explainer2d";
  byId("split-divider").hidden = !(
    settings.split &&
    settings.renderer !== "pointCloud" &&
    settings.renderer !== "explainer2d"
  );
  if (settings.renderer === "explainer2d") {
    if (!explainer) {
      explainer = new Explainer2D();
      explainerHost.append(explainer.element);
    }
    statsPanel.hidden = true;
    return;
  }
  if (!loaded) return;
  statsPanel.hidden = false;
  camera.projection = settings.projection;
  camera.fovYDegrees = settings.fieldOfView;
  const lines = modelSummary(loaded);
  const timingTag = timingKey();
  softwareTimes.setKey(timingTag);
  gpuTimes.setKey(timingTag);
  if (settings.voxelLookup === "stepTable") stepTableFor(loaded.model); // built outside the timing

  if (settings.renderer === "software") {
    const stats = softwareView.render(camera, {
      useLdo: settings.colors === "ldo",
      channel: channelIndex(),
      lookup: settings.voxelLookup,
      detail: detailSettings(),
      occlusionCulling: settings.occlusionCulling,
      pixelSize: settings.pixelSize,
      split: settings.split,
      showDifferences: settings.showDifferences,
    });
    lines.push(...softwareSummary(stats));
  } else if (gpuView.error) {
    lines.push(`<span class="warning">${gpuView.error}</span>`);
  } else if (settings.renderer === "rayCaster") {
    gpuView.renderRayCast(
      camera,
      {
        ...detailSettings(),
        useLdo: settings.colors === "ldo",
        faceShading: settings.faceShading,
        view: settings.rayView,
        lookup: settings.voxelLookup,
        compactDescent: settings.compactDescent,
      },
      settings.split,
      settings.resolutionScale,
      timingTag,
    );
    lines.push(...gpuSummary());
    const memory = gpuView.rayCasterMemory;
    if (memory)
      lines.push(
        `Textures: LDO ${kib(memory.ldoBytes)} (${memory.records} records, ${memory.partitions} partitions) · averaged octree ${kib(memory.octreeBytes)}` +
          (memory.stepRowBytes ? ` · step rows ${kib(memory.stepRowBytes)}` : "") +
          (settings.compactDescent ? ` · compact descent ${kib(memory.descentBytes)}` : ""),
      );
    if (settings.voxelLookup === "stepTable" && !gpuView.stepTableFits)
      lines.push(`<span class="warning">Too many step rows for 16-bit ids: using the walk-up</span>`);
  } else {
    try {
      const stats = gpuView.renderPointCloud(
        camera,
        {
          mode: settings.pointMode,
          plainFootprint: settings.plainFootprint,
          differences: settings.showDifferences ? settings.differenceReference : null,
        },
        detailSettings(),
        settings.resolutionScale,
        timingTag,
      );
      if (stats && loaded.cloud) {
        const levels =
          stats.minLevel === stats.maxLevel
            ? `level ${stats.minLevel}`
            : `levels ${stats.minLevel}–${stats.maxLevel}`;
        lines.push(
          `Points drawn: ${stats.pointsDrawn.toLocaleString()} of ${loaded.cloud.pointCount.toLocaleString()} (${stats.chunksDrawn} chunks at ${levels})`,
        );
        const differences = stats.differences;
        if (differences) {
          const reference =
            settings.differenceReference === "sameDrawing"
              ? "the whole cloud drawn the same way"
              : "the whole cloud as plain voxels (full detail)";
          const percent = (value: number) => `${value.toFixed(2)}%`;
          lines.push(
            `Differs from ${reference} on ${percent(differences.differing)} of covered pixels: ` +
              `${percent(differences.holes)} holes, ${percent(differences.otherColor)} other color, ` +
              `${percent(differences.extra)} extra (${differences.coveredPixels.toLocaleString()} pixels)`,
          );
        }
      }
      if (!loaded.cloud) lines.push(`<span class="warning">No point cloud for this model.</span>`);
      lines.push(...gpuSummary());
    } catch (error) {
      lines.push(`<span class="warning">${(error as Error).message}</span>`);
    }
  }
  statsPanel.innerHTML = lines.join("<br>");
}

const kib = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`;

function modelSummary({ prepared, octree, model }: LoadedModel): string[] {
  const stats = prepared.encodeStats;
  return [
    `<b>${prepared.name}</b>: ${octree.gridSize}³, ${model.voxelCount.toLocaleString()} voxels, ${octree.nodeCount.toLocaleString()} input nodes (${kib(octree.nodeCount * 8)})`,
    `LDO file ${kib(stats.totalBytes)}: voxel data ${kib(stats.channelBytes)} (${model.header.channels.map((channel) => channel.name).join(", ")}), ` +
      `structure ${kib(stats.structureBytes)}, ${stats.records.toLocaleString()} records` +
      (model.header.mergedSubtrees ? ` for ${stats.recordNodes.toLocaleString()} nodes (merged)` : "") +
      ` · encoded in ${prepared.timings.encodeMs.toFixed(0)} ms${prepared.ranInWorker ? " (worker)" : ""}`,
    ...prepared.notes.map((note) => `<span class="warning">${note}</span>`),
  ];
}

function softwareSummary(stats: SoftwareStats): string[] {
  const table = loaded && settings.voxelLookup === "stepTable" ? stepTableFor(loaded.model) : null;
  softwareTimes.add(stats.milliseconds);
  const lines = [
    describeFrameTimes("Software:", softwareTimes.summary(), settings.redrawContinuously),
    `${stats.nodesVisited.toLocaleString()} nodes visited · ${stats.splatsDrawn.toLocaleString()} splats · ${stats.subtreesCulled.toLocaleString()} culled`,
    `Decoder: ${stats.partitionsDecoded.toLocaleString()} partitions decoded · ${stats.backtrackSteps.toLocaleString()} backtrack steps` +
      (table
        ? ` · step table ${table.rowCount.toLocaleString()} rows, ${kib(table.byteLength)}, built in ${table.buildMilliseconds.toFixed(0)} ms`
        : ""),
  ];
  if (stats.differingPixelPercent !== null)
    lines.push(`Differs from full detail on ${stats.differingPixelPercent.toFixed(2)}% of pixels (magenta)`);
  return lines;
}

function gpuSummary(): string[] {
  for (const result of gpuView.timer?.poll() ?? []) gpuTimes.add(result.milliseconds, result.tag);
  const timing = !gpuView.timer?.available
    ? "GPU timer queries unavailable"
    : describeFrameTimes("GPU time", gpuTimes.summary(), settings.redrawContinuously);
  return [`${timing} · ${gpuCanvas.width}×${gpuCanvas.height} px · ${gpuView.gpuName}`];
}

// ------------------------------------------------------------------ inspector

function inspect(cssX: number, cssY: number): void {
  if (!loaded || settings.renderer === "explainer2d") return;
  const { model, octree } = loaded;
  let node: InspectedNode | null = null;
  let shownWithLdo = settings.colors === "ldo";
  let note = "";
  if (settings.renderer === "rayCaster") {
    const scale = gpuCanvas.width / gpuCanvas.clientWidth;
    const [x, y] = [Math.floor(cssX * scale), Math.floor(cssY * scale)];
    if (settings.split) shownWithLdo = x < Math.floor(gpuCanvas.width / 2);
    const cursor = shownWithLdo ? new LdoColorCursor(model, channelIndex()) : new AveragedCursor(octree);
    const hit = castRay(cursor, camera.frame(gpuCanvas.width, gpuCanvas.height), x, y, detailSettings());
    if (hit.hit) node = hit;
  } else {
    const softwareSettings = {
      useLdo: settings.colors === "ldo",
      channel: channelIndex(),
      lookup: settings.voxelLookup,
      detail: detailSettings(),
      occlusionCulling: true,
      pixelSize: settings.renderer === "software" ? settings.pixelSize : 1,
      split: settings.split && settings.renderer === "software",
      showDifferences: false,
    };
    softwareCanvas.hidden = false; // the probe needs the canvas size
    const { probe, useLdo } = softwareView.probe(camera, softwareSettings, cssX, cssY);
    softwareCanvas.hidden = settings.renderer !== "software";
    shownWithLdo = settings.renderer === "pointCloud" || useLdo;
    if (probe.found) node = probe;
    if (settings.renderer === "pointCloud")
      note =
        "<p class='hint'>Point cloud pixels are explained with the node-splat rule, which the LDO-rule modes reproduce.</p>";
  }
  inspectorPanel.hidden = false;
  inspectorPanel.querySelector(".content")!.innerHTML = node
    ? note + explainNode(model, octree, node, shownWithLdo, channelIndex())
    : "<p>Nothing here: background.</p>";
}

byId("inspector-close").addEventListener("click", () => (inspectorPanel.hidden = true));

// ------------------------------------------------------------------ mouse and keyboard

let drag: { x: number; y: number; startX: number; startY: number; pan: boolean } | null = null;
for (const canvas of [softwareCanvas, gpuCanvas]) {
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("pointerdown", (event) => {
    drag = {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      pan: event.button === 2 || event.shiftKey,
    };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const [deltaX, deltaY] = [event.clientX - drag.x, event.clientY - drag.y];
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.pan) camera.pan(camera.frame(canvas.clientWidth, canvas.clientHeight), deltaX, deltaY);
    else camera.orbit(-deltaX * 0.006, deltaY * 0.006);
    requestRender();
  });
  canvas.addEventListener("pointerup", (event) => {
    const clicked = drag && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4;
    drag = null;
    if (clicked) {
      const bounds = canvas.getBoundingClientRect();
      inspect(event.clientX - bounds.left, event.clientY - bounds.top);
    }
  });
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      camera.distance = Math.max(1, camera.distance * Math.exp(event.deltaY * 0.0012));
      requestRender();
    },
    { passive: false },
  );
}
window.addEventListener("resize", requestRender);
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && settings.presentation) {
    setPresentation(false);
    return;
  }
  if ((event.target as HTMLElement).closest("input, select, textarea")) return;
  if (event.key === "p") setPresentation(!settings.presentation);
  if (event.key === "r" && loaded) {
    camera.reset(loaded.octree.gridSize);
    requestRender();
  }
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (file) void openFile(file);
});
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  fileInput.value = ""; // so choosing the same file again still fires "change"
  if (file) void openFile(file);
});

// ------------------------------------------------------------------ control panel

const gui = new GUI({ title: "LODless octrees" });
const modelOptions = () => {
  const options: Record<string, string> = {};
  if (embeddedBase64) options["Test model (embedded)"] = "embedded";
  for (const [key, scene] of Object.entries(SCENES)) options[scene.label] = key;
  if (lastFile) options[lastFile.name] = "file";
  return options;
};
if (!embeddedBase64) settings.model = "park";

const modelFolder = gui.addFolder("Model");
const modelController = modelFolder
  .add(settings, "model", modelOptions())
  .name("Model")
  .onChange(reloadModel);
modelFolder.add(settings, "tiled").name("2×2×2 copies").onChange(reloadModel);
modelFolder.add(settings, "mergeSubtrees").name("Merge subtrees (DAG)").onChange(reloadModel);
modelFolder.add({ open: () => fileInput.click() }, "open").name("Open .ldo, .vox or .bin file…");
modelFolder.add({ exportLdo }, "exportLdo").name("Export .ldo file");

const viewFolder = gui.addFolder("View");
viewFolder
  .add(settings, "renderer", {
    "Software splats": "software",
    "GPU ray caster": "rayCaster",
    "GPU point cloud": "pointCloud",
    "2D explainer": "explainer2d",
  })
  .name("Renderer")
  .onChange(updateFolders);
viewFolder
  .add(settings, "projection", { Orthographic: "orthographic", Perspective: "perspective" })
  .name("Projection")
  .onChange(requestRender);
viewFolder.add(settings, "fieldOfView", 10, 100, 1).name("Field of view").onChange(requestRender);
viewFolder.add(settings, "redrawContinuously").name("Redraw continuously (timing)").onChange(requestRender);
viewFolder
  .add({ reset: () => loaded && (camera.reset(loaded.octree.gridSize), requestRender()) }, "reset")
  .name("Reset camera (R)");

const detailFolder = gui.addFolder("Detail");
detailFolder.add(settings, "limitByScreenSize").name("Limit by screen size").onChange(updateFolders);
const pixelsController = detailFolder
  .add(settings, "maxNodePixels", 0.25, 32, 0.25)
  .name("Max node size (px)")
  .onChange(requestRender);
const maxDepthController = detailFolder
  .add(settings, "maxDepth", 0, 7, 1)
  .name("Max depth")
  .onChange(requestRender);

const colorFolder = gui.addFolder("Colors");
colorFolder
  .add(settings, "colors", { "LODless (LDO)": "ldo", Averaged: "averaged" })
  .name("Level of detail")
  .onChange(requestRender);
colorFolder
  .add(settings, "channel", { Color: "color", Normal: "normal" })
  .name("LDO channel")
  .onChange(() => {
    gpuView.setChannel(channelIndex());
    requestRender();
  });
const splitController = colorFolder
  .add(settings, "split")
  .name("Split: LDO | averaged")
  .onChange(requestRender);
colorFolder
  .add(settings, "voxelLookup", {
    "Walk up": "walkUp",
    "Step table": "stepTable",
    "Skip (timing only)": "skip",
  })
  .name("LDO voxel lookup")
  .onChange(requestRender);

const softwareFolder = gui.addFolder("Software splats");
softwareFolder.add(settings, "occlusionCulling").name("Occlusion culling").onChange(requestRender);
softwareFolder
  .add(settings, "pixelSize", { "1": 1, "2": 2, "4": 4 })
  .name("Pixel size")
  .onChange(requestRender);
const softwareDifferences = softwareFolder
  .add(settings, "showDifferences")
  .name("Differences vs full detail")
  .onChange(requestRender);

const rayFolder = gui.addFolder("GPU ray caster");
rayFolder.add(settings, "faceShading").name("Face shading").onChange(requestRender);
rayFolder.add(settings, "compactDescent").name("Compact LDO descent").onChange(requestRender);
rayFolder
  .add(settings, "rayView", { Color: 0, "Heat: loop iterations": 1, "Heat: backtrack steps": 2 })
  .name("Show")
  .onChange(requestRender);
rayFolder.add({ validate: validateRayCaster }, "validate").name("Check against CPU ray caster");

const pointFolder = gui.addFolder("GPU point cloud");
pointFolder
  .add(settings, "pointMode", {
    "Whole cloud (plain points)": "whole",
    "LDO-sorted prefix (plain points)": "prefix",
    "LDO-sorted prefix, LDO rule": "prefixLdoRule",
    "Whole cloud, LDO rule": "wholeLdoRule",
  })
  .name("Draw")
  .onChange(requestRender);
pointFolder
  .add(settings, "plainFootprint", {
    "Voxel size, at the voxel": "voxel",
    "Node footprint, voxel depth": "node",
  })
  .name("Plain points")
  .onChange(requestRender);
const pointDifferences = pointFolder
  .add(settings, "showDifferences")
  .name("Show differences")
  .onChange(requestRender);
pointFolder
  .add(settings, "differenceReference", {
    "Whole cloud, drawn the same way": "sameDrawing",
    "Whole cloud, plain voxels (full detail)": "fullDetail",
  })
  .name("Compare with")
  .onChange(requestRender);

const pathFolder = gui.addFolder("Camera path").close();
const pathActions = {
  add: () => {
    cameraPath.push(currentKeyframe());
    pathCountController.updateDisplay();
  },
  removeLast: () => {
    cameraPath.pop();
    pathCountController.updateDisplay();
  },
  play: () => void playCameraPath(cameraPath, settings.pathSeconds),
  copy: () => void navigator.clipboard?.writeText(JSON.stringify(cameraPath)),
  get keyframes() {
    return cameraPath.length;
  },
};
const pathCountController = pathFolder.add(pathActions, "keyframes").name("Keyframes").disable();
pathFolder.add(pathActions, "add").name("Add current view");
pathFolder.add(pathActions, "removeLast").name("Remove last");
pathFolder.add(settings, "pathSeconds", 1, 30, 0.5).name("Duration (s)");
pathFolder.add(pathActions, "play").name("Play");
pathFolder.add(pathActions, "copy").name("Copy as JSON");
pathFolder.add(settings, "autoSpin").name("Auto-spin").onChange(requestRender);
pathFolder.add(settings, "spinSpeed", -90, 90, 1).name("Spin speed (°/s)");
const presentationController = gui
  .add(settings, "presentation")
  .name("Presentation mode (P, Esc)")
  .onChange(setPresentation);

const gpuFolder = gui.addFolder("GPU");
gpuFolder
  .add(settings, "resolutionScale", { "×0.5": 0.5, "×1": 1, "×2": 2 })
  .name("Resolution")
  .onChange(requestRender);

function updateFolders(): void {
  const renderer = settings.renderer;
  const show = (folder: GUI, visible: boolean) => (visible ? folder.show() : folder.hide());
  show(softwareFolder, renderer === "software");
  show(rayFolder, renderer === "rayCaster");
  show(pointFolder, renderer === "pointCloud");
  show(gpuFolder, renderer === "rayCaster" || renderer === "pointCloud");
  for (const folder of [
    viewFolder.controllers.slice(1),
    detailFolder.controllers,
    colorFolder.controllers,
  ].flat()) {
    (folder as Controller).enable(renderer !== "explainer2d");
  }
  splitController.enable(renderer === "software" || renderer === "rayCaster");
  pixelsController.enable(settings.limitByScreenSize);
  maxDepthController.enable(!settings.limitByScreenSize);
  softwareDifferences.updateDisplay();
  pointDifferences.updateDisplay();
  requestRender();
}

// ------------------------------------------------------------------ presentation helpers

/** Hides every panel; P toggles it, Esc leaves it. */
function setPresentation(on: boolean): void {
  settings.presentation = on;
  presentationController.updateDisplay();
  if (on) gui.hide();
  else gui.show();
  statsPanel.style.visibility = on ? "hidden" : "";
  if (on) inspectorPanel.hidden = true;
}

/** A camera pose; a list of them is a path that playCameraPath() flies along. */
interface CameraKeyframe {
  target: [number, number, number];
  yaw: number;
  pitch: number;
  distance: number;
  fieldOfView: number;
}
function currentKeyframe(): CameraKeyframe {
  return {
    target: [...camera.target],
    yaw: camera.yaw,
    pitch: camera.pitch,
    distance: camera.distance,
    fieldOfView: settings.fieldOfView,
  };
}

/**
 * Flies through the keyframes in `seconds`, easing in and out of each one. Distance is
 * interpolated on a log scale (zooming feels even) and yaw along the shorter way round.
 */
function playCameraPath(keyframes: CameraKeyframe[], seconds: number): Promise<void> {
  if (keyframes.length < 2) return Promise.resolve();
  const segments = keyframes.length - 1;
  const start = performance.now();
  pathPlaying = true;
  return new Promise((resolve) => {
    const frame = (now: number) => {
      const progress = Math.min(1, (now - start) / (seconds * 1000)) * segments;
      const index = Math.min(segments - 1, Math.floor(progress));
      const local = progress - index;
      const eased = local * local * (3 - 2 * local);
      const [from, to] = [keyframes[index], keyframes[index + 1]];
      const mix = (fromValue: number, toValue: number) => fromValue + (toValue - fromValue) * eased;
      const yawDelta = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
      camera.target = [0, 1, 2].map((axis) => mix(from.target[axis], to.target[axis])) as [
        number,
        number,
        number,
      ];
      camera.yaw = from.yaw + yawDelta * eased;
      camera.pitch = mix(from.pitch, to.pitch);
      camera.distance = Math.exp(mix(Math.log(from.distance), Math.log(to.distance)));
      settings.fieldOfView = mix(from.fieldOfView, to.fieldOfView);
      render();
      if (progress < segments) requestAnimationFrame(frame);
      else {
        pathPlaying = false;
        requestRender(); // resumes auto-spin, if on
        resolve();
      }
    };
    requestAnimationFrame(frame);
  });
}

function validateRayCaster(): void {
  if (!loaded || gpuView.error) return;
  const result = gpuView.validateRayCaster(camera, {
    ...detailSettings(),
    useLdo: true,
    faceShading: false,
    view: 0,
    lookup: settings.voxelLookup,
    compactDescent: settings.compactDescent,
  });
  inspectorPanel.hidden = false;
  inspectorPanel.querySelector(".content")!.innerHTML =
    `<p><b>GPU vs CPU ray caster</b> (200 px wide, current view): LDO colors match on ${result.ldo.toFixed(2)}% of pixels, averaged on ${result.averaged.toFixed(2)}%.</p>` +
    `<p class="hint">Small differences can come from 32-bit floats on the GPU versus 64-bit on the CPU at node boundaries.</p>`;
  requestRender();
}

updateFolders();
void reloadModel();
// For scripted checks (tools/browserCheck.mjs).
(window as unknown as Record<string, unknown>).demo = {
  settings,
  camera,
  requestRender,
  inspect,
  validateRayCaster,
  reloadModel,
  gpuView,
  softwareView,
  gridSize: () => loaded?.octree.gridSize ?? 0,
  setPresentation,
  playCameraPath,
  currentKeyframe,
  exportLdo,
  explainer: () => explainer,
};
