/**
 * Fractals: shapes with detail at every scale, where level of detail matters most.
 *
 * - Sierpinski tetrahedron: aligned with the octree (each node keeps 4 of its 8 children), so all
 *   nodes of a level are identical and merging subtrees shrinks the structure to a handful of records.
 * - Menger sponge: built on powers of 3, so it doesn't line up with the octree; merging helps less.
 * - Mandelbulb: a power-8 Mandelbrot set in 3D; nothing repeats exactly.
 */
import { VoxelGrid, packAbgr } from "../voxelGrid.ts";
import { FACE_COLORS } from "./basic.ts";

/**
 * Voxels whose coordinates never share a set bit: at every level, a node keeps the child at its
 * origin and the three children one step along x, y or z. 512³, 4⁹ = 262,144 voxels. Each voxel is
 * colored by which of the four it is at the finest level, so a coarse node mixes four colors when
 * averaged, while an LODless node shows the one facing the viewer.
 */
export function sierpinski(): VoxelGrid {
  const size = 512;
  const grid = new VoxelGrid(size);
  const colors = [
    packAbgr(235, 235, 225),
    packAbgr(230, 60, 50),
    packAbgr(250, 200, 40),
    packAbgr(50, 110, 230),
  ];
  for (let z = 0; z < size; z++)
    for (let y = 0; y < size; y++) {
      if (y & z) continue;
      for (let x = 0; x < size; x++) {
        if (x & y || x & z) continue;
        const finest = (x & 1) | ((y & 1) << 1) | ((z & 1) << 2); // 0, 1, 2 or 4
        grid.set(x, y, z, colors[finest === 4 ? 3 : finest]);
      }
    }
  return grid;
}

/**
 * Menger sponge of level 4 (81³) in a 128³ grid: a cube is kept unless, at some base-3 digit, at
 * least two of its coordinates are in the middle third. Faces get FACE_COLORS by the direction they
 * face; voxels with no empty neighbour are dark.
 */
export function mengerSponge(): VoxelGrid {
  const grid = new VoxelGrid(128);
  const side = 81;
  const offset = [24, 8, 24];
  const solid = (x: number, y: number, z: number): boolean => {
    if (x < 0 || y < 0 || z < 0 || x >= side || y >= side || z >= side) return false;
    for (; x || y || z; x = Math.floor(x / 3), y = Math.floor(y / 3), z = Math.floor(z / 3)) {
      if (Number(x % 3 === 1) + Number(y % 3 === 1) + Number(z % 3 === 1) >= 2) return false;
    }
    return true;
  };
  const dark = packAbgr(25, 22, 30);
  for (let z = 0; z < side; z++)
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        if (!solid(x, y, z)) continue;
        // The first open face, checked top, bottom, then sides, decides the color.
        const faces: [number, number, number, number, number][] = [
          [0, 1, 0, 1, 1],
          [0, -1, 0, 1, 0],
          [1, 0, 0, 0, 1],
          [-1, 0, 0, 0, 0],
          [0, 0, 1, 2, 1],
          [0, 0, -1, 2, 0],
        ];
        const open = faces.find(([dx, dy, dz]) => !solid(x + dx, y + dy, z + dz));
        grid.set(offset[0] + x, offset[1] + y, offset[2] + z, open ? FACE_COLORS[open[3]][open[4]] : dark);
      }
  return grid;
}

/**
 * Power-8 Mandelbulb, 256³: surface voxels only, colored by distance from the center. The polar
 * axis is Y, so the bulb stands upright.
 *
 * Testing every voxel would take long, so the inside/outside test runs on a coarse lattice (every
 * 4th voxel) first; only 4³ cells whose corners disagree are tested voxel by voxel. Features thinner
 * than a cell can be missed, which only removes a few specks.
 */
export function mandelbulb(): VoxelGrid {
  const size = 256;
  const extent = 1.2; // the bulb fits in [−1.2, 1.2]³
  const toWorld = (index: number) => ((index + 0.5) / size) * 2 * extent - extent;
  const iterations = 10;

  /** Orbit trap in [0, 1) for points inside, or −1 for points that escape. */
  const sample = (px: number, py: number, pz: number): number => {
    let [x, y, z] = [px, py, pz];
    let trap = Infinity;
    for (let step = 0; step < iterations; step++) {
      const radius = Math.hypot(x, y, z);
      if (radius > 2) return -1;
      trap = Math.min(trap, radius);
      const theta = Math.acos(radius > 0 ? y / radius : 0) * 8;
      const phi = Math.atan2(z, x) * 8;
      const scaled = radius ** 8;
      x = scaled * Math.sin(theta) * Math.cos(phi) + px;
      y = scaled * Math.cos(theta) + py;
      z = scaled * Math.sin(theta) * Math.sin(phi) + pz;
    }
    return Math.min(0.999, trap);
  };

  const inside = new Uint8Array(size * size * size);
  const index = (x: number, y: number, z: number) => x + size * (y + size * z);
  const step = 4;
  const lattice = size / step + 1;
  const latticeInside = new Uint8Array(lattice ** 3);
  for (let cellZ = 0; cellZ < lattice; cellZ++)
    for (let cellY = 0; cellY < lattice; cellY++)
      for (let cellX = 0; cellX < lattice; cellX++) {
        const [x, y, z] = [cellX, cellY, cellZ].map((cell) => toWorld(Math.min(size - 1, cell * step)));
        latticeInside[cellX + lattice * (cellY + lattice * cellZ)] = sample(x, y, z) >= 0 ? 1 : 0;
      }
  for (let cellZ = 0; cellZ < size / step; cellZ++)
    for (let cellY = 0; cellY < size / step; cellY++)
      for (let cellX = 0; cellX < size / step; cellX++) {
        let corners = 0;
        for (let corner = 0; corner < 8; corner++) {
          corners +=
            latticeInside[
              cellX +
                (corner & 1) +
                lattice * (cellY + ((corner >> 1) & 1) + lattice * (cellZ + ((corner >> 2) & 1)))
            ];
        }
        for (let z = cellZ * step; z < (cellZ + 1) * step; z++)
          for (let y = cellY * step; y < (cellY + 1) * step; y++)
            for (let x = cellX * step; x < (cellX + 1) * step; x++) {
              inside[index(x, y, z)] =
                corners === 0
                  ? 0
                  : corners === 8
                    ? 1
                    : sample(toWorld(x), toWorld(y), toWorld(z)) >= 0
                      ? 1
                      : 0;
            }
      }

  const grid = new VoxelGrid(size);
  const isInside = (x: number, y: number, z: number) =>
    x >= 0 && y >= 0 && z >= 0 && x < size && y < size && z < size && inside[index(x, y, z)] === 1;
  // Color by distance from the center (deep crevices dark blue, the outer surface warm), with the
  // orbit trap adding a little variation in brightness.
  const stops = [
    [20, 30, 90],
    [20, 150, 160],
    [240, 200, 70],
    [210, 70, 40],
  ];
  const colorFor = (x: number, y: number, z: number) => {
    const radius = Math.hypot(toWorld(x), toWorld(y), toWorld(z));
    const position = Math.max(
      0,
      Math.min(stops.length - 1.001, ((radius - 0.45) / 0.7) * (stops.length - 1)),
    );
    const lower = Math.floor(position);
    const blend = position - lower;
    const brightness = 0.8 + 0.2 * Math.max(0, sample(toWorld(x), toWorld(y), toWorld(z)));
    const [red, green, blue] = [0, 1, 2].map((channel) =>
      Math.round((stops[lower][channel] * (1 - blend) + stops[lower + 1][channel] * blend) * brightness),
    );
    return packAbgr(red, green, blue);
  };
  for (let z = 0; z < size; z++)
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        if (!isInside(x, y, z)) continue;
        const exposed =
          !isInside(x + 1, y, z) ||
          !isInside(x - 1, y, z) ||
          !isInside(x, y + 1, z) ||
          !isInside(x, y - 1, z) ||
          !isInside(x, y, z + 1) ||
          !isInside(x, y, z - 1);
        if (exposed) grid.set(x, y, z, colorFor(x, y, z));
      }
  return grid;
}
