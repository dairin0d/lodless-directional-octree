/**
 * Sets of orders (subsets of the 48) as bit masks.
 *
 * JavaScript bitwise operators work on 32 bits, so a 48-bit set is kept as two 24-bit halves:
 * `low` holds orders 0..23 and `high` holds orders 24..47. The same split is used on the GPU.
 */
import { lowestBitIndex } from "./bits.ts";
import { FIRST_CHILD, ORDER_COUNT } from "./orders.ts";

export const ALL_ORDERS_HALF = 0xffffff;

export function orderSetHas(low: number, high: number, order: number): boolean {
  return order < 24 ? ((low >> order) & 1) === 1 : ((high >> (order - 24)) & 1) === 1;
}

/** Smallest order in a non-empty set. */
export function lowestOrder(low: number, high: number): number {
  return low !== 0 ? lowestBitIndex(low) : 24 + lowestBitIndex(high);
}

export function addOrder(halves: { low: number; high: number }, order: number): void {
  if (order < 24) halves.low |= 1 << order;
  else halves.high |= 1 << (order - 24);
}

/**
 * Orders under which `octant` is the first present child of a node with `childMask`:
 * ORDERS_ENTERING_CHILD_LOW/HIGH[childMask * 8 + octant].
 *
 * These are exactly the orders for which the parent "inherits" its first leaf from that child.
 */
export const ORDERS_ENTERING_CHILD_LOW = new Uint32Array(256 * 8);
export const ORDERS_ENTERING_CHILD_HIGH = new Uint32Array(256 * 8);
for (let childMask = 1; childMask < 256; childMask++) {
  for (let order = 0; order < ORDER_COUNT; order++) {
    const index = childMask * 8 + FIRST_CHILD[childMask * ORDER_COUNT + order];
    if (order < 24) ORDERS_ENTERING_CHILD_LOW[index] |= 1 << order;
    else ORDERS_ENTERING_CHILD_HIGH[index] |= 1 << (order - 24);
  }
}
