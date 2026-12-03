/** All procedural scenes, by key. Each returns a fresh VoxelGrid. */
import type { VoxelGrid } from "../voxelGrid.ts";
import { cakes, spheres, tiles } from "./basic.ts";
import { mandelbulb, mengerSponge, sierpinski } from "./fractals.ts";
import { park } from "./park.ts";
import { terrain } from "./terrain.ts";

export const SCENES: Record<string, { label: string; make: () => VoxelGrid }> = {
  park: { label: "Park (256³)", make: park },
  terrain: { label: "Terrain (512³)", make: terrain },
  mandelbulb: { label: "Mandelbulb (256³)", make: mandelbulb },
  sierpinski: { label: "Sierpinski tetrahedron (512³)", make: sierpinski },
  menger: { label: "Menger sponge (128³)", make: mengerSponge },
  tiles: { label: "Two-sided tiles (128³)", make: tiles },
  spheres: { label: "Face-painted spheres (128³)", make: spheres },
  cakes: { label: "Layer cakes (128³)", make: cakes },
};
