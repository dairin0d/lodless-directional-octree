/**
 * The LODless octree file ("LDO4"): structure and voxel data kept apart.
 *
 *   header
 *     0   "LDO4"
 *     4   u8   maxDepth (leaf depth; root = 0)
 *     5   u8   flags: bit 0 = identical subtrees merged (the structure is a DAG)
 *     6   u16  channelCount
 *     8   u32  rootRecordOffset   (within the structure section)
 *    12   u32  structureByteCount
 *    16   u32  voxelCount         (= number of leaves)
 *    20   per channel: u8 nameLength, name (UTF-8), u8 componentCount (bytes per voxel)
 *   structure section, starting at a multiple of 4: node records (below)
 *   per channel, each starting at a multiple of 4: voxelCount × componentCount bytes
 *
 * Node records exist for nodes of height ≥ 2 (height = maxDepth − depth). Height-1 nodes are
 * stored inline as a mask in their parent, and leaves have no record at all.
 *
 *   u8    childMask
 *   u8    refinementByteCount        (always 0 for height 2)
 *   u32   voxelsInside               voxels stored in this node's segment (see below)
 *   u8 ×  childCount                 per child: how many of its classes are NEW here
 *   height 2:  u8  × childCount      the children's masks (they are height-1 nodes)
 *   height ≥3: u32 × childCount      offsets of the children's records
 *   refinement bytes                 (partition.ts)
 *
 * Voxel order. Each leaf is stored once, at the top of its "first leaf of" chain (its storage
 * depth). The stream is:
 *   [the root's classes, in class order]  segment(root)
 *   segment(node) = [new classes of child 0, child 1, ...]  segment(child 0)  segment(child 1) ...
 * so a node's segment holds exactly the voxels whose chain tops out strictly inside it, and
 *   voxelsInside(node) = leaves(node) − classes(node).
 * A record depends only on its subtree, so identical subtrees can share one record.
 */

export const MAGIC = "LDO4";
export const FLAG_MERGED_SUBTREES = 1;

export interface ChannelInfo {
  name: string;
  componentCount: number;
}

export interface LdoHeader {
  maxDepth: number;
  mergedSubtrees: boolean;
  rootRecordOffset: number;
  voxelCount: number;
  channels: ChannelInfo[];
}

const padTo4 = (length: number) => (length + 3) & ~3;

export function writeLdoFile(
  header: LdoHeader,
  structure: Uint8Array,
  channelData: Uint8Array[],
): Uint8Array {
  const nameBytes = header.channels.map((channel) => new TextEncoder().encode(channel.name));
  const headerLength = 20 + nameBytes.reduce((sum, name) => sum + 2 + name.length, 0);
  const structureStart = padTo4(headerLength);
  let totalLength = padTo4(structureStart + structure.length);
  const channelStarts = channelData.map((data) => {
    const start = totalLength;
    totalLength = padTo4(start + data.length);
    return start;
  });

  const bytes = new Uint8Array(totalLength);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(MAGIC), 0);
  view.setUint8(4, header.maxDepth);
  view.setUint8(5, header.mergedSubtrees ? FLAG_MERGED_SUBTREES : 0);
  view.setUint16(6, header.channels.length, true);
  view.setUint32(8, header.rootRecordOffset, true);
  view.setUint32(12, structure.length, true);
  view.setUint32(16, header.voxelCount, true);
  let offset = 20;
  header.channels.forEach((channel, index) => {
    bytes[offset++] = nameBytes[index].length;
    bytes.set(nameBytes[index], offset);
    offset += nameBytes[index].length;
    bytes[offset++] = channel.componentCount;
  });
  bytes.set(structure, structureStart);
  channelData.forEach((data, index) => bytes.set(data, channelStarts[index]));
  return bytes;
}

export function readLdoFile(bytes: Uint8Array): {
  header: LdoHeader;
  structure: Uint8Array;
  channelData: Uint8Array[];
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error("not an LDO4 file");
  const channelCount = view.getUint16(6, true);
  const structureLength = view.getUint32(12, true);
  const header: LdoHeader = {
    maxDepth: view.getUint8(4),
    mergedSubtrees: (view.getUint8(5) & FLAG_MERGED_SUBTREES) !== 0,
    rootRecordOffset: view.getUint32(8, true),
    voxelCount: view.getUint32(16, true),
    channels: [],
  };
  let offset = 20;
  for (let index = 0; index < channelCount; index++) {
    const nameLength = bytes[offset++];
    const name = new TextDecoder().decode(bytes.subarray(offset, offset + nameLength));
    offset += nameLength;
    header.channels.push({ name, componentCount: bytes[offset++] });
  }
  const structureStart = padTo4(offset);
  const structure = bytes.subarray(structureStart, structureStart + structureLength);
  let channelStart = padTo4(structureStart + structureLength);
  const channelData = header.channels.map((channel) => {
    const data = bytes.subarray(channelStart, channelStart + header.voxelCount * channel.componentCount);
    channelStart = padTo4(channelStart + data.length);
    return data;
  });
  return { header, structure, channelData };
}

/** Field access for node records in the structure section. */
export class RecordReader {
  constructor(readonly structure: Uint8Array) {}

  childMask(record: number): number {
    return this.structure[record];
  }

  refinementByteCount(record: number): number {
    return this.structure[record + 1];
  }

  voxelsInside(record: number): number {
    return this.readU32(record + 2);
  }

  /** New classes of the child at `rank` (its position among present children). */
  childNewCount(record: number, rank: number): number {
    return this.structure[record + 6 + rank];
  }

  /** Height-2 records: mask of the (height-1) child at `rank`. */
  inlineChildMask(record: number, childCount: number, rank: number): number {
    return this.structure[record + 6 + childCount + rank];
  }

  /** Height ≥ 3 records: record offset of the child at `rank`. */
  childRecord(record: number, childCount: number, rank: number): number {
    return this.readU32(record + 6 + childCount + 4 * rank);
  }

  /** Where the refinement bits start (height ≥ 3 records). */
  refinementStart(record: number, childCount: number): number {
    return record + 6 + childCount + 4 * childCount;
  }

  private readU32(offset: number): number {
    const bytes = this.structure;
    return (
      (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
    );
  }
}
