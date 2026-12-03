/**
 * The demo's model pipeline: an exported LDO file, opened again, gives back the same voxels and,
 * with the same settings, the same file byte for byte.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareModel, type PreparedModel } from "../src/app/modelPipeline.ts";

const copyOf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

function reimport(exported: PreparedModel, mergeSubtrees: boolean): PreparedModel {
  return prepareModel({
    source: { kind: "ldo", name: "exported.ldo", bytes: copyOf(exported.ldoBytes) },
    tiled: false,
    mergeSubtrees,
  });
}

for (const mergeSubtrees of [false, true]) {
  test(`an exported LDO file re-imports unchanged (${mergeSubtrees ? "merged" : "tree"})`, () => {
    for (const scene of ["tiles", "spheres"]) {
      const exported = prepareModel({ source: { kind: "scene", name: scene }, tiled: false, mergeSubtrees });
      const imported = reimport(exported, mergeSubtrees);
      assert.deepEqual(new Uint8Array(imported.octreeBytes), new Uint8Array(exported.octreeBytes), scene);
      assert.deepEqual(imported.ldoBytes, exported.ldoBytes, scene);
      assert.ok(imported.notes.includes("Re-encoded file is identical to the imported one"), scene);
    }
  });
}

test("importing with the other merge setting keeps the voxels and says so", () => {
  const exported = prepareModel({
    source: { kind: "scene", name: "tiles" },
    tiled: false,
    mergeSubtrees: true,
  });
  const imported = reimport(exported, false);
  assert.deepEqual(new Uint8Array(imported.octreeBytes), new Uint8Array(exported.octreeBytes));
  assert.ok(imported.notes.some((note) => note.startsWith("Re-encoded from the imported voxels")));
});

test("files that are not LDO4 are rejected", () => {
  assert.throws(
    () =>
      prepareModel({
        source: { kind: "ldo", name: "bad.ldo", bytes: new Uint8Array(64).buffer },
        tiled: false,
        mergeSubtrees: true,
      }),
    /not an LDO4 file/,
  );
});
