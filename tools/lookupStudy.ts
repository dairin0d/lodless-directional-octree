/**
 * How repetitive is the walk-up? A study for precomputed "step tables".
 *
 * One walk-up step at a child is a pure function of (child partition, parent mask, octant, order):
 * either the class is new here (stop; the voxel is rank r among the new classes) or it is
 * inherited (go up, continuing with order o'). This counts how many distinct keys and distinct
 * 48-entry step rows a model needs, what such a table would cost, and how long walks are.
 *
 *   npx tsx tools/lookupStudy.ts [scene ...]
 */
import { Cursor, LdoModel, PartitionCache } from "../src/core/decoder.ts";
import { encodeLdo } from "../src/core/encoder.ts";
import { colorChannel } from "../src/core/channels.ts";
import { Octree } from "../src/core/octree.ts";
import { ORDERS_ENTERING_CHILD_HIGH, ORDERS_ENTERING_CHILD_LOW } from "../src/core/orderSet.ts";
import { lowestOrder, orderSetHas } from "../src/core/orderSet.ts";
import { ORDER_COUNT } from "../src/core/orders.ts";
import { LEAF_PARTITION, heightOnePartition, type OrderPartition } from "../src/core/partition.ts";
import { POPCOUNT_8, childRank } from "../src/core/bits.ts";
import { SCENES } from "../src/core/scenes/index.ts";

/** One step row: for each order, 0x80 | rank when the class is new here, else the next order. */
function stepRow(partition: OrderPartition, parentMask: number, octant: number): Uint8Array {
  const row = new Uint8Array(ORDER_COUNT);
  const entering = parentMask * 8 + octant;
  for (let order = 0; order < ORDER_COUNT; order++) {
    const classIndex = partition.classOfOrder[order];
    const low = partition.classOrdersLow[classIndex] & ORDERS_ENTERING_CHILD_LOW[entering];
    const high = partition.classOrdersHigh[classIndex] & ORDERS_ENTERING_CHILD_HIGH[entering];
    if (low | high) row[order] = orderSetHas(low, high, order) ? order : lowestOrder(low, high);
    else row[order] = 0x80 | partition.newClassRank(classIndex, parentMask, octant);
  }
  return row;
}

function study(sceneName: string): void {
  const octree = Octree.fromVoxels(SCENES[sceneName].make());
  const { bytes, stats } = encodeLdo(octree, { mergeSubtrees: true, channels: [colorChannel(octree)] });
  const model = LdoModel.parse(bytes);
  const records = model.records;
  const partitions = new PartitionCache(model, 1);

  // Distinct partitions and distinct (partition, parent mask, octant) keys over all edges of the DAG.
  const partitionId = new Map<string, number>();
  const idOf = (partition: OrderPartition) => {
    const key = partition.classOfOrder.join(",");
    let id = partitionId.get(key);
    if (id === undefined) partitionId.set(key, (id = partitionId.size));
    return id;
  };
  const stepKeys = new Map<string, number>(); // (partition, mask, octant) → row id
  const rows = new Map<string, number>(); // distinct row contents
  let edges = 0;
  const addEdge = (child: OrderPartition, parentMask: number, octant: number) => {
    edges++;
    const key = `${idOf(child)}/${parentMask}/${octant}`;
    if (stepKeys.has(key)) return;
    const row = stepRow(child, parentMask, octant).join(",");
    if (!rows.has(row)) rows.set(row, rows.size);
    stepKeys.set(key, rows.get(row)!);
  };
  const seen = new Set<number>();
  let recordCount = 0;
  const visit = (offset: number, height: number): void => {
    if (seen.has(offset)) return;
    seen.add(offset);
    recordCount++;
    const mask = records.childMask(offset);
    const childCount = POPCOUNT_8[mask];
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      const rank = childRank(mask, octant);
      if (height === 2) {
        const childMask = records.inlineChildMask(offset, childCount, rank);
        addEdge(heightOnePartition(childMask), mask, octant);
        // The grandchildren are leaves under a height-1 node.
        for (let leaf = 0; leaf < 8; leaf++)
          if ((childMask >> leaf) & 1) addEdge(LEAF_PARTITION, childMask, leaf);
      } else {
        const child = records.childRecord(offset, childCount, rank);
        addEdge(partitions.get(child, height - 1), mask, octant);
        visit(child, height - 1);
      }
    }
  };
  visit(model.header.rootRecordOffset, model.maxDepth);

  // Walk lengths: every node of the (unmerged) tree, 8 of the 48 orders, by height.
  const cursor = new Cursor(model);
  const stepsByHeight = Array.from({ length: model.maxDepth + 1 }, () => ({ walks: 0, steps: 0, max: 0 }));
  const sampleOrders = [0, 7, 13, 20, 26, 33, 39, 46];
  const walk = (depth: number): void => {
    const bucket = stepsByHeight[model.maxDepth - depth];
    for (const order of sampleOrders) {
      const before = cursor.backtrackSteps;
      cursor.resolve(depth, order);
      const steps = cursor.backtrackSteps - before;
      bucket.walks++;
      bucket.steps += steps;
      bucket.max = Math.max(bucket.max, steps);
    }
    if (depth === model.maxDepth) return;
    const mask = cursor.childMask(depth);
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      cursor.descend(depth, octant);
      walk(depth + 1);
    }
  };
  walk(0);

  const kib = (count: number) => `${(count / 1024).toFixed(1)} KiB`;
  console.log(
    `\n${SCENES[sceneName].label}: ${recordCount.toLocaleString()} records, structure ${kib(stats.structureBytes)}`,
  );
  console.log(
    `  distinct partitions ${partitionId.size.toLocaleString()} · edges ${edges.toLocaleString()} · ` +
      `distinct (partition, mask, octant) keys ${stepKeys.size.toLocaleString()} · distinct step rows ${rows.size.toLocaleString()}`,
  );
  console.log(
    `  step table: ${kib(rows.size * ORDER_COUNT)} rows (48 B each) + a 2-byte row id per edge slot ` +
      `(${kib(recordCount * 8 * 2)} if stored in records)`,
  );
  console.log(
    "  walk steps by height (mean / max): " +
      stepsByHeight
        .map((bucket, height) =>
          bucket.walks ? `h${height} ${(bucket.steps / bucket.walks).toFixed(2)}/${bucket.max}` : "",
        )
        .filter(Boolean)
        .join("  "),
  );
}

const scenes = process.argv.slice(2);
for (const scene of scenes.length ? scenes : ["park", "terrain", "mandelbulb", "menger", "spheres"])
  study(scene);
