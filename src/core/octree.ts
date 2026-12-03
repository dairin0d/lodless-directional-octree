/**
 * The input model: a "packed octree", plus the conventional averaged level of detail.
 *
 * File format: 8 bytes per node, little-endian.
 *   bytes 0..3  u32 firstChild   index of this node's first child record
 *   byte  4     u8  childMask    bit k set => child in octant k (k = xBit | yBit<<1 | zBit<<2, Y up)
 *   bytes 5..7  R, G, B          leaf color, or for inner nodes the average of their leaves
 * Children are stored contiguously in ascending octant order, so the child in octant k is at
 * firstChild + childRank(childMask, k). Record 0 is the root. All leaves must be at the same depth.
 */
import { POPCOUNT_8, childRank } from "./bits.ts";
import { VoxelGrid, packAbgr } from "./voxelGrid.ts";

const RECORD_BYTES = 8;

export class Octree {
  constructor(
    readonly firstChild: Uint32Array,
    readonly childMask: Uint8Array,
    /** Leaf colors, and leaf-count-weighted averages for inner nodes (packed ABGR). */
    readonly colorAbgr: Uint32Array,
    /** Depth of the leaves (root = 0); the grid is 2^maxDepth voxels per axis. */
    readonly maxDepth: number,
  ) {}

  get nodeCount(): number {
    return this.childMask.length;
  }

  get gridSize(): number {
    return 2 ** this.maxDepth;
  }

  child(node: number, octant: number): number {
    return this.firstChild[node] + childRank(this.childMask[node], octant);
  }

  /** Calls `visit` for every leaf with its integer position. */
  forEachLeaf(visit: (node: number, x: number, y: number, z: number) => void): void {
    const walk = (node: number, depth: number, x: number, y: number, z: number): void => {
      const mask = this.childMask[node];
      if (mask === 0) return visit(node, x, y, z);
      const half = 2 ** (this.maxDepth - depth - 1);
      for (let octant = 0; octant < 8; octant++) {
        if (!((mask >> octant) & 1)) continue;
        walk(
          this.child(node, octant),
          depth + 1,
          x + (octant & 1) * half,
          y + ((octant >> 1) & 1) * half,
          z + ((octant >> 2) & 1) * half,
        );
      }
    };
    walk(0, 0, 0, 0, 0);
  }

  get leafCount(): number {
    let count = 0;
    for (const mask of this.childMask) if (mask === 0) count++;
    return count;
  }

  /** Parses the packed format and checks that every leaf is at the same depth. */
  static fromPackedBytes(buffer: ArrayBuffer): Octree {
    if (buffer.byteLength === 0 || buffer.byteLength % RECORD_BYTES !== 0) {
      throw new Error(`size ${buffer.byteLength} is not a multiple of ${RECORD_BYTES}`);
    }
    const nodeCount = buffer.byteLength / RECORD_BYTES;
    const view = new DataView(buffer);
    const firstChild = new Uint32Array(nodeCount);
    const childMask = new Uint8Array(nodeCount);
    const colorAbgr = new Uint32Array(nodeCount);
    for (let node = 0; node < nodeCount; node++) {
      const offset = node * RECORD_BYTES;
      firstChild[node] = view.getUint32(offset, true);
      childMask[node] = view.getUint8(offset + 4);
      colorAbgr[node] = packAbgr(
        view.getUint8(offset + 5),
        view.getUint8(offset + 6),
        view.getUint8(offset + 7),
      );
    }
    // Walk level by level to find the leaf depth and reject broken or uneven trees.
    let level = [0];
    let depth = 0;
    for (; ; depth++) {
      if (depth > 16) throw new Error("tree deeper than 16 levels");
      const next: number[] = [];
      for (const node of level) {
        const mask = childMask[node];
        if (mask === 0) continue;
        if (firstChild[node] + POPCOUNT_8[mask] > nodeCount)
          throw new Error(`node ${node} points outside the file`);
        for (let rank = 0; rank < POPCOUNT_8[mask]; rank++) next.push(firstChild[node] + rank);
      }
      const leavesHere = level.filter((node) => childMask[node] === 0).length;
      if (leavesHere > 0 && next.length > 0)
        throw new Error(`leaves at depth ${depth} and deeper: only uniform-depth trees are supported`);
      if (next.length === 0) break;
      level = next;
    }
    if (depth < 2) throw new Error("tree must be at least 2 levels deep");
    return new Octree(firstChild, childMask, colorAbgr, depth);
  }

  toPackedBytes(): ArrayBuffer {
    const buffer = new ArrayBuffer(this.nodeCount * RECORD_BYTES);
    const view = new DataView(buffer);
    for (let node = 0; node < this.nodeCount; node++) {
      const offset = node * RECORD_BYTES;
      const color = this.colorAbgr[node];
      view.setUint32(offset, this.firstChild[node], true);
      view.setUint8(offset + 4, this.childMask[node]);
      view.setUint8(offset + 5, color & 255);
      view.setUint8(offset + 6, (color >> 8) & 255);
      view.setUint8(offset + 7, (color >> 16) & 255);
    }
    return buffer;
  }

  /**
   * Builds the tree bottom-up from a voxel grid. Voxels are sorted by Morton code, whose 3-bit
   * groups are exactly the octants along the path from the root, so each level is obtained by
   * dropping the lowest 3 bits and merging equal codes. Nodes are stored breadth-first.
   */
  static fromVoxels(grid: VoxelGrid): Octree {
    if (grid.count === 0) throw new Error("empty voxel grid");
    const maxDepth = grid.depth;
    const voxels: { code: number; color: number }[] = [];
    grid.forEach((x, y, z, color) => voxels.push({ code: mortonCode(x, y, z), color }));
    voxels.sort((first, second) => first.code - second.code);

    interface Level {
      codes: number[];
      childMask: number[];
      firstChildInNextLevel: number[];
      leafCount: number[];
      colorSums: number[][]; // [red, green, blue] sums over leaves
    }
    const leafLevel: Level = {
      codes: voxels.map((voxel) => voxel.code),
      childMask: voxels.map(() => 0),
      firstChildInNextLevel: voxels.map(() => 0),
      leafCount: voxels.map(() => 1),
      colorSums: voxels.map(({ color }) => [color & 255, (color >> 8) & 255, (color >> 16) & 255]),
    };
    const levels: Level[] = [leafLevel];
    for (let depth = maxDepth - 1; depth >= 0; depth--) {
      const children = levels[0];
      const parents: Level = {
        codes: [],
        childMask: [],
        firstChildInNextLevel: [],
        leafCount: [],
        colorSums: [],
      };
      children.codes.forEach((code, childIndex) => {
        const parentCode = Math.floor(code / 8);
        let parent = parents.codes.length - 1;
        if (parent < 0 || parents.codes[parent] !== parentCode) {
          parent = parents.codes.push(parentCode) - 1;
          parents.childMask.push(0);
          parents.firstChildInNextLevel.push(childIndex);
          parents.leafCount.push(0);
          parents.colorSums.push([0, 0, 0]);
        }
        parents.childMask[parent] |= 1 << (code % 8);
        parents.leafCount[parent] += children.leafCount[childIndex];
        for (let channel = 0; channel < 3; channel++)
          parents.colorSums[parent][channel] += children.colorSums[childIndex][channel];
      });
      levels.unshift(parents);
    }

    const levelStart: number[] = [];
    let nodeCount = 0;
    for (const level of levels) {
      levelStart.push(nodeCount);
      nodeCount += level.codes.length;
    }
    const firstChild = new Uint32Array(nodeCount);
    const childMask = new Uint8Array(nodeCount);
    const colorAbgr = new Uint32Array(nodeCount);
    levels.forEach((level, depth) => {
      level.codes.forEach((_, index) => {
        const node = levelStart[depth] + index;
        childMask[node] = level.childMask[index];
        if (depth < maxDepth) firstChild[node] = levelStart[depth + 1] + level.firstChildInNextLevel[index];
        const [red, green, blue] = level.colorSums[index].map((sum) =>
          Math.round(sum / level.leafCount[index]),
        );
        colorAbgr[node] = packAbgr(red, green, blue);
      });
    });
    return new Octree(firstChild, childMask, colorAbgr, maxDepth);
  }
}

/** Interleaves the bits of x, y, z (x lowest), so each 3-bit group is an octant index. */
export function mortonCode(x: number, y: number, z: number): number {
  let code = 0;
  for (let bit = 9; bit >= 0; bit--) {
    code = code * 8 + (((x >> bit) & 1) | (((y >> bit) & 1) << 1) | (((z >> bit) & 1) << 2));
  }
  return code;
}
