/**
 * Step tables must be an exact shortcut: for every node and every order, resolving with the
 * table gives the same voxel (and storage depth) as the walk-up.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { colorChannel } from "../src/core/channels.ts";
import { Cursor, LdoModel } from "../src/core/decoder.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { Octree } from "../src/core/octree.ts";
import { ORDER_COUNT } from "../src/core/orders.ts";
import { SCENES } from "../src/core/scenes/index.ts";
import { StepTable } from "../src/core/stepTable.ts";
import { randomGrid } from "./helpers.ts";

function checkTable(octree: Octree, mergeSubtrees: boolean, label: string): void {
  const { bytes } = encodeLdo(octree, { mergeSubtrees, channels: [colorChannel(octree)] });
  const model = LdoModel.parse(bytes);
  const table = new StepTable(model);
  // Two cursors on the same path, so the table's own segment starts are computed and checked
  // (one cursor would reuse the values the walk-up cached).
  const cursor = new Cursor(model);
  const tableCursor = new Cursor(model);
  let checked = 0;
  const walk = (depth: number): void => {
    for (let order = 0; order < ORDER_COUNT; order++) {
      const expected = cursor.resolve(depth, order);
      const expectedDepth = cursor.lastStorageDepth;
      assert.equal(
        tableCursor.resolveWithTable(depth, order, table),
        expected,
        `${label}: depth ${depth}, order ${order}`,
      );
      assert.equal(tableCursor.lastStorageDepth, expectedDepth);
      checked++;
    }
    const mask = cursor.childMask(depth);
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      cursor.descend(depth, octant);
      tableCursor.descend(depth, octant);
      walk(depth + 1);
    }
  };
  walk(0);
  assert.ok(checked > 0);
}

for (const mergeSubtrees of [false, true]) {
  test(`step table matches the walk-up on random trees (${mergeSubtrees ? "DAG" : "tree"})`, () => {
    for (const kind of ["sparse", "dense", "blobs"] as const)
      for (const size of [4, 16, 32])
        for (let seed = 1; seed <= 3; seed++)
          checkTable(
            Octree.fromVoxels(randomGrid(size, kind, seed)),
            mergeSubtrees,
            `${kind} ${size}³ #${seed}`,
          );
  });

  test(`step table matches the walk-up on scenes (${mergeSubtrees ? "DAG" : "tree"})`, () => {
    for (const scene of ["tiles", "spheres", "menger"])
      checkTable(Octree.fromVoxels(SCENES[scene].make()), mergeSubtrees, scene);
  });
}
