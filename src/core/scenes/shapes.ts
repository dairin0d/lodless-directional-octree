/**
 * Drawing primitives for building scenes in a VoxelGrid. A color can be a fixed ABGR value or a
 * function of the voxel position (for texture and variation) that may return null to leave a gap.
 */
import type { VoxelGrid } from "../voxelGrid.ts";

export type Paint = number | ((x: number, y: number, z: number) => number | null);

function paintVoxel(grid: VoxelGrid, paint: Paint, x: number, y: number, z: number): void {
  const color = typeof paint === "number" ? paint : paint(x, y, z);
  if (color !== null) grid.set(x, y, z, color);
}

/** Fills the box [min, max) (max exclusive). */
export function fillBox(grid: VoxelGrid, min: number[], max: number[], paint: Paint): void {
  for (let z = Math.floor(min[2]); z < max[2]; z++)
    for (let y = Math.floor(min[1]); y < max[1]; y++)
      for (let x = Math.floor(min[0]); x < max[0]; x++) paintVoxel(grid, paint, x, y, z);
}

/**
 * A vertical cylinder (or ring, with innerRadius > 0) around (centerX, centerZ), rows y0 ≤ y < y1.
 * The radius may vary with height (a cone when it shrinks).
 */
export function fillCylinder(
  grid: VoxelGrid,
  centerX: number,
  centerZ: number,
  radius: number | ((y: number) => number),
  y0: number,
  y1: number,
  paint: Paint,
  innerRadius = 0,
): void {
  for (let y = y0; y < y1; y++) {
    const outer = typeof radius === "number" ? radius : radius(y);
    for (let z = Math.floor(centerZ - outer); z <= centerZ + outer; z++)
      for (let x = Math.floor(centerX - outer); x <= centerX + outer; x++) {
        const distance = Math.hypot(x + 0.5 - centerX, z + 0.5 - centerZ);
        if (distance <= outer && distance >= innerRadius) paintVoxel(grid, paint, x, y, z);
      }
  }
}

/** An ellipsoid; `keep` can reject voxels (to hollow it out or make it ragged). */
export function fillEllipsoid(
  grid: VoxelGrid,
  center: number[],
  radii: number[],
  paint: Paint,
  keep: (x: number, y: number, z: number, normalizedDistance: number) => boolean = () => true,
): void {
  for (let z = Math.floor(center[2] - radii[2]); z <= center[2] + radii[2]; z++)
    for (let y = Math.floor(center[1] - radii[1]); y <= center[1] + radii[1]; y++)
      for (let x = Math.floor(center[0] - radii[0]); x <= center[0] + radii[0]; x++) {
        const distance = Math.hypot(
          (x + 0.5 - center[0]) / radii[0],
          (y + 0.5 - center[1]) / radii[1],
          (z + 0.5 - center[2]) / radii[2],
        );
        if (distance <= 1 && keep(x, y, z, distance)) paintVoxel(grid, paint, x, y, z);
      }
}

/** Picks one of several colors per voxel, deterministically from its position (for texture). */
export function speckle(colors: number[], seed = 0): (x: number, y: number, z: number) => number {
  return (x, y, z) => {
    let hash = Math.imul((x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ seed, 0x9e3779b1);
    hash ^= hash >>> 15;
    return colors[(hash >>> 0) % colors.length];
  };
}
