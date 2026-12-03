/**
 * Reference definitions of the LODless concepts, written for clarity rather than speed, and for
 * any number of dimensions: 2 gives quadtrees (4 corners × 2 axis priorities = 8 orders), 3 gives
 * octrees (8 × 6 = 48 orders, numbered exactly as in orders.ts).
 *
 * The tests check the compact format against these definitions, and the 2D explainer draws them.
 */

/** A tree node: either a leaf (with an id) or an inner node with one slot per child (null = empty). */
export type ReferenceNode = { leafId: number } | { children: (ReferenceNode | null)[] };

export const isLeaf = (node: ReferenceNode): node is { leafId: number } => "leafId" in node;

export class OrderSystem {
  readonly childCount: number;
  /** All axis priorities (permutations of the axes, slowest-varying first), in lexicographic order. */
  readonly axisPriorities: number[][];
  readonly orderCount: number;

  constructor(readonly dimension: number) {
    this.childCount = 1 << dimension;
    this.axisPriorities = permutations([...Array(dimension).keys()]);
    this.orderCount = this.childCount * this.axisPriorities.length;
  }

  nearestCorner(order: number): number {
    return Math.floor(order / this.axisPriorities.length);
  }

  axisPriority(order: number): number[] {
    return this.axisPriorities[order % this.axisPriorities.length];
  }

  /**
   * Children in visiting order: start at the nearest corner, flip the fastest axis most often
   * and the slowest axis least often (like digits of a counter).
   */
  childVisitOrder(order: number): number[] {
    const priority = this.axisPriority(order);
    const visit: number[] = [];
    for (let step = 0; step < this.childCount; step++) {
      let flips = 0;
      priority.forEach((axis, rank) => {
        const stepBit = (step >> (this.dimension - 1 - rank)) & 1;
        flips |= stepBit << axis;
      });
      visit.push(this.nearestCorner(order) ^ flips);
    }
    return visit;
  }

  /** Nearest corner from the signs; the most head-on axis varies slowest (ties: lower axis first). */
  orderForViewDirection(towardViewer: number[]): number {
    let corner = 0;
    towardViewer.forEach((component, axis) => (corner |= (component > 0 ? 1 : 0) << axis));
    const axesByMagnitude = [...towardViewer.keys()].sort(
      (first, second) => Math.abs(towardViewer[second]) - Math.abs(towardViewer[first]) || first - second,
    );
    const priorityIndex = this.axisPriorities.findIndex((priority) =>
      priority.every((axis, rank) => axis === axesByMagnitude[rank]),
    );
    return corner * this.axisPriorities.length + priorityIndex;
  }
}

function permutations(items: number[]): number[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}

/** The first leaf met by a front-to-back traversal of `node` in `order`. */
export function firstLeaf(system: OrderSystem, node: ReferenceNode, order: number): number {
  if (isLeaf(node)) return node.leafId;
  for (const octant of system.childVisitOrder(order)) {
    const child = node.children[octant];
    if (child) return firstLeaf(system, child, order);
  }
  throw new Error("inner node without children");
}

/** Classes of orders that reach the same first leaf; classes numbered by first appearance. */
export function partitionOf(
  system: OrderSystem,
  node: ReferenceNode,
): { classOfOrder: number[]; classLeaves: number[] } {
  const classLeaves: number[] = [];
  const classOfOrder: number[] = [];
  for (let order = 0; order < system.orderCount; order++) {
    const leaf = firstLeaf(system, node, order);
    let classIndex = classLeaves.indexOf(leaf);
    if (classIndex < 0) classIndex = classLeaves.push(leaf) - 1;
    classOfOrder.push(classIndex);
  }
  return { classOfOrder, classLeaves };
}

/** Calls `visit` for every node with its depth and integer position (in units of leaves). */
export function forEachNode(
  system: OrderSystem,
  root: ReferenceNode,
  maxDepth: number,
  visit: (node: ReferenceNode, depth: number, position: number[]) => void,
): void {
  const walk = (node: ReferenceNode, depth: number, position: number[]): void => {
    visit(node, depth, position);
    if (isLeaf(node)) return;
    const half = 1 << (maxDepth - depth - 1);
    node.children.forEach((child, octant) => {
      if (!child) return;
      walk(
        child,
        depth + 1,
        position.map((coordinate, axis) => coordinate + ((octant >> axis) & 1) * half),
      );
    });
  };
  walk(root, 0, new Array(system.dimension).fill(0));
}

/**
 * Storage depth of each leaf: the shallowest depth at which it is the first leaf of some node
 * for some order. In the LODless format, that is where the leaf's data is stored, and a prefix
 * of leaves sorted by storage depth contains every leaf needed to show nodes of that depth.
 */
export function storageDepths(
  system: OrderSystem,
  root: ReferenceNode,
  maxDepth: number,
): Map<number, number> {
  const depthOfLeaf = new Map<number, number>();
  forEachNode(system, root, maxDepth, (node, depth) => {
    for (let order = 0; order < system.orderCount; order++) {
      const leaf = firstLeaf(system, node, order);
      if (!depthOfLeaf.has(leaf) || depthOfLeaf.get(leaf)! > depth) depthOfLeaf.set(leaf, depth);
    }
  });
  return depthOfLeaf;
}

/** The first non-empty child an order visits (the child a node inherits its first leaf from). */
export function firstChildIndex(
  system: OrderSystem,
  node: { children: (ReferenceNode | null)[] },
  order: number,
): number {
  return system.childVisitOrder(order).find((octant) => node.children[octant] !== null)!;
}

/** One step of resolving a node's first leaf by walking up (see decoder.ts: Cursor.resolve). */
export interface ChainStep {
  depth: number;
  /** Octants from the root to this node. */
  path: number[];
  order: number;
  /** The orders of this node reaching the same leaf (the class). */
  classOrders: number[];
  leaf: number;
  /** Some order of the class enters this node first at its parent: the walk continues upward. */
  inherited: boolean;
}

/**
 * The walk from the node at `path` up to where its first leaf (for `order`) is stored. At each
 * node, the class is the set of orders reaching the same leaf; if one of them also enters this
 * node first at the parent, the parent shows the same leaf, and the walk goes up with that order.
 */
export function resolveChain(
  system: OrderSystem,
  root: ReferenceNode,
  path: number[],
  order: number,
): ChainStep[] {
  const nodes: ReferenceNode[] = [root];
  for (const octant of path) {
    const parent = nodes[nodes.length - 1];
    if (isLeaf(parent) || !parent.children[octant]) throw new Error("path leaves the tree");
    nodes.push(parent.children[octant]!);
  }
  const steps: ChainStep[] = [];
  for (let depth = path.length; ; depth--) {
    const node = nodes[depth];
    const leaf = firstLeaf(system, node, order);
    const classOrders = [...Array(system.orderCount).keys()].filter(
      (other) => firstLeaf(system, node, other) === leaf,
    );
    const parent = depth > 0 ? (nodes[depth - 1] as { children: (ReferenceNode | null)[] }) : null;
    const continuing = parent
      ? classOrders.filter((other) => firstChildIndex(system, parent, other) === path[depth - 1])
      : [];
    steps.push({
      depth,
      path: path.slice(0, depth),
      order,
      classOrders,
      leaf,
      inherited: continuing.length > 0,
    });
    if (!continuing.length) return steps;
    if (!continuing.includes(order)) order = continuing[0];
  }
}

/** Where a leaf sits in the voxel stream: its index, the depth it is stored at and the node that stores it. */
export interface StreamEntry {
  leaf: number;
  storageDepth: number;
  /** Octants from the root to the node whose segment holds the voxel (empty for root classes). */
  ownerPath: number[];
}

/**
 * The order in which the LODless format stores the leaves (format.ts):
 *   [the root's classes]  segment(root),
 *   segment(node) = [each child's new classes, child by child]  segment(child 0)  segment(child 1) ...
 * Classes are numbered by first appearance here; the file numbers them by partition label, so the
 * order inside one block can differ, but blocks and their contents are the same.
 */
export function voxelStream(system: OrderSystem, root: ReferenceNode): StreamEntry[] {
  const stream: StreamEntry[] = partitionOf(system, root).classLeaves.map((leaf) => ({
    leaf,
    storageDepth: 0,
    ownerPath: [],
  }));
  const segment = (node: ReferenceNode, path: number[]): void => {
    if (isLeaf(node)) return;
    node.children.forEach((child, octant) => {
      if (!child) return;
      const { classOfOrder, classLeaves } = partitionOf(system, child);
      classLeaves.forEach((leaf, classIndex) => {
        const enteredFirst = classOfOrder.some(
          (label, order) => label === classIndex && firstChildIndex(system, node, order) === octant,
        );
        if (!enteredFirst) stream.push({ leaf, storageDepth: path.length + 1, ownerPath: path });
      });
    });
    node.children.forEach((child, octant) => child && segment(child, [...path, octant]));
  };
  segment(root, []);
  return stream;
}
