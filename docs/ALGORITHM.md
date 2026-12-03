# How LODless octrees work

## 1. What a tiny node shows

An octree drawn front to back, with the first write to each pixel winning, shows the first leaf that
reaches a pixel. When a whole node is no bigger than a pixel, all of its leaves land on that pixel,
so the pixel shows the node's **first leaf**: the first leaf met by the traversal inside the node.

Which leaf that is depends on the traversal order. Under an orthographic view the order of a node's
children is fixed by two choices:

- the **nearest corner** (8 possibilities): which child is closest to the viewer;
- the **axis priority** (6 possibilities): which axis varies slowest, which fastest.

That makes 48 **orders** (`src/core/orders.ts`). The same order applies at every level, so a node has
at most 48 first leaves, and in practice far fewer.

A conventional octree stores an averaged color in each node instead. Averages mix colors that are
never seen together (front and back faces, a dark core) and blur thin features. First leaves are
real voxel colors that the full-detail image would show.

## 2. Partitions

For a node, orders that reach the same first leaf form a **class**; the classes are the node's
**partition** (`src/core/partition.ts`). A leaf has one class with all 48 orders.

The partition doesn't need to be stored in full. Keying each order by (first child, first grandchild)
gives the **local partition**, computable from child masks alone. For nodes up to two levels above the
leaves this key is the first leaf itself, so the local partition is exact. Higher up, orders that
agree on the first two levels can still diverge deeper, so these nodes store a few **refinement bits**
that split local classes.

## 3. Storing each leaf once

Follow one leaf upward. At its parent, the leaf is still a first leaf if some order of its class
enters this child first at the parent. That order's first child is this one, so the parent's first
leaf for that order is the same leaf. A class like that is **inherited**. If no order of the class
enters the child first, the chain ends: the class is **new** at this node.

The highest node where a leaf is a first leaf is the top of its chain, and that node's depth is the
leaf's **storage depth**. The file stores each leaf once, in the parent's **segment**, as one of the
parent's children's new classes (`src/core/format.ts`). The root's own classes come first.

## 4. Finding a voxel again: backtracking

To show a node for a view order (`Cursor.resolve` in `src/core/decoder.ts`):

1. Take the class of the order in the node's partition.
2. If the class is inherited, move to the parent, switching to an order of the class that enters this
   node first if the current one doesn't, and repeat.
3. When the class is new, the voxel is in the parent's segment:
   `segment start + new voxels of earlier siblings + rank among this node's new classes`.

Usually this takes one or two steps. Nothing is precomputed: partitions are decoded from records as
the path is walked, with a small cache.

**Step tables** (`src/core/stepTable.ts`, optional, built at load time, not stored in the file).
One step depends only on (child's partition, parent's mask, child's octant, order), and its
answer is "new here, rank r" or "inherited, continue with order o′". A step row holds the answer
for all 48 orders, and every parent-to-child link gets the id of its row. Rows repeat a lot (the
park's 127,549 links need 7,238 distinct rows), so a resolve becomes one row read per level, with
the final rank and sibling count taken from the table. `tests/stepTable.test.ts` checks that it
gives the same voxel as the walk-up for every node and order. On the GPU the rows replace the
partition reads of the walk-up; the row ids fit in a spare texel of each record.

**Lean descent.** Most of the LDO cost turned out to be in the descent, not the lookup: segment
starts and partitions were computed for every node a traversal entered, though only the drawn
nodes need them. The CPU cursor computes segment starts lazily (one addition per level with a step
table, which stores each link's segment offset). The GPU ray caster's compact descent reads one
32-bit word per step down (child record index and child mask) and fetches partitions and segment
offsets only at the hit. With it, every lookup mode ran at the averaged octree's speed on a GTX
1650 Ti (5.90–5.95 ms vs 5.90 ms; 7.8–10.5 ms before).

## 5. Sharing subtrees

A record describes only its subtree: child masks, refinement bits, how many voxels are stored inside,
and how many classes of each child are new here. Identical subtrees therefore produce identical
records and can share one (`mergeSubtrees`), turning the tree into a DAG. The voxel data still follows
the tree, so every instance keeps its own colors.

## 6. Rendering

- **Splatting** (`src/render/splatRenderer.ts`): front to back, each node in its own view order. Under
  perspective the order comes from the direction between the node and the eye, which is still a valid
  front-to-back order. A node stops the descent once its screen rectangle is at most a set number of
  pixels across.
- **Ray casting** (`src/render/rayCaster.ts`, `src/gpu/rayCasterShader.ts`): each ray picks its order
  from its direction, descends through the children it crosses, and resolves the voxel only at the
  node where it stops. The GPU version keeps an explicit stack, since shaders have no recursion.
- **Sorted point cloud** (`src/core/sortedPointCloud.ts`, `src/gpu/pointCloudRenderer.ts`): leaves
  sorted by storage depth, so the first prefix(d) points contain every leaf that a node of depth d
  can show. Drawn as plain points, a prefix differs from the whole cloud: a depth test picks the
  nearest point, while the prefix was chosen for "first in octree order". Drawn with the LDO rule
  (every point snapped to its node, ties within a node broken by its order key), prefix and whole
  cloud give identical images.

## Glossary

| Term             | Meaning                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| octant           | child index `xBit \| yBit << 1 \| zBit << 2`, Y up                                                           |
| order            | one of the 48 front-to-back child orders: `nearestCorner * 6 + axisPriority`                                 |
| first leaf       | the first leaf a traversal in a given order meets inside a node                                              |
| class, partition | orders of a node grouped by the first leaf they reach                                                        |
| local partition  | the partition implied by child and grandchild masks; exact up to height 2                                    |
| refinement bits  | stored bits that split local classes into exact ones (height ≥ 3)                                            |
| inherited / new  | whether a child's class is also a first leaf of the parent (some order enters the child first) or ends there |
| storage depth    | the shallowest depth at which a leaf is a first leaf; where it is stored                                     |
| segment          | the voxels stored strictly inside a node's subtree; `voxelsInside = leaves − classes`                        |
| height           | `maxDepth − depth`; leaves have height 0                                                                     |
| prefix(d)        | the leaves with storage depth ≤ d                                                                            |
