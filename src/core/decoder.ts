/**
 * Decoding an LDO4 file: a Cursor that follows a path down the tree and, at any node on it,
 * finds which stored voxel that node shows for a given order.
 *
 * Nothing is precomputed at load time. Partitions are derived from the records on demand
 * (partition.ts), with a small cache so shared or revisited records aren't decoded twice.
 *
 * Resolving (backtracking). At the node where the walk stops, the order picks a class. If some
 * order of that class also makes this node the parent's first child, the parent's first leaf for
 * that order is the same leaf, so we step up to the parent (switching to such an order if needed)
 * and repeat. When no order of the class enters the node first, the leaf's chain tops out here:
 * it is one of this node's NEW classes, stored in the parent's segment at
 *   segmentStart(parent) + (new classes of earlier siblings) + (rank among this node's new classes).
 * At the root, class c is simply voxel c.
 */
import { BitReader, POPCOUNT_8, childRank } from "./bits.ts";
import { RecordReader, readLdoFile, type LdoHeader } from "./format.ts";
import {
  ORDERS_ENTERING_CHILD_HIGH,
  ORDERS_ENTERING_CHILD_LOW,
  lowestOrder,
  orderSetHas,
} from "./orderSet.ts";
import {
  LEAF_PARTITION,
  OrderPartition,
  heightOnePartition,
  localPartition,
  refinePartition,
} from "./partition.ts";
import { ORDER_COUNT } from "./orders.ts";
import type { StepTable } from "./stepTable.ts";

/** Marks a stop in a step row (see stepTable.ts; kept here to avoid an import cycle). */
const STEP_STOP = 0x80;

export class LdoModel {
  readonly records: RecordReader;

  private constructor(
    readonly header: LdoHeader,
    readonly structure: Uint8Array,
    readonly channelData: Uint8Array[],
    readonly byteLength: number,
  ) {
    this.records = new RecordReader(structure);
  }

  static parse(bytes: Uint8Array): LdoModel {
    const { header, structure, channelData } = readLdoFile(bytes);
    return new LdoModel(header, structure, channelData, bytes.length);
  }

  get maxDepth(): number {
    return this.header.maxDepth;
  }

  get voxelCount(): number {
    return this.header.voxelCount;
  }

  channelIndex(name: string): number {
    const index = this.header.channels.findIndex((channel) => channel.name === name);
    if (index < 0) throw new Error(`no channel "${name}"`);
    return index;
  }

  /** A 3-component channel value of a voxel as packed ABGR (for display). */
  voxelColorAbgr(channel: number, voxel: number): number {
    const data = this.channelData[channel];
    return (0xff000000 | (data[voxel * 3 + 2] << 16) | (data[voxel * 3 + 1] << 8) | data[voxel * 3]) >>> 0;
  }
}

/**
 * Partitions of records, decoded on demand: local partition from the masks of the record and its
 * children, refined by the record's refinement bits. Direct-mapped cache keyed by record offset;
 * a returned partition stays valid until the next call that maps to the same slot.
 */
export class PartitionCache {
  computedCount = 0;
  private readonly slotRecord: Int32Array;
  private readonly slotPartition: OrderPartition[];
  private readonly slotBits: number;
  private readonly local = new OrderPartition();
  private readonly childMasks = new Uint8Array(8);
  private readonly bits: BitReader;

  constructor(
    private readonly model: LdoModel,
    slotCount = 4096,
  ) {
    this.slotBits = Math.max(0, Math.ceil(Math.log2(Math.max(1, slotCount))));
    this.slotRecord = new Int32Array(1 << this.slotBits).fill(-1);
    this.slotPartition = Array.from({ length: 1 << this.slotBits }, () => new OrderPartition());
    this.bits = new BitReader(model.structure);
  }

  get(record: number, height: number): OrderPartition {
    const slot = this.slotBits ? Math.imul(record, 0x9e3779b1) >>> (32 - this.slotBits) : 0;
    const partition = this.slotPartition[slot];
    if (this.slotRecord[slot] === record) return partition;
    this.slotRecord[slot] = record;
    this.computedCount++;

    const records = this.model.records;
    const mask = records.childMask(record);
    const childCount = POPCOUNT_8[mask];
    for (let octant = 0, rank = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      this.childMasks[octant] =
        height === 2
          ? records.inlineChildMask(record, childCount, rank)
          : records.childMask(records.childRecord(record, childCount, rank));
      rank++;
    }
    localPartition(mask, this.childMasks, this.local);
    if (height >= 3) this.bits.seek(records.refinementStart(record, childCount));
    refinePartition(this.local, height >= 3 ? this.bits : null, partition);
    return partition;
  }
}

/** One step of a resolve, for explanations (the inspector). */
export interface ResolveStep {
  depth: number;
  order: number;
  classIndex: number;
  classCount: number;
  /** Whether the class continues to the parent (inherited) or tops out here (new). */
  inherited: boolean;
}

export interface ResolveTrace {
  steps: ResolveStep[];
  voxel: number;
  storageDepth: number;
  /** For voxels stored below the root: where in the parent's segment. */
  segmentStart?: number;
  earlierSiblingsNewCount?: number;
  rankAmongNew?: number;
}

/**
 * A path from the root to some node, with the decoding state of every node on it.
 * Typical use: reset(), then descend(depth, octant) along a traversal (descending at a depth
 * discards whatever was below it), and resolve(depth, order) wherever a node is drawn.
 */
export class Cursor {
  readonly maxDepth: number;
  backtrackSteps = 0;
  /** Storage depth of the voxel found by the last resolve(). */
  lastStorageDepth = 0;

  private readonly recordAt: Int32Array;
  private readonly maskAt: Uint8Array;
  private readonly octantAt: Int8Array;
  /** Segment start per level, computed only when a resolve needs it (see segmentStart()). */
  private readonly segmentStartAt: Float64Array;
  private readonly segmentReady: Uint8Array;
  private readonly partitionAt: OrderPartition[];
  private readonly partitionReady: Uint8Array;

  constructor(
    readonly model: LdoModel,
    readonly partitions = new PartitionCache(model),
  ) {
    this.maxDepth = model.maxDepth;
    const levels = this.maxDepth + 1;
    this.recordAt = new Int32Array(levels);
    this.maskAt = new Uint8Array(levels);
    this.octantAt = new Int8Array(levels);
    this.segmentStartAt = new Float64Array(levels);
    this.segmentReady = new Uint8Array(levels);
    this.partitionAt = Array.from({ length: levels }, () => new OrderPartition());
    this.partitionReady = new Uint8Array(levels);
    this.reset();
  }

  /** Back to the root. The root's own classes come first in the stream, then its segment. */
  reset(): void {
    const root = this.model.header.rootRecordOffset;
    this.recordAt[0] = root;
    this.maskAt[0] = this.model.records.childMask(root);
    this.segmentStartAt[0] = this.model.voxelCount - this.model.records.voxelsInside(root);
    this.segmentReady[0] = 1;
    this.partitionReady[0] = 0;
  }

  /** Child mask of the current node at `depth` (0 for a leaf). */
  childMask(depth: number): number {
    return this.maskAt[depth];
  }

  /** Makes child `octant` of the current node at `depth` the current node at depth + 1. */
  descend(depth: number, octant: number): void {
    const child = depth + 1;
    const height = this.maxDepth - depth;
    const records = this.model.records;
    this.octantAt[child] = octant;
    this.partitionReady[child] = 0;
    this.recordAt[child] = -1;
    if (height === 1) {
      this.maskAt[child] = 0; // a leaf
      return;
    }
    const record = this.recordAt[depth];
    const mask = this.maskAt[depth];
    const childCount = POPCOUNT_8[mask];
    const rank = childRank(mask, octant);
    if (height === 2) {
      this.maskAt[child] = records.inlineChildMask(record, childCount, rank);
      return;
    }
    const childRecord = records.childRecord(record, childCount, rank);
    this.recordAt[child] = childRecord;
    this.maskAt[child] = records.childMask(childRecord);
    this.segmentReady[child] = 0; // computed on demand by segmentStart()
  }

  /**
   * Segment start of the current record at `depth`: it follows its parent's new-class block and
   * its earlier siblings' segments. Computed lazily, so a descent that never resolves inside a
   * subtree (most of them) doesn't pay for it.
   */
  private segmentStart(depth: number, table: StepTable | null = null): number {
    if (this.segmentReady[depth]) return this.segmentStartAt[depth];
    const parent = depth - 1;
    if (table) {
      // With a step table, each link knows its child's segment offset: one addition per level.
      const start =
        this.segmentStart(parent, table) +
        table.segmentOffsetLink[table.linkBase(this.recordAt[parent]) + this.octantAt[depth]];
      this.segmentStartAt[depth] = start;
      this.segmentReady[depth] = 1;
      return start;
    }
    const records = this.model.records;
    const record = this.recordAt[parent];
    const mask = this.maskAt[parent];
    const childCount = POPCOUNT_8[mask];
    const rank = childRank(mask, this.octantAt[depth]);
    let start = this.segmentStart(parent);
    for (let sibling = 0; sibling < childCount; sibling++) start += records.childNewCount(record, sibling);
    for (let sibling = 0; sibling < rank; sibling++)
      start += records.voxelsInside(records.childRecord(record, childCount, sibling));
    this.segmentStartAt[depth] = start;
    this.segmentReady[depth] = 1;
    return start;
  }

  /** Index of the voxel shown by the current node at `depth` under `order`. */
  resolve(depth: number, order: number): number {
    return this.walkUp(depth, order, null);
  }

  /**
   * Same result as resolve(), using precomputed step rows (stepTable.ts): each level up is one
   * table read, and the final rank and sibling count come from the table too.
   */
  resolveWithTable(depth: number, order: number, table: StepTable): number {
    const rows = table.rows;
    let level = depth;
    let rank = -1;
    while (level > 0) {
      const parent = level - 1;
      const octant = this.octantAt[level];
      const row =
        this.recordAt[parent] < 0
          ? table.leafRowOf[this.maskAt[parent] * 8 + octant] // below a height-1 node
          : table.rowOfLink[table.linkBase(this.recordAt[parent]) + octant];
      const entry = rows[row * ORDER_COUNT + order];
      if (entry & STEP_STOP) {
        rank = entry & ~STEP_STOP;
        break;
      }
      order = entry;
      level--;
      this.backtrackSteps++;
    }
    this.lastStorageDepth = level;
    if (level === 0) return this.partition(0).classOfOrder[order];
    const parent = level - 1;
    const newBefore = table.newBeforeLink[table.linkBase(this.recordAt[parent]) + this.octantAt[level]];
    return this.segmentStart(parent, table) + newBefore + rank;
  }

  /** Same as resolve(), recording each step. */
  trace(depth: number, order: number): ResolveTrace {
    const trace: ResolveTrace = { steps: [], voxel: 0, storageDepth: 0 };
    trace.voxel = this.walkUp(depth, order, trace);
    trace.storageDepth = this.lastStorageDepth;
    return trace;
  }

  private walkUp(depth: number, order: number, trace: ResolveTrace | null): number {
    let level = depth;
    let partition = this.partition(level);
    let classIndex = partition.classOfOrder[order];
    while (level > 0) {
      const entering = this.maskAt[level - 1] * 8 + this.octantAt[level];
      const low = partition.classOrdersLow[classIndex] & ORDERS_ENTERING_CHILD_LOW[entering];
      const high = partition.classOrdersHigh[classIndex] & ORDERS_ENTERING_CHILD_HIGH[entering];
      const inherited = (low | high) !== 0;
      trace?.steps.push({ depth: level, order, classIndex, classCount: partition.classCount, inherited });
      if (!inherited) break;
      // Continue with an order that both belongs to the class and enters this node first.
      if (!orderSetHas(low, high, order)) order = lowestOrder(low, high);
      level--;
      partition = this.partition(level);
      classIndex = partition.classOfOrder[order];
      this.backtrackSteps++;
    }
    this.lastStorageDepth = level;
    if (level === 0) {
      trace?.steps.push({ depth: 0, order, classIndex, classCount: partition.classCount, inherited: false });
      return classIndex;
    }
    const parent = level - 1;
    const parentMask = this.maskAt[parent];
    const octant = this.octantAt[level];
    const rank = childRank(parentMask, octant);
    let earlierSiblingsNewCount = 0;
    for (let sibling = 0; sibling < rank; sibling++) {
      earlierSiblingsNewCount += this.model.records.childNewCount(this.recordAt[parent], sibling);
    }
    const rankAmongNew = partition.newClassRank(classIndex, parentMask, octant);
    if (trace)
      Object.assign(trace, {
        segmentStart: this.segmentStart(parent),
        earlierSiblingsNewCount,
        rankAmongNew,
      });
    return this.segmentStart(parent) + earlierSiblingsNewCount + rankAmongNew;
  }

  /** The exact partition of the current node at `depth`, decoded on first use. */
  partition(depth: number): OrderPartition {
    const height = this.maxDepth - depth;
    if (height === 0) return LEAF_PARTITION;
    if (height === 1) return heightOnePartition(this.maskAt[depth]);
    if (!this.partitionReady[depth]) {
      this.partitionAt[depth].copyFrom(this.partitions.get(this.recordAt[depth], height));
      this.partitionReady[depth] = 1;
    }
    return this.partitionAt[depth];
  }
}

/**
 * Calls `visit` for every leaf with its position, voxel index and storage depth.
 * (Any order resolves a leaf to the same voxel; the walk follows the leaf's own chain.)
 */
export function forEachStoredLeaf(
  model: LdoModel,
  visit: (x: number, y: number, z: number, voxel: number, storageDepth: number) => void,
): void {
  const cursor = new Cursor(model);
  const walk = (depth: number, x: number, y: number, z: number): void => {
    if (depth === model.maxDepth) {
      const voxel = cursor.resolve(depth, 0);
      return visit(x, y, z, voxel, cursor.lastStorageDepth);
    }
    const mask = cursor.childMask(depth);
    const half = 2 ** (model.maxDepth - depth - 1);
    for (let octant = 0; octant < 8; octant++) {
      if (!((mask >> octant) & 1)) continue;
      cursor.descend(depth, octant);
      walk(
        depth + 1,
        x + (octant & 1) * half,
        y + ((octant >> 1) & 1) * half,
        z + ((octant >> 2) & 1) * half,
      );
    }
  };
  walk(0, 0, 0, 0);
}
