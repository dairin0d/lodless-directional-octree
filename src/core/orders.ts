/**
 * The 48 front-to-back traversal orders of an octree.
 *
 * Under an orthographic view, a valid front-to-back order of a node's 8 children starts at the
 * child nearest to the viewer (the "nearest corner", one of 8) and then walks the cube with one
 * axis varying slowest, another in the middle and the third fastest (one of 3! = 6 "axis
 * priorities"). That gives 8 × 6 = 48 orders, and the same order is used at every level.
 *
 *   order = nearestCorner * 6 + axisPriorityIndex          (0 .. 47)
 *
 * Octants (child indices) are `xBit | yBit << 1 | zBit << 2`, Y up.
 *
 * The whole LODless idea rests on this: a node that covers at most a pixel shows the FIRST leaf
 * met in the view's order, and there are only 48 possible orders, so each node has at most 48
 * possible "first leaves".
 */

export const ORDER_COUNT = 48;
export const AXIS_NAMES = "xyz";

/** The 6 axis priorities, slowest-varying axis first. Index = order % 6. */
export const AXIS_PRIORITIES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

export const nearestCornerOf = (order: number): number => Math.floor(order / 6);
export const axisPriorityOf = (order: number): readonly [number, number, number] =>
  AXIS_PRIORITIES[order % 6];

/**
 * CHILD_VISIT_ORDER[order * 8 + step] = the octant visited at `step` (0..7) by `order`.
 *
 * Step bits are read as (slowest, middle, fastest) axis flips away from the nearest corner,
 * so step 0 is the nearest corner itself and step 7 the opposite corner.
 */
export const CHILD_VISIT_ORDER = new Uint8Array(ORDER_COUNT * 8);
for (let order = 0; order < ORDER_COUNT; order++) {
  const [slowest, middle, fastest] = axisPriorityOf(order);
  for (let step = 0; step < 8; step++) {
    const flips = (((step >> 2) & 1) << slowest) | (((step >> 1) & 1) << middle) | ((step & 1) << fastest);
    CHILD_VISIT_ORDER[order * 8 + step] = nearestCornerOf(order) ^ flips;
  }
}

/** FIRST_CHILD[childMask * 48 + order] = first present octant visited by `order` (255 if none). */
export const FIRST_CHILD = new Uint8Array(256 * ORDER_COUNT).fill(255);
for (let childMask = 1; childMask < 256; childMask++) {
  for (let order = 0; order < ORDER_COUNT; order++) {
    for (let step = 0; step < 8; step++) {
      const octant = CHILD_VISIT_ORDER[order * 8 + step];
      if ((childMask >> octant) & 1) {
        FIRST_CHILD[childMask * ORDER_COUNT + order] = octant;
        break;
      }
    }
  }
}

export const firstChild = (childMask: number, order: number): number =>
  FIRST_CHILD[childMask * ORDER_COUNT + order];

/**
 * The order to use for a view. `towardViewer` points from the scene to the camera
 * (for perspective: from the node's center to the eye).
 * Nearest corner = the signs of the direction; axis priority = axes sorted by |component|,
 * the most head-on axis varying slowest. Ties keep the lower axis first.
 */
export function orderForViewDirection(towardViewer: ArrayLike<number>): number {
  const nearestCorner =
    (towardViewer[0] > 0 ? 1 : 0) | (towardViewer[1] > 0 ? 2 : 0) | (towardViewer[2] > 0 ? 4 : 0);
  const [ax, ay, az] = [Math.abs(towardViewer[0]), Math.abs(towardViewer[1]), Math.abs(towardViewer[2])];
  let priority: number;
  if (ax >= ay && ax >= az) priority = ay >= az ? 0 : 1;
  else if (ay >= az) priority = ax >= az ? 2 : 3;
  else priority = ax >= ay ? 4 : 5;
  return nearestCorner * 6 + priority;
}

/** Human-readable order name, e.g. "#13: nearest −x+y−z, slowest y, then x, then z". */
export function describeOrder(order: number): string {
  const corner = nearestCornerOf(order);
  const signs = [0, 1, 2].map((axis) => ((corner >> axis) & 1 ? "+" : "−") + AXIS_NAMES[axis]).join("");
  const axes = axisPriorityOf(order).map((axis) => AXIS_NAMES[axis]);
  return `#${order}: nearest ${signs}, slowest ${axes[0]}, then ${axes[1]}, then ${axes[2]}`;
}
