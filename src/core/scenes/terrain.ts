/**
 * Rolling terrain, 512³ (depth 9): a heightfield, filled down far enough that steep slopes have
 * no gaps. Each voxel is colored by what can see it:
 *   - the top of a column: grass, rock on steep slopes, snow on peaks;
 *   - exposed on a side (higher than a neighbouring column): soil under grass, otherwise rock;
 *   - hidden inside: dark, so averaged colors darken with distance while LODless ones don't.
 * Large enough that rendering without a screen-space detail limit gets slow.
 */
import { VoxelGrid, packAbgr } from "../voxelGrid.ts";

const GRASS = packAbgr(70, 150, 60);
const ROCK = packAbgr(120, 110, 100);
const SNOW = packAbgr(240, 240, 250);
const SOIL = packAbgr(115, 85, 55);
const BURIED = packAbgr(30, 25, 25);

export function terrain(): VoxelGrid {
  const size = 512;
  const grid = new VoxelGrid(size);
  const smoothHeight = (x: number, z: number) =>
    140 +
    70 * Math.sin(x * 0.009) * Math.cos(z * 0.011) +
    22 * Math.sin((x + 2 * z) * 0.017) +
    6 * Math.sin(x * 0.05 + Math.cos(z * 0.04) * 3);
  const heightAt = (x: number, z: number) => Math.floor(smoothHeight(x, z));
  const neighbours = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let z = 0; z < size; z++)
    for (let x = 0; x < size; x++) {
      const height = heightAt(x, z);
      const lowestNeighbour = Math.min(...neighbours.map(([dx, dz]) => heightAt(x + dx, z + dz)));
      const slope =
        Math.abs(smoothHeight(x + 1, z) - smoothHeight(x - 1, z)) +
        Math.abs(smoothHeight(x, z + 1) - smoothHeight(x, z - 1));
      const top = height > 215 ? SNOW : slope > 3.2 ? ROCK : GRASS;
      const side = top === GRASS ? SOIL : ROCK;
      // Down to one below the lowest neighbouring column, so no gap opens between columns.
      for (let y = Math.max(0, Math.min(height, lowestNeighbour) - 1); y <= height; y++) {
        grid.set(x, y, z, y === height ? top : y > lowestNeighbour ? side : BURIED);
      }
    }
  return grid;
}
