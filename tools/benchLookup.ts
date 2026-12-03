/**
 * CPU splatting time by voxel lookup: walk-up, step table, skipped lookup (constant color), and
 * the averaged octree as a baseline. Same traversal, culling and screen-size limit throughout.
 *
 *   npx tsx tools/benchLookup.ts [scene ...]     (env: SIZE=1600x900, NODE_PIXELS=1, RUNS=7)
 */
import { colorChannel } from "../src/core/channels.ts";
import { LdoModel } from "../src/core/decoder.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { Octree } from "../src/core/octree.ts";
import { SCENES } from "../src/core/scenes/index.ts";
import { stepTableFor } from "../src/core/stepTable.ts";
import { OrbitCamera } from "../src/render/camera.ts";
import { SoftwareRasterizer } from "../src/render/softwareRasterizer.ts";
import { renderSplats } from "../src/render/splatRenderer.ts";
import {
  AveragedCursor,
  LdoColorCursor,
  type TreeCursor,
  type VoxelLookup,
} from "../src/render/treeCursors.ts";

const [width, height] = (process.env.SIZE ?? "1600x900").split("x").map(Number);
const maxNodePixels = Number(process.env.NODE_PIXELS ?? 1);
const runs = Number(process.env.RUNS ?? 7);
const distances = [1, 2, 4];

const median = (values: number[]) =>
  [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];

function bench(sceneName: string): void {
  const octree = Octree.fromVoxels(SCENES[sceneName].make());
  const { bytes, stats } = encodeLdo(octree, { mergeSubtrees: true, channels: [colorChannel(octree)] });
  const model = LdoModel.parse(bytes);
  const table = stepTableFor(model);
  console.log(
    `\n${SCENES[sceneName].label}: structure ${(stats.structureBytes / 1024).toFixed(1)} KiB · step table ` +
      `${table.rowCount.toLocaleString()} rows, ${(table.byteLength / 1024).toFixed(1)} KiB, built in ${table.buildMilliseconds.toFixed(0)} ms`,
  );
  const ldo = new LdoColorCursor(model);
  const averaged = new AveragedCursor(octree);
  const modes: [string, TreeCursor, VoxelLookup | null][] = [
    ["averaged", averaged, null],
    ["walk-up", ldo, "walkUp"],
    ["step table", ldo, "stepTable"],
    ["skip lookup", ldo, "skip"],
  ];
  const camera = new OrbitCamera();
  for (const distance of distances) {
    camera.reset(octree.gridSize);
    camera.distance *= distance;
    const frame = camera.frame(width, height);
    const detail = { limitByScreenSize: true, maxNodePixels, maxDepth: octree.maxDepth };
    const cells: string[] = [];
    let splats = 0;
    let walkUpTime = 0;
    for (const [name, cursor, lookup] of modes) {
      if (lookup) ldo.lookup = lookup;
      const times: number[] = [];
      let steps = 0;
      for (let run = 0; run < runs + 2; run++) {
        const raster = new SoftwareRasterizer(width, height);
        raster.clear(0xff1a1512);
        ldo.cursor.backtrackSteps = 0;
        const start = performance.now();
        const result = renderSplats(cursor, frame, raster, detail, true);
        const elapsed = performance.now() - start;
        if (run >= 2) times.push(elapsed);
        splats = result.splatsDrawn;
        steps = ldo.cursor.backtrackSteps;
      }
      const time = median(times);
      if (name === "walk-up") walkUpTime = time;
      const extra = lookup && lookup !== "skip" ? ` (${(steps / splats).toFixed(2)} steps/splat)` : "";
      const relative =
        walkUpTime && name !== "walk-up" && lookup ? ` ${((time / walkUpTime) * 100).toFixed(0)}%` : "";
      cells.push(`${name} ${time.toFixed(1)} ms${relative}${extra}`);
    }
    console.log(`  ×${distance}, ${splats.toLocaleString()} splats: ${cells.join(" · ")}`);
  }
}

const scenes = process.argv.slice(2);
for (const scene of scenes.length ? scenes : ["park", "terrain", "mandelbulb", "menger"]) bench(scene);
