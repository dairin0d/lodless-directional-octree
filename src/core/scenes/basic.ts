/**
 * Small synthetic scenes, each built to show one way averaged level-of-detail colors go wrong
 * where LODless colors don't.
 */
import { VoxelGrid, packAbgr } from "../voxelGrid.ts";

/** One color per face direction: FACE_COLORS[axis][0 = negative side, 1 = positive side]. */
export const FACE_COLORS: readonly (readonly [number, number])[] = [
  [packAbgr(0, 200, 255), packAbgr(255, 40, 40)], // −x cyan, +x red
  [packAbgr(40, 70, 255), packAbgr(255, 210, 0)], // −y blue, +y yellow
  [packAbgr(235, 40, 210), packAbgr(40, 210, 60)], // −z magenta, +z green
];

/**
 * Two-sided tiles: 2-voxel-thick plates, one color in front and the opposite color behind.
 * Columns: plate normal along x, y, z. Rows: tile edge 16, 8, 4, 2.
 * Averaging turns every tile grey; LODless colors keep the side that faces the viewer.
 */
export function tiles(): VoxelGrid {
  const grid = new VoxelGrid(128);
  const tileSizes = [16, 8, 4, 2];
  for (let normalAxis = 0; normalAxis < 3; normalAxis++) {
    const [axisU, axisV] = [(normalAxis + 1) % 3, (normalAxis + 2) % 3];
    tileSizes.forEach((tileSize, row) => {
      const cellOrigin = [normalAxis * 48, 48, row * 32];
      for (let offsetU = 0; offsetU < 32; offsetU += 2 * tileSize)
        for (let offsetV = 0; offsetV < 32; offsetV += 2 * tileSize)
          for (let i = 0; i < tileSize; i++)
            for (let j = 0; j < tileSize; j++)
              for (let side = 0; side < 2; side++) {
                const position = [0, 0, 0];
                position[normalAxis] = cellOrigin[normalAxis] + 16 + side;
                position[axisU] = cellOrigin[axisU] + offsetU + i;
                position[axisV] = cellOrigin[axisV] + offsetV + j;
                grid.set(position[0], position[1], position[2], FACE_COLORS[normalAxis][side]);
              }
    });
  }
  return grid;
}

/**
 * Solid spheres with a dark core; surface voxels take the color of their dominant normal.
 * Averaging lets the core darken distant spheres and mixes the face colors.
 */
export function spheres(): VoxelGrid {
  const grid = new VoxelGrid(128);
  const coreColor = packAbgr(22, 22, 26);
  const radii = [3, 5, 7, 9, 11, 13, 15, 17, 19];
  const columns = [21, 64, 107];
  radii.forEach((radius, index) => {
    const center = [columns[index % 3], 64 + (index % 2 ? 8 : -8), columns[Math.floor(index / 3)]];
    const inside = (x: number, y: number, z: number) =>
      (x + 0.5 - center[0]) ** 2 + (y + 0.5 - center[1]) ** 2 + (z + 0.5 - center[2]) ** 2 <= radius * radius;
    const low = center.map((coordinate) => Math.floor(coordinate - radius) - 1);
    for (let z = low[2]; z <= center[2] + radius + 1; z++)
      for (let y = low[1]; y <= center[1] + radius + 1; y++)
        for (let x = low[0]; x <= center[0] + radius + 1; x++) {
          if (!inside(x, y, z)) continue;
          const onSurface =
            !inside(x + 1, y, z) ||
            !inside(x - 1, y, z) ||
            !inside(x, y + 1, z) ||
            !inside(x, y - 1, z) ||
            !inside(x, y, z + 1) ||
            !inside(x, y, z - 1);
          if (!onSurface) {
            grid.set(x, y, z, coreColor);
            continue;
          }
          const normal = [x + 0.5 - center[0], y + 0.5 - center[1], z + 0.5 - center[2]];
          const axis = [0, 1, 2].reduce(
            (best, candidate) => (Math.abs(normal[candidate]) > Math.abs(normal[best]) ? candidate : best),
            0,
          );
          grid.set(x, y, z, FACE_COLORS[axis][normal[axis] > 0 ? 1 : 0]);
        }
  });
  return grid;
}

/**
 * Layer cakes: solid 32³ blocks of 1-voxel layers in two alternating colors, layered along x, y
 * and z. Seen across the layers the true image is one color (LODless gets it, averaging doesn't);
 * seen along them it is stripes, which one sample per pixel can't show (averaging looks closer).
 */
export function cakes(): VoxelGrid {
  const grid = new VoxelGrid(128);
  const [orange, teal] = [packAbgr(255, 140, 0), packAbgr(0, 150, 160)];
  for (let layerAxis = 0; layerAxis < 3; layerAxis++) {
    const originX = 8 + layerAxis * 40;
    for (let z = 0; z < 32; z++)
      for (let y = 0; y < 32; y++)
        for (let x = 0; x < 32; x++)
          grid.set(originX + x, 48 + y, 48 + z, [x, y, z][layerAxis] & 1 ? orange : teal);
  }
  return grid;
}
