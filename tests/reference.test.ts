/** The reference walk-up and stream layout agree with the reference storage depths, in 2D and 3D. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Octree } from "../src/core/octree.ts";
import {
  OrderSystem,
  forEachNode,
  isLeaf,
  resolveChain,
  storageDepths,
  voxelStream,
  type ReferenceNode,
} from "../src/core/reference.ts";
import { randomGrid, seededRandom, toReferenceTree } from "./helpers.ts";

function randomQuadtree(depth: number, density: number, random: () => number): ReferenceNode | null {
  let nextId = 0;
  const build = (level: number): ReferenceNode | null => {
    if (level === depth) return random() < density ? { leafId: nextId++ } : null;
    const children = [0, 1, 2, 3].map(() => build(level + 1));
    return children.some(Boolean) ? { children } : null;
  };
  return build(0);
}

function checkTree(system: OrderSystem, root: ReferenceNode, maxDepth: number): void {
  const depths = storageDepths(system, root, maxDepth);
  const stream = voxelStream(system, root);
  assert.equal(stream.length, depths.size, "every leaf stored once");
  for (const entry of stream) assert.equal(entry.storageDepth, depths.get(entry.leaf));
  // Walking up from any node, for any order, ends at the storage depth of the node's first leaf.
  forEachNode(system, root, maxDepth, (_node, depth, position) => {
    const path: number[] = [];
    for (let level = 0; level < depth; level++) {
      const bit = maxDepth - level - 1;
      path.push(
        position.reduce((octant, coordinate, axis) => octant | (((coordinate >> bit) & 1) << axis), 0),
      );
    }
    for (let order = 0; order < system.orderCount; order += 5) {
      const steps = resolveChain(system, root, path, order);
      const last = steps[steps.length - 1];
      assert.equal(last.depth, depths.get(last.leaf));
      assert.ok(steps.every((step) => step.leaf === last.leaf));
    }
  });
}

test("2D: walk-up and stream agree with storage depths", () => {
  const system = new OrderSystem(2);
  const random = seededRandom(11);
  for (let sample = 0; sample < 30; sample++) {
    const root = randomQuadtree(4, 0.2 + random() * 0.6, random);
    if (root && !isLeaf(root)) checkTree(system, root, 4);
  }
});

test("3D: walk-up and stream agree with storage depths", () => {
  for (const seed of [1, 2, 3]) {
    const octree = Octree.fromVoxels(randomGrid(8, "blobs", seed));
    checkTree(new OrderSystem(3), toReferenceTree(octree), octree.maxDepth);
  }
});
