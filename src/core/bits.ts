/**
 * Small bit-twiddling helpers shared by the encoder, the decoder and the renderers.
 */

/** POPCOUNT_8[mask] = number of set bits in an 8-bit mask (number of children of a node). */
export const POPCOUNT_8 = new Uint8Array(256);
for (let mask = 1; mask < 256; mask++) POPCOUNT_8[mask] = POPCOUNT_8[mask >> 1] + (mask & 1);

/**
 * Children of a node are stored in ascending octant order, skipping absent ones.
 * This returns the position of `octant` among the present children of a node with `childMask`.
 */
export function childRank(childMask: number, octant: number): number {
  return POPCOUNT_8[childMask & ((1 << octant) - 1)];
}

/** Number of bits needed to store values 0 .. valueCount-1, i.e. ceil(log2(valueCount)). */
export function bitsNeeded(valueCount: number): number {
  return valueCount <= 1 ? 0 : 32 - Math.clz32(valueCount - 1);
}

/** Index of the lowest set bit of a non-zero 32-bit value. */
export function lowestBitIndex(value: number): number {
  return 31 - Math.clz32(value & -value);
}

/** Reads bit fields least-significant-bit first from a byte array. */
export class BitReader {
  private bitPosition = 0;
  private byteOffset = 0;

  constructor(private readonly bytes: Uint8Array) {}

  /** Restarts reading at the first bit of the byte at `byteOffset`. */
  seek(byteOffset: number): void {
    this.byteOffset = byteOffset;
    this.bitPosition = 0;
  }

  read(bitCount: number): number {
    let value = 0;
    for (let bit = 0; bit < bitCount; bit++, this.bitPosition++) {
      const byte = this.bytes[this.byteOffset + (this.bitPosition >> 3)];
      value |= ((byte >> (this.bitPosition & 7)) & 1) << bit;
    }
    return value;
  }
}

/** Writes bit fields least-significant-bit first; the last byte is zero-padded. */
export class BitWriter {
  readonly bytes: number[] = [];
  private bitPosition = 0;

  write(value: number, bitCount: number): void {
    for (let bit = 0; bit < bitCount; bit++, this.bitPosition++) {
      if ((this.bitPosition & 7) === 0) this.bytes.push(0);
      this.bytes[this.bytes.length - 1] |= ((value >> bit) & 1) << (this.bitPosition & 7);
    }
  }
}
