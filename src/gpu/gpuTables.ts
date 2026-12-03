/**
 * The LDO file and the input octree, packed into integer arrays for the GPU ray caster.
 *
 * A shader can't decode refinement bits cheaply, so partitions are decoded once on the CPU (with
 * the same decoder the CPU renderers use) and stored per distinct partition. Records keep their
 * structure, with per-child offsets precomputed so the shader needs no loops while descending.
 *
 * records   (uint4, 8 texels per record, root = record 0)
 *   0:   x = childMask | height << 8, y = partition texel offset
 *   1-2: child[octant]               record index (height ≥ 3) or inline child mask (height 2)
 *   3-4: newVoxelsBefore[octant]     new classes of earlier children (where this child's block starts)
 *   5-6: childSegmentOffset[octant]  child's segment start − this node's segment start (height ≥ 3)
 *   7:   stepRow[octant]             step-table row of the link to that child, 16 bits each,
 *                                    2 per uint (only when packed with a step table)
 * partitions (uint4, per distinct partition; offset 0 = the one-class partition of leaves)
 *   P+0: x = classCount;  P+1..3: 48 class labels, 4 per uint;  P+4..: class order sets (low, high), 2 per texel
 * lookups   (uint4)
 *   [mask * 8 + octant] = orders entering that child first (low, high)
 *   [mask * 8 + octant].z = step-table row of a leaf below a height-1 node with that mask
 *   [2048 + mask].x = partition offset of a height-1 node with that mask
 * stepRows  (uint4, 3 texels per row: 48 one-byte entries, see core/stepTable.ts; optional)
 * descent   (uint4, 2 texels per record, for the compact descent): word[octant] = child record
 *           index << 8 | child's child mask (height ≥ 3), or the inline child mask (height 2).
 *           One fetch per step down; partitions and segment starts are read only at the hit.
 * octree    (uint2, the averaged baseline): x = firstChild, y = childMask | RGB << 8
 */
import { POPCOUNT_8, childRank } from "../core/bits.ts";
import { PartitionCache, type LdoModel } from "../core/decoder.ts";
import type { Octree } from "../core/octree.ts";
import { ORDERS_ENTERING_CHILD_HIGH, ORDERS_ENTERING_CHILD_LOW } from "../core/orderSet.ts";
import { LEAF_PARTITION, heightOnePartition, type OrderPartition } from "../core/partition.ts";
import type { StepTable } from "../core/stepTable.ts";

/** Row ids are stored in 16 bits. */
export const MAX_GPU_STEP_ROWS = 65536;

export interface GpuTables {
  records: Uint32Array;
  recordCount: number;
  partitions: Uint32Array;
  partitionTexels: number;
  distinctPartitions: number;
  lookups: Uint32Array;
  octree: Uint32Array;
  rootSegmentStart: number;
  /** Step-table rows, when packed with a step table that fits (null otherwise). */
  stepRows: Uint32Array | null;
  descent: Uint32Array;
}

export function packGpuTables(
  model: LdoModel,
  octree: Octree,
  stepTable: StepTable | null = null,
): GpuTables {
  const withSteps = stepTable !== null && stepTable.rowCount <= MAX_GPU_STEP_ROWS;
  const records = model.records;
  const partitionWords: number[] = [];
  const partitionOffsetByKey = new Map<string, number>();
  const addPartition = (partition: OrderPartition): number => {
    const key = partition.classOfOrder.join(",");
    const existing = partitionOffsetByKey.get(key);
    if (existing !== undefined) return existing;
    const offset = partitionWords.length / 4;
    partitionWords.push(partition.classCount, 0, 0, 0);
    for (let word = 0; word < 12; word++) {
      const labels = partition.classOfOrder.subarray(word * 4, word * 4 + 4);
      partitionWords.push((labels[0] | (labels[1] << 8) | (labels[2] << 16) | (labels[3] << 24)) >>> 0);
    }
    for (let classIndex = 0; classIndex < partition.classCount; classIndex++) {
      partitionWords.push(partition.classOrdersLow[classIndex], partition.classOrdersHigh[classIndex]);
    }
    while (partitionWords.length % 4) partitionWords.push(0);
    partitionOffsetByKey.set(key, offset);
    return offset;
  };
  addPartition(LEAF_PARTITION); // offset 0

  const lookups = new Uint32Array((2048 + 256) * 4);
  for (let index = 0; index < 2048; index++) {
    lookups[index * 4] = ORDERS_ENTERING_CHILD_LOW[index];
    lookups[index * 4 + 1] = ORDERS_ENTERING_CHILD_HIGH[index];
  }
  for (let mask = 1; mask < 256; mask++) lookups[(2048 + mask) * 4] = addPartition(heightOnePartition(mask));

  // Number the records reachable from the root (depth-first, root = 0).
  const indexOfRecord = new Map<number, number>();
  const recordList: { offset: number; height: number }[] = [];
  const number = (offset: number, height: number): void => {
    if (indexOfRecord.has(offset)) return;
    indexOfRecord.set(offset, recordList.length);
    recordList.push({ offset, height });
    if (height < 3) return;
    const childCount = POPCOUNT_8[records.childMask(offset)];
    for (let rank = 0; rank < childCount; rank++)
      number(records.childRecord(offset, childCount, rank), height - 1);
  };
  number(model.header.rootRecordOffset, model.maxDepth);

  const partitions = new PartitionCache(model, 1);
  const packedRecords = new Uint32Array(recordList.length * 32);
  const descent = new Uint32Array(recordList.length * 8);
  if (recordList.length >= 1 << 24) throw new Error("too many records for the compact descent");
  recordList.forEach(({ offset, height }, index) => {
    const base = index * 32;
    const mask = records.childMask(offset);
    const childCount = POPCOUNT_8[mask];
    packedRecords[base] = mask | (height << 8);
    packedRecords[base + 1] = addPartition(partitions.get(offset, height));
    let newBefore = 0;
    for (let rank = 0; rank < childCount; rank++) newBefore += records.childNewCount(offset, rank);
    let segmentOffset = newBefore; // children's segments follow the block of new voxels
    newBefore = 0;
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      const rank = childRank(mask, octant);
      packedRecords[base + 12 + octant] = newBefore;
      newBefore += records.childNewCount(offset, rank);
      if (withSteps) {
        const row = stepTable.rowOfLink[stepTable.linkBase(offset) + octant];
        packedRecords[base + 28 + (octant >> 1)] |= row << ((octant & 1) * 16);
      }
      if (height === 2) {
        packedRecords[base + 4 + octant] = records.inlineChildMask(offset, childCount, rank);
        descent[index * 8 + octant] = records.inlineChildMask(offset, childCount, rank);
      } else {
        const child = records.childRecord(offset, childCount, rank);
        packedRecords[base + 4 + octant] = indexOfRecord.get(child)!;
        descent[index * 8 + octant] = ((indexOfRecord.get(child)! << 8) | records.childMask(child)) >>> 0;
        packedRecords[base + 20 + octant] = segmentOffset;
        segmentOffset += records.voxelsInside(child);
      }
    }
  });

  const packedOctree = new Uint32Array(octree.nodeCount * 2);
  for (let node = 0; node < octree.nodeCount; node++) {
    packedOctree[node * 2] = octree.firstChild[node];
    packedOctree[node * 2 + 1] = (octree.childMask[node] | ((octree.colorAbgr[node] & 0xffffff) << 8)) >>> 0;
  }

  return {
    records: packedRecords,
    recordCount: recordList.length,
    partitions: Uint32Array.from(partitionWords),
    partitionTexels: partitionWords.length / 4,
    distinctPartitions: partitionOffsetByKey.size,
    lookups,
    octree: packedOctree,
    rootSegmentStart: model.voxelCount - records.voxelsInside(model.header.rootRecordOffset),
    stepRows: withSteps ? packStepRows(stepTable, lookups) : null,
    descent,
  };
}

/** The rows as uint4 texels, and each leaf link's row id into lookups[mask * 8 + octant].z. */
function packStepRows(table: StepTable, lookups: Uint32Array): Uint32Array {
  for (let index = 0; index < 2048; index++) lookups[index * 4 + 2] = Math.max(0, table.leafRowOf[index]);
  const rows = table.rows;
  const words = new Uint32Array(table.rowCount * 12);
  for (let word = 0; word < words.length; word++)
    words[word] =
      (rows[word * 4] |
        (rows[word * 4 + 1] << 8) |
        (rows[word * 4 + 2] << 16) |
        (rows[word * 4 + 3] << 24)) >>>
      0;
  return words;
}

/** One channel of the voxel stream as RGBA8 texels (components beyond 3 are dropped). */
export function packVoxelColors(model: LdoModel, channel: number): Uint8Array {
  const source = model.channelData[channel];
  const components = model.header.channels[channel].componentCount;
  const texels = new Uint8Array(model.voxelCount * 4);
  for (let voxel = 0; voxel < model.voxelCount; voxel++) {
    for (let component = 0; component < 3; component++)
      texels[voxel * 4 + component] = source[voxel * components + Math.min(component, components - 1)];
    texels[voxel * 4 + 3] = 255;
  }
  return texels;
}
