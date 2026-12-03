/**
 * Minimal MagicaVoxel .vox reader: the first model's voxels and the palette.
 *
 * File layout: "VOX " + u32 version, then chunks of (4-byte id, u32 content size, u32 children
 * size, content, children). The MAIN chunk's children include SIZE (x, y, z), XYZI (count, then
 * x, y, z, colorIndex bytes per voxel) and RGBA (256 palette entries; entry i is color index i+1).
 * Scene-graph chunks (nTRN, nGRP, nSHP...) are skipped, so only the first model is loaded.
 *
 * MagicaVoxel is Z-up; we are Y-up, so (x, y, z) becomes (x, z, sizeY − 1 − y), which keeps the
 * model's handedness.
 */
import { VoxelGrid, packAbgr } from "./voxelGrid.ts";

export function parseVox(bytes: Uint8Array): { grid: VoxelGrid; modelCount: number; hadPalette: boolean } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readId = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 20 || readId(0) !== "VOX ") throw new Error("not a MagicaVoxel .vox file");

  const sizes: [number, number, number][] = [];
  const voxelLists: Uint8Array[] = [];
  let palette: Uint32Array | null = null;
  // Chunks are nested only under MAIN, so a flat scan over MAIN's children is enough.
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const id = readId(offset);
    const contentSize = view.getUint32(offset + 4, true);
    const content = offset + 12;
    if (id === "MAIN") {
      offset = content + contentSize; // step into the children
      continue;
    }
    if (id === "SIZE")
      sizes.push([
        view.getUint32(content, true),
        view.getUint32(content + 4, true),
        view.getUint32(content + 8, true),
      ]);
    if (id === "XYZI") {
      const count = view.getUint32(content, true);
      voxelLists.push(bytes.subarray(content + 4, content + 4 + count * 4));
    }
    if (id === "RGBA") {
      palette = new Uint32Array(257);
      for (let index = 0; index < 255; index++) {
        const entry = content + index * 4;
        palette[index + 1] = packAbgr(bytes[entry], bytes[entry + 1], bytes[entry + 2]);
      }
    }
    offset = content + contentSize + view.getUint32(offset + 8, true);
  }
  if (!voxelLists.length || !sizes.length) throw new Error(".vox file has no model");

  const [sizeX, sizeY, sizeZ] = sizes[0];
  let gridSize = 4;
  while (gridSize < Math.max(sizeX, sizeY, sizeZ)) gridSize *= 2;
  const grid = new VoxelGrid(gridSize);
  const voxels = voxelLists[0];
  for (let entry = 0; entry < voxels.length; entry += 4) {
    const [x, y, z, colorIndex] = voxels.subarray(entry, entry + 4);
    grid.set(x, z, sizeY - 1 - y, palette ? palette[colorIndex] : fallbackPaletteColor(colorIndex));
  }
  return { grid, modelCount: voxelLists.length, hadPalette: palette !== null };
}

/** Files without an RGBA chunk use MagicaVoxel's built-in palette, which we don't embed; use hues instead. */
function fallbackPaletteColor(colorIndex: number): number {
  const hue = (colorIndex * 137.5) % 360;
  const channel = (shift: number) => {
    const position = (shift + hue / 60) % 6;
    return Math.round(255 * (0.75 - 0.5 * Math.max(0, Math.min(position, 4 - position, 1))));
  };
  return packAbgr(channel(5), channel(3), channel(1));
}
