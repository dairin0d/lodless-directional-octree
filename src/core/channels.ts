/**
 * Per-leaf data channels. The LODless format stores structure and voxel data separately, so a
 * voxel can carry any set of channels; these are the two the demo uses.
 *
 * A channel is indexed by octree node (only leaf entries are used), `componentCount` bytes each.
 */
import type { Octree } from "./octree.ts";

export interface LeafChannel {
  name: string;
  componentCount: number;
  valuesByNode: Uint8Array;
}

export function colorChannel(octree: Octree): LeafChannel {
  const values = new Uint8Array(octree.nodeCount * 3);
  octree.forEachLeaf((node) => {
    const color = octree.colorAbgr[node];
    values.set([color & 255, (color >> 8) & 255, (color >> 16) & 255], node * 3);
  });
  return { name: "color", componentCount: 3, valuesByNode: values };
}

/**
 * Surface normal estimated from occupancy: the average direction towards empty neighbours in the
 * 3×3×3 neighbourhood, mapped from [−1, 1] to [0, 255] per axis.
 */
export function normalChannel(octree: Octree): LeafChannel {
  const size = octree.gridSize;
  const occupied = new Set<number>();
  const key = (x: number, y: number, z: number) => x + size * (y + size * z);
  octree.forEachLeaf((_, x, y, z) => occupied.add(key(x, y, z)));
  const isEmpty = (x: number, y: number, z: number) =>
    x < 0 || y < 0 || z < 0 || x >= size || y >= size || z >= size || !occupied.has(key(x, y, z));

  const values = new Uint8Array(octree.nodeCount * 3);
  octree.forEachLeaf((node, x, y, z) => {
    const sum = [0, 0, 0];
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dy || dz) && isEmpty(x + dx, y + dy, z + dz)) {
            sum[0] += dx;
            sum[1] += dy;
            sum[2] += dz;
          }
        }
    const length = Math.hypot(...sum) || 1;
    values.set(
      sum.map((component) => Math.round((component / length) * 127.5 + 127.5)),
      node * 3,
    );
  });
  return { name: "normal", componentCount: 3, valuesByNode: values };
}
