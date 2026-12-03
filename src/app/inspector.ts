/**
 * "Why does this pixel have this color?" Given the node a pixel shows (from a splat probe or a
 * ray), replays the path in a fresh decoder and explains each step of resolving its voxel.
 */
import { Cursor, type LdoModel } from "../core/decoder.ts";
import type { Octree } from "../core/octree.ts";
import { FIRST_CHILD, ORDER_COUNT, describeOrder } from "../core/orders.ts";

export interface InspectedNode {
  depth: number;
  order: number;
  /** Octants from the root (entry 0 unused). */
  path: number[];
}

const rgb = (abgr: number) => `rgb(${abgr & 255}, ${(abgr >> 8) & 255}, ${(abgr >> 16) & 255})`;
const swatch = (abgr: number) => `<span class="swatch" style="background:${rgb(abgr)}"></span>${rgb(abgr)}`;

export function explainNode(
  model: LdoModel,
  octree: Octree,
  node: InspectedNode,
  shownWithLdo: boolean,
  channel: number,
): string {
  const { depth, order, path } = node;
  const size = 2 ** (model.maxDepth - depth);

  // Replay the path in both trees.
  const cursor = new Cursor(model);
  let octreeNode = 0;
  const corner = [0, 0, 0];
  for (let level = 1; level <= depth; level++) {
    const octant = path[level];
    cursor.descend(level - 1, octant);
    octreeNode = octree.child(octreeNode, octant);
    const half = 2 ** (model.maxDepth - level);
    for (let axis = 0; axis < 3; axis++) corner[axis] += ((octant >> axis) & 1) * half;
  }

  // The first leaf by definition: follow the order's first child down the input octree.
  let leaf = octreeNode;
  const leafPosition = [...corner];
  for (let level = depth; level < model.maxDepth; level++) {
    const octant = FIRST_CHILD[octree.childMask[leaf] * ORDER_COUNT + order];
    const half = 2 ** (model.maxDepth - level - 1);
    for (let axis = 0; axis < 3; axis++) leafPosition[axis] += ((octant >> axis) & 1) * half;
    leaf = octree.child(leaf, octant);
  }

  const trace = cursor.trace(depth, order);
  const partition = cursor.partition(depth);
  const classSizes = Array.from(
    { length: partition.classCount },
    (_, classIndex) => partition.classOfOrder.filter((label) => label === classIndex).length,
  );

  const lines: string[] = [];
  lines.push(
    `<b>Node</b> at depth ${depth} of ${model.maxDepth}: ${size}³ voxels at (${corner.join(", ")}).`,
  );
  lines.push(`Path from the root: ${path.slice(1, depth + 1).join(" → ") || "(the root)"}.`);
  lines.push(`<b>View order</b> ${describeOrder(order)}.`);
  lines.push(
    `Its first leaf in this order is the voxel at (${leafPosition.join(", ")}), color ${swatch(octree.colorAbgr[leaf])}. ` +
      `The averaged color of the node is ${swatch(octree.colorAbgr[octreeNode])}; this pixel shows the ${shownWithLdo ? "LDO" : "averaged"} color.`,
  );
  lines.push(
    `<b>Partition</b>: the 48 orders fall into ${partition.classCount} class${partition.classCount === 1 ? "" : "es"} here (sizes ${classSizes.join(", ")}).`,
  );

  lines.push("<b>Finding the stored voxel</b> (walking up while the leaf is also the parent's first leaf):");
  const steps = trace.steps.map((step, index) => {
    const previous = trace.steps[index - 1];
    const switched =
      previous && previous.order !== step.order
        ? ` (switching to order #${step.order}, which also leads here)`
        : "";
    const where = step.depth === depth ? "this node" : `its ancestor at depth ${step.depth}`;
    if (step.depth === 0 && !step.inherited)
      return `depth 0, the root: class ${step.classIndex} of ${step.classCount}${switched}. Root classes are stored first, so this is voxel #${step.classIndex}.`;
    return step.inherited
      ? `depth ${step.depth} (${where}): order #${step.order} is in class ${step.classIndex} of ${step.classCount}${switched}; some of its orders enter this node first at the parent, so the parent shows the same leaf: go up.`
      : `depth ${step.depth} (${where}): class ${step.classIndex} of ${step.classCount}${switched}; none of its orders enter this node first at the parent, so the leaf's chain ends here and it is stored in the parent's segment.`;
  });
  lines.push(`<ol>${steps.map((step) => `<li>${step}</li>`).join("")}</ol>`);
  if (trace.segmentStart !== undefined) {
    lines.push(
      `Voxel #${trace.voxel} = parent's segment start ${trace.segmentStart} + ${trace.earlierSiblingsNewCount} new voxel${trace.earlierSiblingsNewCount === 1 ? "" : "s"} of earlier siblings + rank ${trace.rankAmongNew} among this node's new classes.`,
    );
  }
  lines.push(
    `<b>Storage depth</b> ${trace.storageDepth}: this voxel is in the sorted point cloud's prefix for every level ≥ ${trace.storageDepth}. ` +
      `${model.header.channels.map((info, index) => `${info.name}: ${index === channel ? swatch(model.voxelColorAbgr(index, trace.voxel)) : rgb(model.voxelColorAbgr(index, trace.voxel))}`).join("; ")}.`,
  );
  return lines.map((line) => (line.startsWith("<ol>") ? line : `<p>${line}</p>`)).join("");
}
