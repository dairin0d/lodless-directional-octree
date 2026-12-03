/**
 * Octree → LDO4 file (format.ts), in one post-order pass.
 *
 * Each subtree is summarized for its parent by its 48 first leaves (one per order). The parent
 * derives its own first leaves from them (first(node, o) = first(first child under o, o)), so the
 * encoder never needs more than one summary per level of the current path plus the children
 * being combined: memory grows with depth, not with the number of nodes (apart from the output).
 *
 * Records are written children-first, so a parent can refer to its children's offsets. With
 * merging on, a record identical to an earlier one is not written again (the structure becomes
 * a DAG); the voxel stream is unchanged.
 */
import { BitReader } from "./bits.ts";
import type { LeafChannel } from "./channels.ts";
import { writeLdoFile } from "./format.ts";
import type { Octree } from "./octree.ts";
import { FIRST_CHILD, ORDER_COUNT } from "./orders.ts";
import {
  LEAF_PARTITION,
  OrderPartition,
  encodeRefinement,
  heightOnePartition,
  localPartition,
  refinePartition,
} from "./partition.ts";

export interface EncodeOptions {
  mergeSubtrees: boolean;
  channels: LeafChannel[];
}

export interface EncodeStats {
  /** Records written (fewer than recordNodes when subtrees are merged). */
  records: number;
  /** Nodes of height ≥ 2, i.e. records an unmerged tree would have. */
  recordNodes: number;
  structureBytes: number;
  refinementBytes: number;
  voxelCount: number;
  channelBytes: number;
  totalBytes: number;
}

/** What a parent needs to know about an encoded child subtree. */
interface SubtreeSummary {
  childMask: number;
  /** Octree node of the first leaf, per order. */
  firstLeaf: Int32Array;
  partition: OrderPartition;
  /** Offset of the node's record, or -1 (height < 2). */
  record: number;
  /** Leaves stored inside this subtree, in stream order. */
  segment: number[];
}

export function encodeLdo(octree: Octree, options: EncodeOptions): { bytes: Uint8Array; stats: EncodeStats } {
  const maxDepth = octree.maxDepth;
  const structure: number[] = [];
  const recordByContent = new Map<string, number>();
  const stats = { records: 0, recordNodes: 0, refinementBytes: 0 };

  const writeRecord = (content: number[], refinementLength: number): number => {
    stats.recordNodes++;
    const key = options.mergeSubtrees ? String.fromCharCode(...content) : "";
    const existing = recordByContent.get(key);
    if (existing !== undefined) return existing;
    const offset = structure.length;
    for (const byte of content) structure.push(byte);
    if (options.mergeSubtrees) recordByContent.set(key, offset);
    stats.records++;
    stats.refinementBytes += refinementLength;
    return offset;
  };

  const encodeNode = (node: number, height: number): SubtreeSummary => {
    const childMask = octree.childMask[node];
    if (height === 0) {
      return {
        childMask,
        firstLeaf: new Int32Array(ORDER_COUNT).fill(node),
        partition: LEAF_PARTITION,
        record: -1,
        segment: [],
      };
    }

    // 1. Children first (post-order).
    const children: SubtreeSummary[] = [];
    for (let octant = 0; octant < 8; octant++) {
      if ((childMask >> octant) & 1) children[octant] = encodeNode(octree.child(node, octant), height - 1);
    }

    // 2. This node's first leaves come from the first child of each order.
    const firstLeaf = new Int32Array(ORDER_COUNT);
    for (let order = 0; order < ORDER_COUNT; order++) {
      firstLeaf[order] = children[FIRST_CHILD[childMask * ORDER_COUNT + order]].firstLeaf[order];
    }

    // 3. Partition: local (from masks), refined with stored bits for height ≥ 3. Computing it with
    //    the decoder's own functions guarantees both sides number the classes the same way.
    let partition: OrderPartition;
    let refinement: number[] = [];
    if (height === 1) partition = heightOnePartition(childMask);
    else {
      const childMasks = Array.from({ length: 8 }, (_, octant) => children[octant]?.childMask ?? 0);
      const local = new OrderPartition();
      localPartition(childMask, childMasks, local);
      if (height >= 3) refinement = encodeRefinement(local, firstLeaf);
      partition = new OrderPartition();
      refinePartition(local, height >= 3 ? new BitReader(Uint8Array.from(refinement)) : null, partition);
    }

    // 4. The segment: children's new classes (in child order, class order), then each child's segment.
    const newCounts: number[] = [];
    const segment: number[] = [];
    children.forEach((child, octant) => {
      const leaves = classLeaves(child);
      let newCount = 0;
      for (let classIndex = 0; classIndex < child.partition.classCount; classIndex++) {
        if (child.partition.isInherited(classIndex, childMask, octant)) continue;
        segment.push(leaves[classIndex]);
        newCount++;
      }
      newCounts.push(newCount);
    });
    for (const child of children) if (child) appendAll(segment, child.segment);

    // 5. The record (height ≥ 2).
    let record = -1;
    if (height >= 2) {
      const content = [childMask, refinement.length, ...u32Bytes(segment.length), ...newCounts];
      for (const child of children) {
        if (!child) continue;
        if (height === 2) content.push(child.childMask);
        else content.push(...u32Bytes(child.record));
      }
      content.push(...refinement);
      record = writeRecord(content, refinement.length);
    }
    return { childMask, firstLeaf, partition, record, segment };
  };

  if (maxDepth < 2 || maxDepth > 16) throw new Error(`tree depth ${maxDepth} is outside 2..16`);
  const root = encodeNode(0, maxDepth);
  const stream = classLeaves(root);
  appendAll(stream, root.segment);
  const leafCount = octree.leafCount;
  if (stream.length !== leafCount)
    throw new Error(`internal error: ${stream.length} voxels stored for ${leafCount} leaves`);

  const channelData = options.channels.map((channel) => {
    const data = new Uint8Array(stream.length * channel.componentCount);
    stream.forEach((leaf, voxel) => {
      for (let component = 0; component < channel.componentCount; component++) {
        data[voxel * channel.componentCount + component] =
          channel.valuesByNode[leaf * channel.componentCount + component];
      }
    });
    return data;
  });
  const bytes = writeLdoFile(
    {
      maxDepth,
      mergedSubtrees: options.mergeSubtrees,
      rootRecordOffset: root.record,
      voxelCount: stream.length,
      channels: options.channels.map(({ name, componentCount }) => ({ name, componentCount })),
    },
    Uint8Array.from(structure),
    channelData,
  );
  return {
    bytes,
    stats: {
      ...stats,
      structureBytes: structure.length,
      voxelCount: stream.length,
      channelBytes: channelData.reduce((sum, data) => sum + data.length, 0),
      totalBytes: bytes.length,
    },
  };
}

/** One representative leaf per class (the first leaf of any order in that class). */
function classLeaves(summary: SubtreeSummary): number[] {
  const leaves: number[] = [];
  for (let order = 0; order < ORDER_COUNT; order++) {
    const classIndex = summary.partition.classOfOrder[order];
    if (leaves[classIndex] === undefined) leaves[classIndex] = summary.firstLeaf[order];
  }
  return leaves;
}

/** push(...source) overflows the call stack for large arrays; this doesn't. */
function appendAll(target: number[], source: number[]): void {
  for (const value of source) target.push(value);
}

const u32Bytes = (value: number) => [
  value & 255,
  (value >> 8) & 255,
  (value >> 16) & 255,
  (value >>> 24) & 255,
];
