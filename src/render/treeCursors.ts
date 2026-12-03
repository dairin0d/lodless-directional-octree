/**
 * What the CPU renderers walk: a path through a tree, with a color for any node on the path.
 * Two implementations, so the same traversal draws both kinds of level of detail:
 *   - LdoColorCursor: the LODless file; a node shows the voxel its order resolves to, found by
 *     walking up (Cursor.resolve), with a step table (stepTable.ts), or not at all ("skip", a
 *     constant color: only for timing what the lookup costs).
 *   - AveragedCursor: the input octree; a node shows the average of its leaves (order ignored).
 */
import { Cursor, type LdoModel } from "../core/decoder.ts";
import { stepTableFor, type StepTable } from "../core/stepTable.ts";

export type VoxelLookup = "walkUp" | "stepTable" | "skip";

const SKIPPED_LOOKUP_ABGR = 0xff8a8a8a;
import type { Octree } from "../core/octree.ts";

export interface TreeCursor {
  readonly maxDepth: number;
  reset(): void;
  /** Child mask of the current node at `depth` (0 for a leaf). */
  childMask(depth: number): number;
  /** Makes child `octant` of the current node at `depth` the current node at depth + 1. */
  descend(depth: number, octant: number): void;
  /** Display color (packed ABGR) of the current node at `depth` seen in `order`. */
  colorAbgr(depth: number, order: number): number;
}

export class LdoColorCursor implements TreeCursor {
  readonly cursor: Cursor;
  private table: StepTable | null = null;
  private lookupMode: VoxelLookup = "walkUp";

  constructor(
    readonly model: LdoModel,
    public channel = 0,
  ) {
    this.cursor = new Cursor(model);
  }

  get maxDepth(): number {
    return this.model.maxDepth;
  }

  reset(): void {
    this.cursor.reset();
  }

  childMask(depth: number): number {
    return this.cursor.childMask(depth);
  }

  descend(depth: number, octant: number): void {
    this.cursor.descend(depth, octant);
  }

  get lookup(): VoxelLookup {
    return this.lookupMode;
  }

  set lookup(mode: VoxelLookup) {
    this.lookupMode = mode;
    if (mode === "stepTable") this.table = stepTableFor(this.model);
  }

  colorAbgr(depth: number, order: number): number {
    if (this.lookupMode === "skip") return SKIPPED_LOOKUP_ABGR;
    const voxel =
      this.lookupMode === "stepTable"
        ? this.cursor.resolveWithTable(depth, order, this.table!)
        : this.cursor.resolve(depth, order);
    return this.model.voxelColorAbgr(this.channel, voxel);
  }
}

export class AveragedCursor implements TreeCursor {
  private readonly nodeAt: Int32Array;

  constructor(readonly octree: Octree) {
    this.nodeAt = new Int32Array(octree.maxDepth + 1);
  }

  get maxDepth(): number {
    return this.octree.maxDepth;
  }

  reset(): void {
    this.nodeAt[0] = 0;
  }

  childMask(depth: number): number {
    return this.octree.childMask[this.nodeAt[depth]];
  }

  descend(depth: number, octant: number): void {
    this.nodeAt[depth + 1] = this.octree.child(this.nodeAt[depth], octant);
  }

  colorAbgr(depth: number): number {
    return this.octree.colorAbgr[this.nodeAt[depth]];
  }
}
