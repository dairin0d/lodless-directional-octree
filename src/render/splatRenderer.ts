/**
 * CPU octree splatting: a front-to-back walk that draws each node as its screen rectangle once it
 * is small enough (or a leaf), with the color its cursor gives for the node's view order.
 *
 * Front to back: a node's children are visited in the node's own view order (orders.ts). Under
 * perspective the order is chosen per node, from the direction between the node and the eye;
 * starting at the child nearest the eye is a valid front-to-back order for any viewpoint.
 *
 * Detail limit: with `limitByScreenSize`, a node stops the descent when its screen rectangle is at
 * most `maxNodePixels` across, so the cost follows the screen size of the model, not its depth.
 * Otherwise the descent stops at `maxDepth`.
 *
 * Occlusion culling: drawing front to back, the first write to a pixel is final, and a subtree
 * whose rectangle is already fully covered can be skipped. Without culling, a depth test is used.
 */
import { CHILD_VISIT_ORDER, orderForViewDirection } from "../core/orders.ts";
import { newScreenRect, type CameraFrame } from "./camera.ts";
import type { PixelBounds, SoftwareRasterizer } from "./softwareRasterizer.ts";
import type { TreeCursor } from "./treeCursors.ts";

export interface DetailSettings {
  limitByScreenSize: boolean;
  maxNodePixels: number;
  maxDepth: number;
}

export interface SplatStats {
  nodesVisited: number;
  splatsDrawn: number;
  subtreesCulled: number;
}

/** Which node ends up owning one pixel; used by the inspector. */
export interface PixelProbe {
  x: number;
  y: number;
  found: boolean;
  depth: number;
  order: number;
  /** Octants from the root down to the node (entry 0 unused). */
  path: number[];
  viewDepth: number;
}

export function newPixelProbe(x: number, y: number): PixelProbe {
  return { x, y, found: false, depth: 0, order: 0, path: [], viewDepth: Infinity };
}

export function renderSplats(
  cursor: TreeCursor,
  frame: CameraFrame,
  raster: SoftwareRasterizer,
  detail: DetailSettings,
  occlusionCulling: boolean,
  probe?: PixelProbe,
): SplatStats {
  const stats: SplatStats = { nodesVisited: 0, splatsDrawn: 0, subtreesCulled: 0 };
  const maxDepth = cursor.maxDepth;
  const rect = newScreenRect();
  const bounds: PixelBounds = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const towardViewer = [0, 0, 0];
  const path = new Int8Array(maxDepth + 1);
  const probePixel = probe ? probe.y * raster.width + probe.x : -1;

  const visit = (depth: number, x: number, y: number, z: number, size: number): void => {
    stats.nodesVisited++;
    if (!frame.cubeRect(x, y, z, size, rect)) return;

    const half = size / 2;
    frame.towardViewer(x + half, y + half, z + half, towardViewer);
    const order = orderForViewDirection(towardViewer);
    const footprint = Math.max(rect.right - rect.left, rect.bottom - rect.top);
    const isLeaf = depth === maxDepth;
    const stopHere =
      isLeaf || (detail.limitByScreenSize ? footprint <= detail.maxNodePixels : depth >= detail.maxDepth);

    // Off screen, or (with culling) hidden behind what is already drawn: nothing to do.
    const hasBounds = !rect.crossesNearPlane && raster.pixelBounds(rect, bounds);
    if (!rect.crossesNearPlane && !hasBounds) return;
    if (occlusionCulling && hasBounds && raster.isFullyCovered(bounds)) {
      stats.subtreesCulled++;
      return;
    }

    if (stopHere) {
      if (!hasBounds) return; // a node crossing the near plane can't be drawn as a rectangle
      const viewDepth = frame.viewDepth(x + half, y + half, z + half);
      const color = cursor.colorAbgr(depth, order);
      if (probe && insideBounds(bounds, probe.x, probe.y)) {
        const wins = occlusionCulling
          ? raster.depths[probePixel] === Infinity
          : viewDepth < raster.depths[probePixel];
        if (wins)
          Object.assign(probe, {
            found: true,
            depth,
            order,
            path: Array.from(path.subarray(0, depth + 1)),
            viewDepth,
          });
      }
      if (occlusionCulling) raster.fillUncovered(bounds, viewDepth, color);
      else raster.fillDepthTested(bounds, viewDepth, color);
      stats.splatsDrawn++;
      return;
    }

    const mask = cursor.childMask(depth);
    for (let step = 0; step < 8; step++) {
      const octant = CHILD_VISIT_ORDER[order * 8 + step];
      if (!((mask >> octant) & 1)) continue;
      cursor.descend(depth, octant);
      path[depth + 1] = octant;
      visit(
        depth + 1,
        x + (octant & 1) * half,
        y + ((octant >> 1) & 1) * half,
        z + ((octant >> 2) & 1) * half,
        half,
      );
    }
  };

  cursor.reset();
  visit(0, 0, 0, 0, 2 ** maxDepth);
  return stats;
}

const insideBounds = (bounds: PixelBounds, x: number, y: number) =>
  x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1;
