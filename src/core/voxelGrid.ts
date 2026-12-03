/**
 * A sparse set of colored voxels in a cubic grid whose size is a power of two.
 * Scenes and .vox files produce one of these; Octree.fromVoxels() turns it into a tree.
 *
 * Colors are packed ABGR in a 32-bit integer (red in the low byte), which is the byte order of
 * RGBA pixels in a little-endian Uint32Array view of ImageData.
 */
export class VoxelGrid {
  private readonly colorByKey = new Map<number, number>();

  constructor(readonly size: number) {
    if (size < 4 || (size & (size - 1)) !== 0 || size > 1024)
      throw new Error(`grid size ${size} must be 4..1024, a power of two`);
  }

  get count(): number {
    return this.colorByKey.size;
  }

  get depth(): number {
    return Math.log2(this.size);
  }

  private key(x: number, y: number, z: number): number {
    return x + this.size * (y + this.size * z);
  }

  /** Sets a voxel; positions outside the grid are ignored. */
  set(x: number, y: number, z: number, colorAbgr: number): void {
    if (x < 0 || y < 0 || z < 0 || x >= this.size || y >= this.size || z >= this.size) return;
    this.colorByKey.set(this.key(x, y, z), colorAbgr >>> 0);
  }

  has(x: number, y: number, z: number): boolean {
    return this.colorByKey.has(this.key(x, y, z));
  }

  forEach(visit: (x: number, y: number, z: number, colorAbgr: number) => void): void {
    const size = this.size;
    for (const [key, color] of this.colorByKey)
      visit(key % size, Math.floor(key / size) % size, Math.floor(key / size / size), color);
  }

  /** 2×2×2 copies of this grid in a grid twice the size (a quick way to get a deeper tree). */
  tiled(): VoxelGrid {
    const result = new VoxelGrid(this.size * 2);
    this.forEach((x, y, z, color) => {
      for (let copy = 0; copy < 8; copy++) {
        result.set(
          x + (copy & 1) * this.size,
          y + ((copy >> 1) & 1) * this.size,
          z + ((copy >> 2) & 1) * this.size,
          color,
        );
      }
    });
    return result;
  }
}

export const packAbgr = (red: number, green: number, blue: number): number =>
  (0xff000000 | (blue << 16) | (green << 8) | red) >>> 0;
