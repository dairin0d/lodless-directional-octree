/**
 * CPU ray casting through the tree: the reference for the GPU ray caster (same traversal rules),
 * and the inspector's way to find which node a ray-cast pixel shows.
 *
 * Each ray picks its own view order (from its direction), visits the children it crosses front to
 * back, and stops at the first node that is either a leaf or small enough on screen:
 *   perspective: size · pixelsPerUnit / entryDistance ≤ maxNodePixels
 *   orthographic: size · pixelsPerUnit ≤ maxNodePixels
 * Children along a ray are found from the ray's crossings of the node's three mid-planes: start in
 * the child containing the entry point, then flip one axis bit per crossing, in crossing order.
 */
import { orderForViewDirection } from "../core/orders.ts";
import type { CameraFrame } from "./camera.ts";
import type { DetailSettings } from "./splatRenderer.ts";
import type { TreeCursor } from "./treeCursors.ts";

export interface RayHit {
  hit: boolean;
  depth: number;
  order: number;
  /** Octants from the root down to the hit node (entry 0 unused). */
  path: number[];
  colorAbgr: number;
  nodesVisited: number;
}

export function castRay(
  cursor: TreeCursor,
  frame: CameraFrame,
  px: number,
  py: number,
  detail: DetailSettings,
): RayHit {
  const origin = [0, 0, 0];
  const direction = [0, 0, 0];
  frame.ray(px, py, origin, direction);
  for (let axis = 0; axis < 3; axis++) if (Math.abs(direction[axis]) < 1e-7) direction[axis] = 1e-7;
  const inverse = direction.map((component) => 1 / component);
  const order = orderForViewDirection(direction.map((component) => -component));
  const maxDepth = cursor.maxDepth;
  const path: number[] = [0];
  const result: RayHit = { hit: false, depth: 0, order, path, colorAbgr: 0, nodesVisited: 0 };

  /** Entry and exit distances of the ray through the cube [min, min + size]³ (entry clamped at 0). */
  const slab = (minX: number, minY: number, minZ: number, size: number): [number, number] => {
    let entry = 0;
    let exit = Infinity;
    const min = [minX, minY, minZ];
    for (let axis = 0; axis < 3; axis++) {
      const near = (min[axis] - origin[axis]) * inverse[axis];
      const far = (min[axis] + size - origin[axis]) * inverse[axis];
      entry = Math.max(entry, Math.min(near, far));
      exit = Math.min(exit, Math.max(near, far));
    }
    return [entry, exit];
  };

  const visit = (
    depth: number,
    x: number,
    y: number,
    z: number,
    size: number,
    entry: number,
    exit: number,
  ): boolean => {
    result.nodesVisited++;
    const pixels =
      frame.projection === "orthographic"
        ? size * frame.pixelsPerUnit
        : (size * frame.pixelsPerUnit) / Math.max(entry, 1e-6);
    const stopHere =
      depth === maxDepth ||
      (detail.limitByScreenSize ? pixels <= detail.maxNodePixels : depth >= detail.maxDepth);
    if (stopHere) {
      Object.assign(result, { hit: true, depth, colorAbgr: cursor.colorAbgr(depth, order) });
      return true;
    }
    const half = size / 2;
    const mid = [x + half, y + half, z + half];
    // Start in the child containing the entry point; then cross mid-planes in order of distance.
    let octant = 0;
    const crossings: [number, number][] = [];
    for (let axis = 0; axis < 3; axis++) {
      const crossing = (mid[axis] - origin[axis]) * inverse[axis];
      const pastMid = direction[axis] > 0 ? crossing <= entry : crossing > entry;
      if (pastMid) octant |= 1 << axis;
      if (crossing > entry && crossing < exit) crossings.push([crossing, axis]);
    }
    crossings.sort((first, second) => first[0] - second[0]);
    const mask = cursor.childMask(depth);
    for (let step = 0; step <= crossings.length; step++) {
      if (step > 0) octant ^= 1 << crossings[step - 1][1];
      if (!((mask >> octant) & 1)) continue;
      const childX = x + (octant & 1) * half;
      const childY = y + ((octant >> 1) & 1) * half;
      const childZ = z + ((octant >> 2) & 1) * half;
      const [childEntry, childExit] = slab(childX, childY, childZ, half);
      if (childEntry > childExit) continue;
      cursor.descend(depth, octant);
      path[depth + 1] = octant;
      path.length = depth + 2;
      if (visit(depth + 1, childX, childY, childZ, half, childEntry, childExit)) return true;
    }
    return false;
  };

  cursor.reset();
  const size = 2 ** maxDepth;
  const [entry, exit] = slab(0, 0, 0, size);
  if (entry <= exit) visit(0, 0, 0, 0, size, entry, exit);
  if (result.hit) result.path = path.slice(0, result.depth + 1);
  return result;
}

/** A whole image by CPU ray casting (rows top to bottom), for checking the GPU version. */
export function castImage(
  cursor: TreeCursor,
  frame: CameraFrame,
  detail: DetailSettings,
  backgroundAbgr: number,
): Uint32Array {
  const image = new Uint32Array(frame.width * frame.height);
  for (let py = 0; py < frame.height; py++)
    for (let px = 0; px < frame.width; px++) {
      const hit = castRay(cursor, frame, px, py, detail);
      image[py * frame.width + px] = hit.hit ? hit.colorAbgr : backgroundAbgr;
    }
  return image;
}
