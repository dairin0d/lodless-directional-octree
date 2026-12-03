# The LDO4 file

Little-endian throughout. The authoritative description is the header comment of
`src/core/format.ts`; this page repeats it with an example.

## Layout

```
offset  size   field
0       4      "LDO4"
4       1      maxDepth            depth of the leaves; the root is depth 0
5       1      flags               bit 0: identical subtrees merged (the structure is a DAG)
6       2      channelCount
8       4      rootRecordOffset    within the structure section
12      4      structureByteCount
16      4      voxelCount          equals the number of leaves
20      ...    per channel: u8 nameLength, name (UTF-8), u8 componentCount
               structure section (starts at a multiple of 4)
               per channel: voxelCount × componentCount bytes (each starts at a multiple of 4)
```

## Node records

Records exist for nodes of height ≥ 2. Height-1 nodes are inlined as masks in their parent, and
leaves have no record.

```
u8     childMask
u8     refinementByteCount         0 for height 2
u32    voxelsInside                voxels stored in this node's segment
u8 ×n  childNewCount[rank]         per present child: its classes that are new here
height 2:   u8 ×n   childMask[rank]       masks of the height-1 children
height ≥ 3: u32 ×n  childRecord[rank]     offsets of the children's records
...    refinement bits             see src/core/partition.ts
```

`n` is the number of children (the popcount of `childMask`), and `rank` is the position of a child
among the present ones, in ascending octant order.

## Voxel order

```
stream          = [root classes, in class order] segment(root)
segment(node)   = [new classes of child 0] [new classes of child 1] ... segment(child 0) segment(child 1) ...
```

Where a voxel is, during a descent:

```
segmentStart(root)    = voxelCount − voxelsInside(root)
segmentStart(child k) = segmentStart(parent) + Σ childNewCount(parent) + Σ_{j<k} voxelsInside(child j)
voxel of a new class  = segmentStart(parent) + Σ_{j<k} childNewCount(parent, j) + rank among the child's new classes
```

Height-1 children store nothing inside (each of their leaves is a first leaf of the node itself), so
their `voxelsInside` is 0.

## Example sizes (color channel only)

| scene                         | voxels  | tree total | DAG total  | DAG structure       |
| ----------------------------- | ------- | ---------- | ---------- | ------------------- |
| park (256³)                   | 465,384 | 1681.0 KiB | 1477.2 KiB | 113.7 KiB           |
| Mandelbulb (256³)             | 306,881 | 1449.8 KiB | 1421.3 KiB | 522.2 KiB           |
| Sierpinski tetrahedron (512³) | 262,144 | 1136.0 KiB | 768.2 KiB  | 0.2 KiB (8 records) |

The voxel data (3 bytes per voxel here) is the same in both; merging only shrinks the structure.
`npx tsx tools/sizes.ts` prints these for every scene.
