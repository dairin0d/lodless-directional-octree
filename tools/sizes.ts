/** Prints encoded sizes and encode times of the scenes, and of a packed octree file if given: `npx tsx tools/sizes.ts [model.bin]`. */
import fs from "node:fs";
import { colorChannel } from "../src/core/channels.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { Octree } from "../src/core/octree.ts";
import { SCENES } from "../src/core/scenes/index.ts";

const modelPath = process.argv[2];
const models: [string, () => Octree][] = Object.entries(SCENES).map(
  ([name, scene]): [string, () => Octree] => [name, () => Octree.fromVoxels(scene.make())],
);
if (modelPath) {
  models.unshift([
    modelPath,
    () => Octree.fromPackedBytes(new Uint8Array(fs.readFileSync(modelPath)).buffer),
  ]);
}
const kib = (bytes: number) => (bytes / 1024).toFixed(1).padStart(8);
for (const [name, load] of models) {
  let start = performance.now();
  const octree = load();
  const loadMs = performance.now() - start;
  for (const mergeSubtrees of [false, true]) {
    start = performance.now();
    const { stats } = encodeLdo(octree, { mergeSubtrees, channels: [colorChannel(octree)] });
    const encodeMs = performance.now() - start;
    console.log(
      `${name.padEnd(11)} ${mergeSubtrees ? "DAG " : "tree"} leaves ${String(stats.voxelCount).padStart(8)}  total ${kib(stats.totalBytes)} KiB` +
        `  structure ${kib(stats.structureBytes)} KiB (refinement ${kib(stats.refinementBytes)})  records ${stats.records}/${stats.recordNodes}` +
        `  load ${loadMs.toFixed(0)} ms, encode ${encodeMs.toFixed(0)} ms`,
    );
  }
}
