![LODless directional octrees](banner.jpg)

# LODless directional octrees

A little experiment with an idea I had about voxel octrees that need no level-of-detail colors
but don't traverse the whole depth to find the leaves.

The core of the idea is that a node that covers at most a pixel shows the first leaf a
front-to-back traversal meets, and since there are only 48 front-to-back orders, a node has
at most 48 possible colors, each of them one of its leaves. Every leaf is stored exactly once, at
the highest node where it is a "first leaf", and decoding finds it again by walking up the tree.

This repository holds the encoder, the decoder, three renderers built on them and a 2D explainer,
all in one self-contained web page.

- `docs/ALGORITHM.md`: the idea step by step, with a glossary.
- `docs/FORMAT.md`: the file layout.
- `presentation/...`: the explainer presentation PDFs.

## Quick start

Open the [demo](https://github.com/dairin0d/lodless-directional-octree/releases/download/v1.0/ldo_demo.html)
in a desktop browser. Drag to orbit, right-drag or shift-drag to pan,
scroll to zoom, and click a pixel to see how its color was found. `.ldo` (this format), `.bin`
(packed octree) and MagicaVoxel `.vox` files can be dropped onto the page or opened from the
panel, and "Export .ldo file" saves the current model. An imported `.ldo` file is decoded back
into voxels and re-encoded; the page says whether the result is identical to the file.

If you want to tweak and build it yourself:

```sh
npm install
npm run build      # dist/ldo_demo.html; `node tools/build.mjs model.bin` also embeds a packed octree
npm test           # encoder and decoder against brute-force reference definitions
npm run check      # types, lint, formatting and tests
```

## Scenes

All procedural, so the repository contains no third-party models:

| Scene                         | Shows                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| Park (256³)                   | Small, thin, colorful objects (lanterns, benches, water spray, foliage) next to large flat areas. |
| Terrain (512³)                | A big model: the screen-size detail limit keeps rendering fast. Hidden voxels are dark.           |
| Mandelbulb (256³)             | Detail at every scale with no repetition; merging subtrees barely helps.                          |
| Sierpinski tetrahedron (512³) | Aligned with the octree, so merging leaves one record per level (8 records for 21,845 nodes).     |
| Menger sponge (128³)          | A fractal on powers of 3, misaligned with the octree; faces colored by direction.                 |
| Tiles, spheres, layer cakes   | Minimal cases where averaged colors fail: two-sided plates, dark cores, alternating layers.       |

## What the page shows

| Renderer        | What it demonstrates                                                                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Software splats | Front-to-back octree splatting on the CPU, orthographic or perspective, with occlusion culling and a screen-size detail limit. LDO and averaged colors side by side or diffed against full detail. |
| GPU ray caster  | A WebGL2 fragment shader that walks the LDO tables with an explicit stack and resolves each pixel's voxel by backtracking. Checked against a CPU ray caster.                                       |
| GPU point cloud | The leaves sorted by storage depth. Draw the whole cloud or a prefix, as plain points or with the LDO rule (snapped to nodes, order key), and compare each with the whole cloud.                   |
| 2D explainer    | The same ideas on a 16×16 quadtree with 8 orders, where partitions, first leaves and storage depths can be seen directly.                                                                          |

## Code tour

```
src/core/         the algorithm, no DOM
  orders.ts         the 48 orders: visiting order of children, first present child, order for a view
  orderSet.ts       sets of orders as two 24-bit halves; "orders entering child k first"
  partition.ts      classes of orders with the same first leaf; local partitions and refinement bits
  reference.ts      brute-force definitions for any dimension (tests and the 2D explainer use them)
  octree.ts         the input format and averaged level of detail; building trees from voxels
  voxelGrid.ts, vox.ts, channels.ts   inputs: voxel sets, MagicaVoxel import, per-leaf data
  scenes/           procedural scenes and their shape helpers
  format.ts         the LDO4 file: header, node records, voxel channels
  encoder.ts        octree → LDO4, one post-order pass
  decoder.ts        Cursor: descend along a path, resolve a node's voxel by backtracking
  sortedPointCloud.ts   leaves sorted by storage depth, chunked for perspective
src/render/       CPU rendering: camera, splatting, ray casting, tree cursors
src/gpu/          WebGL2: ray caster and point cloud, their shaders and data packing
src/app/          the page: controls (lil-gui), views, inspector, 2D explainer, worker
tests/            node:test suites
tools/            build script, size report, browser check
```

The decoder's `Cursor` is the one interface the renderers use: `descend(depth, octant)` along a
traversal, then `resolve(depth, order)` wherever a node is drawn. The CPU renderers wrap it, or the
input octree for averaged colors, in a `TreeCursor`, so the same traversal draws both.

## Tools

- `npx tsx tools/sizes.ts [model.bin]`: encoded sizes and times for the scenes (and a model file).
- `npx tsx tools/lookupStudy.ts [scene ...]`: how repetitive walk-up steps are, and what a step
  table would cost.
- `npx tsx tools/benchLookup.ts [scene ...]`: CPU splatting time with the walk-up, the step table,
  a skipped lookup and averaged colors.
- `node tools/browserCheck.mjs`: opens the built page in headless Chromium, cycles through the
  renderers, prints statistics and saves screenshots to `dist/shots`.

Earlier prototypes (the LDO2 and DAG A/B formats, slot-carrying decoders, CPU experiments) are in
the git tag `reference-2026-11-30`.

## How this was made

This project was written with [Claude](https://claude.ai) (Anthropic), an AI assistant, in a
long conversation: I posed the question and the requirements, tested on my own hardware, suggested
ideas and fixes (the point-cloud gap explanation, step tables, and some others), and Claude wrote
the code, the documentation (+ most of this README), the figures and the presentation drafts.

## License

The code and documentation are released into the public domain under the
[Unlicense](https://unlicense.org) (see `LICENSE`). The built page bundles lil-gui, which is MIT
licensed; its notice is in `THIRD_PARTY_NOTICES.md` and at the top of the page's script.
