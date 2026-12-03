/**
 * Everything that happens when a model is loaded: input → octree → LDO file → sorted point cloud.
 * An imported .ldo file is decoded back into voxels first, then goes the same way, so every
 * renderer gets its octree; the re-encoded file is compared with the imported one.
 * Runs in a Web Worker (worker.ts) so the page stays responsive; falls back to the main thread.
 */
import { colorChannel, normalChannel } from "../core/channels.ts";
import { LdoModel, forEachStoredLeaf } from "../core/decoder.ts";
import { encodeLdo, type EncodeStats } from "../core/encoder.ts";
import { Octree } from "../core/octree.ts";
import { SCENES } from "../core/scenes/index.ts";
import { buildSortedPointCloud, type SortedPointCloud } from "../core/sortedPointCloud.ts";
import { parseVox } from "../core/vox.ts";
import { VoxelGrid } from "../core/voxelGrid.ts";

export type ModelSource =
  | { kind: "scene"; name: string }
  | { kind: "packed"; name: string; bytes: ArrayBuffer }
  | { kind: "vox"; name: string; bytes: ArrayBuffer }
  | { kind: "ldo"; name: string; bytes: ArrayBuffer };

export interface ModelRequest {
  source: ModelSource;
  /** Load 2×2×2 copies (one level deeper). */
  tiled: boolean;
  mergeSubtrees: boolean;
}

export interface PreparedModel {
  name: string;
  octreeBytes: ArrayBuffer;
  ldoBytes: Uint8Array;
  encodeStats: EncodeStats;
  pointCloud: SortedPointCloud | null;
  timings: { buildMs: number; encodeMs: number; pointCloudMs: number };
  notes: string[];
  /** Set by the loader: whether the pipeline ran in a Web Worker. */
  ranInWorker?: boolean;
}

const MAX_TILED_VOXELS = 4_000_000;

export function prepareModel(request: ModelRequest): PreparedModel {
  const notes: string[] = [];
  const started = performance.now();
  const { source } = request;
  let name = source.kind === "scene" ? SCENES[source.name].label : source.name;

  let octree: Octree;
  if (source.kind === "packed" && !request.tiled) octree = Octree.fromPackedBytes(source.bytes);
  else {
    let grid: VoxelGrid;
    if (source.kind === "scene") grid = SCENES[source.name].make();
    else if (source.kind === "vox") {
      const parsed = parseVox(new Uint8Array(source.bytes));
      grid = parsed.grid;
      if (parsed.modelCount > 1)
        notes.push(`.vox file has ${parsed.modelCount} models; only the first is loaded`);
      if (!parsed.hadPalette) notes.push(".vox file has no palette; using substitute colors");
    } else if (source.kind === "ldo") grid = gridFromLdo(new Uint8Array(source.bytes), notes);
    else grid = gridFromOctree(Octree.fromPackedBytes(source.bytes));
    if (request.tiled) {
      if (grid.count * 8 > MAX_TILED_VOXELS)
        notes.push(`not tiled: ${(grid.count * 8).toLocaleString()} voxels would be too many`);
      else if (grid.size >= 1024) notes.push("not tiled: the grid is already 1024³");
      else {
        grid = grid.tiled();
        name += " ×8";
      }
    }
    octree = Octree.fromVoxels(grid);
  }
  const built = performance.now();

  const { bytes, stats } = encodeLdo(octree, {
    mergeSubtrees: request.mergeSubtrees,
    channels: [colorChannel(octree), normalChannel(octree)],
  });
  const encoded = performance.now();
  if (source.kind === "ldo" && !request.tiled) notes.push(compareWithImported(source.bytes, bytes));

  let pointCloud: SortedPointCloud | null = null;
  if (octree.maxDepth <= 10) pointCloud = buildSortedPointCloud(LdoModel.parse(bytes));
  else notes.push("point cloud unavailable for trees deeper than 10 levels");
  const done = performance.now();

  return {
    name,
    octreeBytes: octree.toPackedBytes(),
    ldoBytes: bytes,
    encodeStats: stats,
    pointCloud,
    timings: { buildMs: built - started, encodeMs: encoded - built, pointCloudMs: done - encoded },
    notes,
  };
}

function gridFromOctree(octree: Octree): VoxelGrid {
  const grid = new VoxelGrid(octree.gridSize);
  octree.forEachLeaf((node, x, y, z) => grid.set(x, y, z, octree.colorAbgr[node]));
  return grid;
}

/** The voxels of an LDO file: every leaf, colored from its "color" channel. */
function gridFromLdo(bytes: Uint8Array, notes: string[]): VoxelGrid {
  const model = LdoModel.parse(bytes);
  if (model.maxDepth < 2 || model.maxDepth > 10)
    throw new Error(`LDO file has depth ${model.maxDepth}; the demo supports 2 to 10`);
  const grid = new VoxelGrid(2 ** model.maxDepth);
  const colorIndex = model.header.channels.findIndex(
    (channel) => channel.name === "color" && channel.componentCount === 3,
  );
  if (colorIndex < 0) notes.push("LDO file has no 3-byte color channel; using grey");
  forEachStoredLeaf(model, (x, y, z, voxel) =>
    grid.set(x, y, z, colorIndex < 0 ? 0xff999999 : model.voxelColorAbgr(colorIndex, voxel)),
  );
  return grid;
}

/** Explains whether re-encoding an imported LDO file reproduced it. */
function compareWithImported(imported: ArrayBuffer, encoded: Uint8Array): string {
  const original = new Uint8Array(imported);
  if (original.length === encoded.length && original.every((byte, index) => byte === encoded[index]))
    return "Re-encoded file is identical to the imported one";
  const header = LdoModel.parse(original).header;
  const channels = header.channels.map((channel) => channel.name).join(", ") || "none";
  return (
    `Re-encoded from the imported voxels (the file had ${header.mergedSubtrees ? "merged" : "unmerged"} ` +
    `subtrees, channels: ${channels}); colors are kept, other channels recomputed`
  );
}

/** Buffers to transfer (not copy) when posting a prepared model between threads. */
export function transferables(model: PreparedModel): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [model.octreeBytes, model.ldoBytes.buffer as ArrayBuffer];
  if (model.pointCloud) {
    const cloud = model.pointCloud;
    for (const array of [
      cloud.positions,
      cloud.voxels,
      cloud.storageDepths,
      cloud.chunkCorners,
      cloud.chunkStart,
      cloud.prefixCounts,
    ]) {
      buffers.push(array.buffer as ArrayBuffer);
    }
  }
  return buffers;
}
