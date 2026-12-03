/**
 * A park, 256³: lawn on a soil base, gravel paths, a fountain with water jets and splashes, a
 * gazebo, trees, bushes with flowers, lanterns and benches. Lots of small, thin, multi-colored
 * objects next to large flat areas, which is where level of detail shows its weaknesses.
 * Everything is procedural and deterministic (seeded).
 */
import { seededRandom } from "../random.ts";
import { VoxelGrid, packAbgr } from "../voxelGrid.ts";
import { fillBox, fillCylinder, fillEllipsoid, speckle } from "./shapes.ts";

const SIZE = 256;
const CENTER = 128;
/** The lawn's top layer; everything stands on y = GROUND + 1. */
const GROUND = 4;
const BASE = GROUND + 1;

const COLORS = {
  soil: packAbgr(95, 70, 45),
  grass: [packAbgr(80, 150, 60), packAbgr(70, 138, 52), packAbgr(92, 160, 66)],
  gravel: [packAbgr(196, 184, 160), packAbgr(178, 166, 142), packAbgr(205, 196, 176)],
  stone: [packAbgr(170, 170, 165), packAbgr(150, 150, 146)],
  water: [packAbgr(60, 130, 210), packAbgr(70, 145, 220)],
  spray: [packAbgr(190, 225, 250), packAbgr(240, 248, 255), packAbgr(150, 200, 240)],
  bark: [packAbgr(95, 65, 40), packAbgr(80, 55, 35)],
  leaves: [packAbgr(50, 120, 45), packAbgr(65, 140, 50), packAbgr(40, 100, 40)],
  autumn: [packAbgr(220, 120, 30), packAbgr(200, 70, 30), packAbgr(235, 170, 40)],
  flowers: [packAbgr(240, 110, 170), packAbgr(250, 220, 60), packAbgr(245, 245, 245)],
  iron: packAbgr(40, 42, 48),
  lamp: packAbgr(255, 215, 110),
  wood: [packAbgr(140, 95, 55), packAbgr(125, 85, 50)],
  white: packAbgr(235, 232, 225),
  roof: [packAbgr(170, 50, 40), packAbgr(140, 40, 35)],
  gold: packAbgr(230, 190, 60),
};

const distanceFromCenter = (x: number, z: number) => Math.hypot(x + 0.5 - CENTER, z + 0.5 - CENTER);
const GAZEBO = [205, 205];

function isPath(x: number, z: number): boolean {
  const distance = distanceFromCenter(x, z);
  const ring = distance >= 34 && distance <= 42;
  const spoke = distance >= 26 && (Math.abs(x + 0.5 - CENTER) <= 4 || Math.abs(z + 0.5 - CENTER) <= 4);
  const towardGazebo =
    x > CENTER &&
    z > CENTER &&
    Math.abs(x - z) <= 5 &&
    distance <= Math.hypot(GAZEBO[0] - CENTER, GAZEBO[1] - CENTER);
  return ring || spoke || towardGazebo;
}

export function park(): VoxelGrid {
  const grid = new VoxelGrid(SIZE);
  const random = seededRandom(2026);

  // Ground: soil below, lawn or gravel on top.
  fillBox(grid, [0, 0, 0], [SIZE, GROUND, SIZE], COLORS.soil);
  const grass = speckle(COLORS.grass, 1);
  const gravel = speckle(COLORS.gravel, 2);
  for (let z = 0; z < SIZE; z++)
    for (let x = 0; x < SIZE; x++)
      grid.set(x, GROUND, z, isPath(x, z) ? gravel(x, GROUND, z) : grass(x, GROUND, z));

  fountain(grid, random);
  gazebo(grid);
  for (const [x, z] of spokePositions([52, 80, 108], 7)) lantern(grid, x, z);
  for (const [x, z, alongX] of benchPositions()) bench(grid, x, z, alongX);
  const taken: number[][] = [];
  trees(grid, random, taken);
  bushes(grid, random, taken);
  return grid;
}

/** Positions beside the four straight paths at the given distances from the center. */
function spokePositions(distances: number[], sideOffset: number): [number, number][] {
  const positions: [number, number][] = [];
  for (const distance of distances)
    for (const sign of [-1, 1])
      for (const side of [-1, 1]) {
        positions.push([CENTER + sign * distance, CENTER + side * sideOffset]);
        positions.push([CENTER + side * sideOffset, CENTER + sign * distance]);
      }
  return positions;
}

function fountain(grid: VoxelGrid, random: () => number): void {
  const stone = speckle(COLORS.stone, 3);
  const water = speckle(COLORS.water, 4);
  const spray = speckle(COLORS.spray, 5);
  // Basin: floor, wall, water.
  fillCylinder(grid, CENTER, CENTER, 26, BASE, BASE + 1, stone);
  fillCylinder(grid, CENTER, CENTER, 26, BASE + 1, BASE + 5, stone, 23);
  fillCylinder(grid, CENTER, CENTER, 23, BASE + 1, BASE + 3, water);
  // Pedestal, upper bowl with water, and a finial.
  fillCylinder(grid, CENTER, CENTER, 4, BASE + 1, BASE + 20, stone);
  fillCylinder(grid, CENTER, CENTER, 10, BASE + 17, BASE + 18, stone);
  fillCylinder(grid, CENTER, CENTER, 10, BASE + 18, BASE + 20, stone, 8.5);
  fillCylinder(grid, CENTER, CENTER, 8.5, BASE + 18, BASE + 19, water);
  fillEllipsoid(grid, [CENTER, BASE + 22, CENTER], [2.5, 2.5, 2.5], stone);

  const droplet = (x: number, y: number, z: number) =>
    grid.set(Math.floor(x), Math.floor(y), Math.floor(z), spray(Math.floor(x), Math.floor(y), Math.floor(z)));
  // Arcs from the upper bowl's rim down into the basin.
  for (let jet = 0; jet < 16; jet++) {
    const angle = (jet / 16) * Math.PI * 2;
    for (let along = 0; along <= 1; along += 0.012) {
      if (random() < 0.25) continue;
      const radius = 9.5 + 11 * along + (random() - 0.5);
      const height = BASE + 20 + 7 * along - 24 * along * along + (random() - 0.5);
      droplet(CENTER + radius * Math.cos(angle), height, CENTER + radius * Math.sin(angle));
    }
  }
  // A central jet that rises and falls back like an umbrella.
  for (let along = 0; along <= 1; along += 0.02)
    droplet(CENTER + (random() - 0.5) * 1.5, BASE + 23 + 20 * along, CENTER + (random() - 0.5) * 1.5);
  for (let strand = 0; strand < 24; strand++) {
    const angle = (strand / 24) * Math.PI * 2 + random() * 0.2;
    for (let along = 0; along <= 1; along += 0.03) {
      if (random() < 0.3) continue;
      droplet(
        CENTER + 8 * along * Math.cos(angle),
        BASE + 43 - 22 * along * along,
        CENTER + 8 * along * Math.sin(angle),
      );
    }
  }
  // Splashes where the arcs land.
  for (let splash = 0; splash < 400; splash++) {
    const angle = random() * Math.PI * 2;
    const radius = 18 + random() * 5;
    droplet(
      CENTER + radius * Math.cos(angle),
      BASE + 3 + random() * random() * 5,
      CENTER + radius * Math.sin(angle),
    );
  }
}

function gazebo(grid: VoxelGrid): void {
  const [centerX, centerZ] = GAZEBO;
  const stone = speckle(COLORS.stone, 6);
  const wood = speckle(COLORS.wood, 7);
  fillCylinder(grid, centerX, centerZ, 20, BASE, BASE + 2, stone);
  // Eight columns, and a railing between them except on the side facing the fountain.
  for (let column = 0; column < 8; column++) {
    const angle = (column / 8) * Math.PI * 2 + Math.PI / 8;
    fillCylinder(
      grid,
      centerX + 16 * Math.cos(angle),
      centerZ + 16 * Math.sin(angle),
      1.6,
      BASE + 2,
      BASE + 28,
      COLORS.white,
    );
  }
  const entrance = Math.atan2(CENTER - centerZ, CENTER - centerX);
  fillCylinder(
    grid,
    centerX,
    centerZ,
    16.5,
    BASE + 7,
    BASE + 9,
    (x, y, z) => {
      const angle = Math.atan2(z + 0.5 - centerZ, x + 0.5 - centerX);
      const offEntrance =
        Math.abs(Math.atan2(Math.sin(angle - entrance), Math.cos(angle - entrance))) > Math.PI / 8;
      return offEntrance ? wood(x, y, z) : null;
    },
    15,
  );
  // Roof: a cone with striped tiles, and a golden finial.
  const roof = (_x: number, y: number) => (y % 3 === 0 ? COLORS.roof[1] : COLORS.roof[0]);
  fillCylinder(grid, centerX, centerZ, (y) => 23 * (1 - (y - (BASE + 28)) / 20), BASE + 28, BASE + 48, roof);
  fillEllipsoid(grid, [centerX, BASE + 49, centerZ], [2, 3, 2], COLORS.gold);
}

function lantern(grid: VoxelGrid, x: number, z: number): void {
  fillBox(grid, [x - 1, BASE, z - 1], [x + 1, BASE + 20, z + 1], COLORS.iron);
  fillBox(grid, [x - 2, BASE + 20, z - 2], [x + 2, BASE + 25, z + 2], (px, py, pz) => {
    const corner = (px === x - 2 || px === x + 1) && (pz === z - 2 || pz === z + 1);
    return corner || py === BASE + 20 ? COLORS.iron : COLORS.lamp;
  });
  fillBox(grid, [x - 3, BASE + 25, z - 3], [x + 3, BASE + 26, z + 3], COLORS.iron);
  fillBox(grid, [x - 1, BASE + 26, z - 1], [x + 1, BASE + 28, z + 1], COLORS.iron);
}

/** Benches beside each straight path, facing it: [x, z, runs along x]. */
function benchPositions(): [number, number, boolean][] {
  const positions: [number, number, boolean][] = [];
  for (const sign of [-1, 1])
    for (const side of [-1, 1]) {
      positions.push([CENTER + sign * 66, CENTER + side * 10, true]); // beside the x path, runs along x
      positions.push([CENTER + side * 10, CENTER + sign * 66, false]);
    }
  return positions;
}

function bench(grid: VoxelGrid, centerX: number, centerZ: number, alongX: boolean): void {
  const wood = speckle(COLORS.wood, 8);
  // Local frame: `along` the bench (−6..6) and `across` it (0 = path side .. 4 = back).
  const awayFromPath = alongX ? Math.sign(centerZ - CENTER) : Math.sign(centerX - CENTER);
  const place = (along: number, across: number, y: number, color: number) => {
    const [x, z] = alongX
      ? [centerX + along, centerZ + awayFromPath * across]
      : [centerX + awayFromPath * across, centerZ + along];
    grid.set(x, y, z, color);
  };
  for (let along = -6; along < 6; along++) {
    for (let across = 0; across < 4; across++)
      if (across !== 2) place(along, across, BASE + 4, wood(along, across, 0)); // seat slats with a gap
    for (let y = BASE + 5; y < BASE + 9; y++) if (y !== BASE + 7) place(along, 4, y, wood(along, y, 1)); // backrest
  }
  for (const along of [-6, 5])
    for (const across of [0, 3]) for (let y = BASE; y < BASE + 4; y++) place(along, across, y, COLORS.iron);
  for (const along of [-6, 5]) for (let y = BASE; y < BASE + 9; y++) place(along, 4, y, COLORS.iron);
}

/** Places objects at random lawn spots that keep clear of paths, the fountain, the gazebo and each other. */
function scatter(random: () => number, count: number, clearance: number, taken: number[][]): number[][] {
  const spots: number[][] = [];
  for (let attempt = 0; attempt < count * 200 && spots.length < count; attempt++) {
    const [x, z] = [12 + random() * (SIZE - 24), 12 + random() * (SIZE - 24)];
    let clear = distanceFromCenter(x, z) > 48 && Math.hypot(x - GAZEBO[0], z - GAZEBO[1]) > 30;
    for (let dz = -clearance / 2; clear && dz <= clearance / 2; dz += 2)
      for (let dx = -clearance / 2; clear && dx <= clearance / 2; dx += 2)
        if (isPath(Math.floor(x + dx), Math.floor(z + dz))) clear = false;
    for (const [otherX, otherZ, otherClearance] of taken)
      if (Math.hypot(x - otherX, z - otherZ) < (clearance + otherClearance) / 2) clear = false;
    if (!clear) continue;
    spots.push([x, z, clearance]);
    taken.push([x, z, clearance]);
  }
  return spots;
}

function trees(grid: VoxelGrid, random: () => number, taken: number[][]): void {
  for (const [index, [x, z]] of scatter(random, 13, 30, taken).entries()) {
    const height = 16 + Math.floor(random() * 14);
    const trunkRadius = 1.6 + random() * 1.2;
    fillCylinder(grid, x, z, trunkRadius, BASE, BASE + height + 4, speckle(COLORS.bark, 9 + index));
    const foliage = speckle(index % 5 === 3 ? COLORS.autumn : COLORS.leaves, 20 + index);
    const crownY = BASE + height + 4;
    for (let blob = 0; blob < 6; blob++) {
      const radius = 6 + random() * 6;
      const center = [x + (random() - 0.5) * 12, crownY + (random() - 0.3) * 8, z + (random() - 0.5) * 12];
      // A ragged shell: hollow inside, with a few gaps.
      fillEllipsoid(
        grid,
        center,
        [radius, radius * 0.8, radius],
        foliage,
        (px, py, pz, distance) => distance > 0.65 && (px * 7 + py * 13 + pz * 29) % 11 !== 0,
      );
    }
  }
}

function bushes(grid: VoxelGrid, random: () => number, taken: number[][]): void {
  for (const [index, [x, z]] of scatter(random, 36, 12, taken).entries()) {
    const leaves = speckle(COLORS.leaves, 50 + index);
    const flowers = COLORS.flowers[index % COLORS.flowers.length];
    const radii = [4 + random() * 3, 2.5 + random() * 2, 4 + random() * 3];
    fillEllipsoid(
      grid,
      [x, BASE + radii[1] * 0.6, z],
      radii,
      (px, py, pz) => ((px * 31 + py * 17 + pz * 7) % 13 === 0 ? flowers : leaves(px, py, pz)),
      (_px, py, _pz, distance) => py >= BASE && distance > 0.55,
    );
  }
}
