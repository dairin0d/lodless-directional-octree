/**
 * Partitions of the 48 orders.
 *
 * For a node X, two orders are in the same CLASS when they reach the same first leaf of X.
 * A node has at most 48 classes (usually far fewer), and each class stands for one leaf color.
 *
 * Storing a partition explicitly would cost 48 labels per node. Instead it is derived:
 *
 * 1. LOCAL partition, computed from child masks alone. Key each order by
 *    (first child, first grandchild). For a node of height ≤ 2 (whose grandchildren are leaves)
 *    this key IS the first leaf, so the local partition is exact.
 * 2. REFINEMENT bits, stored only for nodes of height ≥ 3. Orders that agree on the first child and
 *    grandchild can still diverge deeper down, so each local class may need splitting.
 *
 * Refinement bit format, per local class in label order, only for classes with ≥ 2 orders:
 *    1 bit  "split": 0 = all orders of this class reach the same leaf
 *    if split: for the 2nd, 3rd, ... order of the class (ascending order index), a sub-class
 *              label in bitsNeeded(subclassesSoFar + 1) bits, where the value `subclassesSoFar`
 *              means "starts a new sub-class" (a restricted-growth string).
 * Bits are written least significant first and padded to whole bytes.
 */
import { BitReader, BitWriter, bitsNeeded } from "./bits.ts";
import { FIRST_CHILD, ORDER_COUNT } from "./orders.ts";
import { ALL_ORDERS_HALF, ORDERS_ENTERING_CHILD_HIGH, ORDERS_ENTERING_CHILD_LOW } from "./orderSet.ts";

export class OrderPartition {
  /** classOfOrder[order] = class index, 0 .. classCount-1. */
  readonly classOfOrder = new Uint8Array(ORDER_COUNT);
  classCount = 0;
  /** The orders of each class as 24-bit halves (see orderSet.ts); valid after updateClassOrders(). */
  readonly classOrdersLow = new Uint32Array(ORDER_COUNT);
  readonly classOrdersHigh = new Uint32Array(ORDER_COUNT);

  /** Rebuilds classOrdersLow/High from classOfOrder. */
  updateClassOrders(): this {
    this.classOrdersLow.fill(0, 0, this.classCount);
    this.classOrdersHigh.fill(0, 0, this.classCount);
    for (let order = 0; order < ORDER_COUNT; order++) {
      const classIndex = this.classOfOrder[order];
      if (order < 24) this.classOrdersLow[classIndex] |= 1 << order;
      else this.classOrdersHigh[classIndex] |= 1 << (order - 24);
    }
    return this;
  }

  copyFrom(other: OrderPartition): this {
    this.classOfOrder.set(other.classOfOrder);
    this.classCount = other.classCount;
    this.classOrdersLow.set(other.classOrdersLow.subarray(0, other.classCount));
    this.classOrdersHigh.set(other.classOrdersHigh.subarray(0, other.classCount));
    return this;
  }

  /**
   * Seen from a parent with `parentMask`, where this node is child `octant`: is the leaf of
   * `classIndex` also a first leaf of the parent? That happens when at least one order of the
   * class enters this child first at the parent. Such classes are INHERITED (stored higher up);
   * the others are NEW: the leaf's chain of "first leaf of" ends here, so it is stored here.
   */
  isInherited(classIndex: number, parentMask: number, octant: number): boolean {
    const entering = parentMask * 8 + octant;
    return (
      ((this.classOrdersLow[classIndex] & ORDERS_ENTERING_CHILD_LOW[entering]) |
        (this.classOrdersHigh[classIndex] & ORDERS_ENTERING_CHILD_HIGH[entering])) !==
      0
    );
  }

  /** Number of NEW classes with an index below `classIndex` (its position among the new ones). */
  newClassRank(classIndex: number, parentMask: number, octant: number): number {
    let rank = 0;
    for (let other = 0; other < classIndex; other++) if (!this.isInherited(other, parentMask, octant)) rank++;
    return rank;
  }

  newClassCount(parentMask: number, octant: number): number {
    return this.newClassRank(this.classCount, parentMask, octant);
  }
}

// ------------------------------------------------------------------ local partition

const scratchKeyToClass = new Int8Array(64);

/**
 * Local partition of a node with `childMask`: orders keyed by (first child, first grandchild).
 * `childMasks[octant]` holds each child's mask; pass null when the children are leaves (height 1),
 * then the key is just the first child. Writes classOfOrder and classCount (not the class sets).
 */
export function localPartition(
  childMask: number,
  childMasks: ArrayLike<number> | null,
  out: OrderPartition,
): void {
  scratchKeyToClass.fill(-1);
  let classCount = 0;
  for (let order = 0; order < ORDER_COUNT; order++) {
    const child = FIRST_CHILD[childMask * ORDER_COUNT + order];
    const key = childMasks ? child * 8 + FIRST_CHILD[childMasks[child] * ORDER_COUNT + order] : child;
    if (scratchKeyToClass[key] < 0) scratchKeyToClass[key] = classCount++;
    out.classOfOrder[order] = scratchKeyToClass[key];
  }
  out.classCount = classCount;
}

// ------------------------------------------------------------------ refinement

const scratchClassSize = new Uint8Array(ORDER_COUNT);

/**
 * Splits the classes of `local` using refinement bits (or copies them when `bits` is null)
 * and writes the exact partition to `out`, class sets included.
 * Sub-classes of local class c get consecutive labels, in local class order.
 */
export function refinePartition(local: OrderPartition, bits: BitReader | null, out: OrderPartition): void {
  scratchClassSize.fill(0, 0, local.classCount);
  for (let order = 0; order < ORDER_COUNT; order++) scratchClassSize[local.classOfOrder[order]]++;

  let nextLabel = 0;
  for (let localClass = 0; localClass < local.classCount; localClass++) {
    const firstLabel = nextLabel;
    const isSplit = bits !== null && scratchClassSize[localClass] > 1 && bits.read(1) === 1;
    let subclassCount = 0;
    for (let order = 0; order < ORDER_COUNT; order++) {
      if (local.classOfOrder[order] !== localClass) continue;
      if (subclassCount === 0 || !isSplit) {
        // The first order of a class always opens sub-class 0; unsplit classes stay whole.
        out.classOfOrder[order] = firstLabel;
        subclassCount = 1;
        continue;
      }
      const subclass = (bits as BitReader).read(bitsNeeded(subclassCount + 1));
      out.classOfOrder[order] = firstLabel + subclass;
      if (subclass === subclassCount) subclassCount++;
    }
    nextLabel = firstLabel + subclassCount;
  }
  out.classCount = nextLabel;
  out.updateClassOrders();
}

/**
 * Encoder side: the refinement bits that split `local`'s classes so that orders end up together
 * exactly when `firstLeafOfOrder[order]` agrees. Returns the bytes.
 */
export function encodeRefinement(local: OrderPartition, firstLeafOfOrder: ArrayLike<number>): number[] {
  const writer = new BitWriter();
  for (let localClass = 0; localClass < local.classCount; localClass++) {
    const subclassLeaves: number[] = [];
    const subclassOfMember: number[] = [];
    for (let order = 0; order < ORDER_COUNT; order++) {
      if (local.classOfOrder[order] !== localClass) continue;
      const leaf = firstLeafOfOrder[order];
      let subclass = subclassLeaves.indexOf(leaf);
      if (subclass < 0) subclass = subclassLeaves.push(leaf) - 1;
      subclassOfMember.push(subclass);
    }
    if (subclassOfMember.length < 2) continue;
    const isSplit = subclassLeaves.length > 1;
    writer.write(isSplit ? 1 : 0, 1);
    if (!isSplit) continue;
    let subclassCount = 1;
    for (let member = 1; member < subclassOfMember.length; member++) {
      writer.write(subclassOfMember[member], bitsNeeded(subclassCount + 1));
      if (subclassOfMember[member] === subclassCount) subclassCount++;
    }
  }
  return writer.bytes;
}

// ------------------------------------------------------------------ fixed partitions

/** A leaf has one class containing all 48 orders. */
export const LEAF_PARTITION = new OrderPartition();
LEAF_PARTITION.classCount = 1;
LEAF_PARTITION.classOrdersLow[0] = ALL_ORDERS_HALF;
LEAF_PARTITION.classOrdersHigh[0] = ALL_ORDERS_HALF;

/** Partitions of height-1 nodes depend only on their mask; computed once per mask. */
const HEIGHT_ONE_PARTITIONS: OrderPartition[] = [];
export function heightOnePartition(childMask: number): OrderPartition {
  let partition = HEIGHT_ONE_PARTITIONS[childMask];
  if (!partition) {
    const local = new OrderPartition();
    localPartition(childMask, null, local);
    partition = HEIGHT_ONE_PARTITIONS[childMask] = new OrderPartition();
    refinePartition(local, null, partition);
  }
  return partition;
}
