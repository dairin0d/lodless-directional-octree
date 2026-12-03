import assert from "node:assert/strict";
import { test } from "node:test";
import { Octree } from "../src/core/octree.ts";
import { parseVox } from "../src/core/vox.ts";
import { VoxelGrid, packAbgr } from "../src/core/voxelGrid.ts";
import { randomGrid } from "./helpers.ts";

test("packed octree bytes round-trip", () => {
  const octree = Octree.fromVoxels(randomGrid(16, "blobs", 5));
  const again = Octree.fromPackedBytes(octree.toPackedBytes());
  assert.equal(again.maxDepth, octree.maxDepth);
  assert.deepEqual(again.childMask, octree.childMask);
  assert.deepEqual(again.firstChild, octree.firstChild);
  assert.deepEqual(again.colorAbgr, octree.colorAbgr);
});

test("inner node colors are leaf-count-weighted averages", () => {
  const grid = new VoxelGrid(4);
  grid.set(0, 0, 0, packAbgr(0, 0, 0));
  grid.set(1, 0, 0, packAbgr(90, 0, 0));
  grid.set(3, 3, 3, packAbgr(240, 0, 0));
  const octree = Octree.fromVoxels(grid);
  assert.equal(octree.colorAbgr[0] & 255, 110); // (0 + 90 + 240) / 3
  assert.equal(octree.leafCount, 3);
});

test("leaves at different depths are rejected", () => {
  // Root with two children: one leaf, one inner node with a leaf below it.
  const buffer = new ArrayBuffer(4 * 8);
  const view = new DataView(buffer);
  view.setUint32(0, 1, true);
  view.setUint8(4, 0b11);
  view.setUint32(16, 3, true);
  view.setUint8(20, 0b1);
  assert.throws(() => Octree.fromPackedBytes(buffer), /uniform-depth/);
});

test(".vox: first model, palette, Z-up converted to Y-up", () => {
  const chunk = (id: string, content: number[], children: number[] = []) => {
    const header = [...id].map((char) => char.charCodeAt(0));
    const u32 = (value: number) => [value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24];
    return [...header, ...u32(content.length), ...u32(children.length), ...content, ...children];
  };
  const u32 = (value: number) => [value & 255, (value >> 8) & 255, (value >> 16) & 255, value >>> 24];
  const palette = new Array(256 * 4).fill(0);
  palette.splice(0, 4, 10, 20, 30, 255); // color index 1
  const children = [
    ...chunk("SIZE", [...u32(3), ...u32(5), ...u32(2)]),
    ...chunk("XYZI", [...u32(1), 2, 4, 1, 1]),
    ...chunk("RGBA", palette),
  ];
  const bytes = Uint8Array.from([
    ..."VOX ".split("").map((char) => char.charCodeAt(0)),
    ...u32(150),
    ...chunk("MAIN", [], children),
  ]);
  const { grid, modelCount, hadPalette } = parseVox(bytes);
  assert.equal(modelCount, 1);
  assert.ok(hadPalette);
  assert.equal(grid.size, 8);
  // vox (x=2, y=4, z=1) → (2, 1, sizeY − 1 − 4 = 0)
  assert.ok(grid.has(2, 1, 0));
  let color = 0;
  grid.forEach((_x, _y, _z, value) => (color = value));
  assert.equal(color, packAbgr(10, 20, 30));
});
