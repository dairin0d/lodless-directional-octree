/**
 * An "LDO-sorted" point cloud: the leaves as points, sorted by storage depth, so that the first
 * prefix(d) points are every leaf that some node of depth d can show (for some view order).
 *
 * For perspective views, where different parts of the model need different depths, the points are
 * grouped into chunks (the subtrees at `chunkDepth`), sorted by storage depth within each chunk,
 * and each chunk keeps its own prefix counts. A renderer picks a depth per chunk and draws that
 * chunk's prefix. (A leaf's storage depth is global, so prefixes of different chunks combine.)
 */
import { forEachStoredLeaf, type LdoModel } from "./decoder.ts";

export interface SortedPointCloud {
  maxDepth: number;
  chunkDepth: number;
  pointCount: number;
  /** Sorted by (chunk, storage depth). Position packed as x | y << 10 | z << 20. */
  positions: Uint32Array;
  voxels: Uint32Array;
  storageDepths: Uint8Array;
  chunkCount: number;
  /** Integer position of each chunk's minimum corner, in leaves (3 per chunk). */
  chunkCorners: Uint16Array;
  chunkStart: Uint32Array;
  /** prefixCounts[chunk * (maxDepth + 1) + d] = points of the chunk with storage depth ≤ d. */
  prefixCounts: Uint32Array;
  /** Over the whole model, points with storage depth ≤ d (for reporting). */
  totalPrefixCounts: number[];
}

export const unpackPosition = (packed: number): [number, number, number] => [
  packed & 1023,
  (packed >> 10) & 1023,
  (packed >> 20) & 1023,
];

export function buildSortedPointCloud(
  model: LdoModel,
  chunkDepth = Math.min(3, Math.max(1, model.maxDepth - 5)),
): SortedPointCloud {
  const maxDepth = model.maxDepth;
  if (maxDepth > 10) throw new Error("point positions are packed in 10 bits per axis (depth ≤ 10)");
  const levels = maxDepth + 1;
  const shift = maxDepth - chunkDepth;

  // Gather leaves and number the chunks that contain any.
  const positions: number[] = [];
  const voxels: number[] = [];
  const storageDepths: number[] = [];
  const chunkOfPoint: number[] = [];
  const chunkIndexByKey = new Map<number, number>();
  const chunkCornerList: number[] = [];
  forEachStoredLeaf(model, (x, y, z, voxel, storageDepth) => {
    const key = (x >> shift) | ((y >> shift) << 10) | ((z >> shift) << 20);
    let chunk = chunkIndexByKey.get(key);
    if (chunk === undefined) {
      chunk = chunkIndexByKey.size;
      chunkIndexByKey.set(key, chunk);
      chunkCornerList.push((x >> shift) << shift, (y >> shift) << shift, (z >> shift) << shift);
    }
    positions.push(x | (y << 10) | (z << 20));
    voxels.push(voxel);
    storageDepths.push(storageDepth);
    chunkOfPoint.push(chunk);
  });
  const chunkCount = chunkIndexByKey.size;
  const pointCount = positions.length;

  // Counting sort by (chunk, storage depth).
  const bucketSizes = new Uint32Array(chunkCount * levels);
  for (let point = 0; point < pointCount; point++)
    bucketSizes[chunkOfPoint[point] * levels + storageDepths[point]]++;
  const bucketStart = new Uint32Array(chunkCount * levels);
  for (let bucket = 1; bucket < bucketStart.length; bucket++)
    bucketStart[bucket] = bucketStart[bucket - 1] + bucketSizes[bucket - 1];
  const sorted = {
    positions: new Uint32Array(pointCount),
    voxels: new Uint32Array(pointCount),
    storageDepths: new Uint8Array(pointCount),
  };
  const cursor = bucketStart.slice();
  for (let point = 0; point < pointCount; point++) {
    const target = cursor[chunkOfPoint[point] * levels + storageDepths[point]]++;
    sorted.positions[target] = positions[point];
    sorted.voxels[target] = voxels[point];
    sorted.storageDepths[target] = storageDepths[point];
  }

  const chunkStart = new Uint32Array(chunkCount);
  const prefixCounts = new Uint32Array(chunkCount * levels);
  const totalPrefixCounts = new Array(levels).fill(0);
  for (let chunk = 0; chunk < chunkCount; chunk++) {
    chunkStart[chunk] = bucketStart[chunk * levels];
    let running = 0;
    for (let depth = 0; depth < levels; depth++) {
      running += bucketSizes[chunk * levels + depth];
      prefixCounts[chunk * levels + depth] = running;
      totalPrefixCounts[depth] += running;
    }
  }
  return {
    maxDepth,
    chunkDepth,
    pointCount,
    ...sorted,
    chunkCount,
    chunkCorners: Uint16Array.from(chunkCornerList),
    chunkStart,
    prefixCounts,
    totalPrefixCounts,
  };
}
