/**
 * The compact format against the reference definitions: for every node of random trees and every
 * order, the decoded voxel must be the reference first leaf, and every leaf must be stored once,
 * at its storage depth.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Cursor, LdoModel, PartitionCache, forEachStoredLeaf } from "../src/core/decoder.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { Octree } from "../src/core/octree.ts";
import { ORDER_COUNT } from "../src/core/orders.ts";
import { OrderSystem, firstLeaf, isLeaf, storageDepths, type ReferenceNode } from "../src/core/reference.ts";
import { SCENES } from "../src/core/scenes/index.ts";
import { leafIdChannel, randomGrid, readLeafId, toReferenceTree } from "./helpers.ts";

const system = new OrderSystem(3);

function checkAgainstReference(octree: Octree, mergeSubtrees: boolean): void {
  const { bytes } = encodeLdo(octree, { mergeSubtrees, channels: [leafIdChannel(octree)] });
  const model = LdoModel.parse(bytes);
  const leafIds = model.channelData[0];
  const reference = toReferenceTree(octree);

  // Every node, every order.
  const cursor = new Cursor(model);
  let checked = 0;
  const walk = (node: ReferenceNode, depth: number): void => {
    for (let order = 0; order < ORDER_COUNT; order++) {
      const voxel = cursor.resolve(depth, order);
      assert.equal(
        readLeafId(leafIds, voxel),
        firstLeaf(system, node, order),
        `depth ${depth}, order ${order}`,
      );
      checked++;
    }
    if (isLeaf(node)) return;
    node.children.forEach((child, octant) => {
      if (!child) return;
      cursor.descend(depth, octant);
      walk(child, depth + 1);
    });
  };
  walk(reference, 0);
  assert.ok(checked > 0);

  // Every leaf stored exactly once, at its storage depth.
  const expectedDepths = storageDepths(system, reference, octree.maxDepth);
  const seenVoxels = new Set<number>();
  forEachStoredLeaf(model, (_x, _y, _z, voxel, storageDepth) => {
    const leaf = readLeafId(leafIds, voxel);
    assert.equal(storageDepth, expectedDepths.get(leaf), `storage depth of leaf ${leaf}`);
    seenVoxels.add(voxel);
  });
  assert.equal(seenVoxels.size, octree.leafCount);
  assert.equal(model.voxelCount, octree.leafCount);
}

for (const kind of ["sparse", "dense", "blobs"] as const) {
  for (const size of [4, 8, 16, 32]) {
    for (const mergeSubtrees of [false, true]) {
      test(`${kind} ${size}³ ${mergeSubtrees ? "DAG" : "tree"}: every node and order decodes to the reference first leaf`, () => {
        for (let seed = 1; seed <= (size <= 8 ? 6 : 2); seed++)
          checkAgainstReference(Octree.fromVoxels(randomGrid(size, kind, seed)), mergeSubtrees);
      });
    }
  }
}

test("tiles scene (128³) decodes to the reference first leaves, merged", () => {
  checkAgainstReference(Octree.fromVoxels(SCENES.tiles.make()), true);
});

test("merging shares records but stores the same voxels", () => {
  const octree = Octree.fromVoxels(SCENES.tiles.make());
  const channels = [leafIdChannel(octree)];
  const tree = encodeLdo(octree, { mergeSubtrees: false, channels });
  const dag = encodeLdo(octree, { mergeSubtrees: true, channels });
  assert.ok(dag.stats.records < tree.stats.records);
  assert.equal(dag.stats.recordNodes, tree.stats.recordNodes);
  assert.deepEqual(LdoModel.parse(dag.bytes).channelData[0], LdoModel.parse(tree.bytes).channelData[0]);
});

test("a cache-less partition source decodes the same as a cached one", () => {
  const octree = Octree.fromVoxels(randomGrid(16, "blobs", 3));
  const model = LdoModel.parse(
    encodeLdo(octree, { mergeSubtrees: true, channels: [leafIdChannel(octree)] }).bytes,
  );
  const cached = new Cursor(model);
  const uncached = new Cursor(model, new PartitionCache(model, 1));
  const walk = (depth: number): void => {
    for (let order = 0; order < ORDER_COUNT; order++)
      assert.equal(cached.resolve(depth, order), uncached.resolve(depth, order));
    if (depth === model.maxDepth) return;
    const mask = cached.childMask(depth);
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      cached.descend(depth, octant);
      uncached.descend(depth, octant);
      walk(depth + 1);
    }
  };
  walk(0);
});
