import assert from "node:assert/strict";
import { test } from "node:test";
import { colorChannel } from "../src/core/channels.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { Octree } from "../src/core/octree.ts";
import { cakes, spheres, tiles } from "../src/core/scenes/basic.ts";
import { mengerSponge, sierpinski } from "../src/core/scenes/fractals.ts";
import { park } from "../src/core/scenes/park.ts";

test("the quick scenes build and encode", () => {
  for (const make of [tiles, spheres, cakes, mengerSponge, park]) {
    const octree = Octree.fromVoxels(make());
    const { stats } = encodeLdo(octree, { mergeSubtrees: true, channels: [colorChannel(octree)] });
    assert.equal(stats.voxelCount, octree.leafCount);
  }
});

test("the Menger sponge has 20⁴ cubes", () => {
  assert.equal(mengerSponge().count, 20 ** 4);
});

test("the Sierpinski tetrahedron merges into one record per level", () => {
  const octree = Octree.fromVoxels(sierpinski());
  assert.equal(octree.leafCount, 4 ** 9);
  const { stats } = encodeLdo(octree, { mergeSubtrees: true, channels: [] });
  // Every node of a level has the same shape, so merging leaves one record per level of height ≥ 2.
  assert.equal(stats.records, octree.maxDepth - 1);
});
