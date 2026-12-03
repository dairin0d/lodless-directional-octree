/** Shared test fixtures: random voxel grids and conversions to the reference representation. */
import type { LeafChannel } from "../src/core/channels.ts";
import type { Octree } from "../src/core/octree.ts";
import type { ReferenceNode } from "../src/core/reference.ts";
import { seededRandom } from "../src/core/random.ts";
import { VoxelGrid, packAbgr } from "../src/core/voxelGrid.ts";

export { seededRandom };

/**
 * Random grids of three kinds: uniformly sparse, dense, and clustered blobs (which produce the
 * deep, irregular partitions that need refinement bits).
 */
export function randomGrid(size: number, kind: "sparse" | "dense" | "blobs", seed: number): VoxelGrid {
  const random = seededRandom(seed);
  const grid = new VoxelGrid(size);
  const color = () =>
    packAbgr(Math.floor(random() * 256), Math.floor(random() * 256), Math.floor(random() * 256));
  if (kind === "blobs") {
    for (let blob = 0; blob < 6; blob++) {
      const center = [random() * size, random() * size, random() * size];
      const radius = 1 + random() * size * 0.3;
      for (let z = 0; z < size; z++)
        for (let y = 0; y < size; y++)
          for (let x = 0; x < size; x++)
            if (Math.hypot(x - center[0], y - center[1], z - center[2]) < radius && random() < 0.8)
              grid.set(x, y, z, color());
    }
  } else {
    const density = kind === "sparse" ? 0.04 : 0.6;
    for (let z = 0; z < size; z++)
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) if (random() < density) grid.set(x, y, z, color());
  }
  if (grid.count === 0) grid.set(0, 0, 0, color());
  return grid;
}

/** The octree as nested reference nodes; leaf ids are octree node indices. */
export function toReferenceTree(octree: Octree, node = 0): ReferenceNode {
  const mask = octree.childMask[node];
  if (mask === 0) return { leafId: node };
  return {
    children: Array.from({ length: 8 }, (_, octant) =>
      (mask >> octant) & 1 ? toReferenceTree(octree, octree.child(node, octant)) : null,
    ),
  };
}

/** A channel holding each leaf's own node index (24 bits), so decoded voxels can be identified. */
export function leafIdChannel(octree: Octree): LeafChannel {
  const values = new Uint8Array(octree.nodeCount * 3);
  for (let node = 0; node < octree.nodeCount; node++)
    values.set([node & 255, (node >> 8) & 255, (node >> 16) & 255], node * 3);
  return { name: "leafId", componentCount: 3, valuesByNode: values };
}

export const readLeafId = (data: Uint8Array, voxel: number) =>
  data[voxel * 3] | (data[voxel * 3 + 1] << 8) | (data[voxel * 3 + 2] << 16);
