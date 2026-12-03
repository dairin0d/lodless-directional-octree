/**
 * Shaders for the LDO-sorted point cloud.
 *
 * Plain points (pass 3), with an ordinary depth test, in one of two footprints:
 *   - voxel: each point at its own voxel, one voxel in size (at least one pixel). This is how any
 *     point cloud is drawn; a prefix drawn this way has holes where its points are sparse.
 *   - node:  each point covers its node's screen footprint (x and y snapped to the node, the size
 *     of the node) but keeps its own depth, so the nearest point of the node wins. No holes.
 *
 * The LDO rule (passes 0-2) reproduces what a node splat would show, exactly:
 *   - every point is SNAPPED to its node at the chosen level: drawn at the node's center, at the
 *     node's size, so all points of a node have the same depth and the same footprint;
 *   - among the points of the nearest node, the one first in the view's octree order wins.
 * WebGL2 has no atomics to compare (depth, order key) pairs, so it takes three passes:
 *   0. node depth: ordinary depth test; the winning node's depth is written to a float texture.
 *   1. order key:  points of that node only (equal node depth), depth = their order key, so the
 *                  depth buffer keeps the smallest key (= first in octree order).
 *   2. color:      points whose key equals the stored smallest key (depth test EQUAL) write color.
 * The key is the point's path below the node, one base-8 digit (its child's rank in the order)
 * per level, from the top. Keys use the top 7 levels (21 bits), exact in a 32-bit float depth.
 */
export const pointVertexShader = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in uint aPosition;   // x | y << 10 | z << 20
layout(location = 1) in vec4 aColor;
uniform vec3 uEye, uForward, uRight, uUp;
uniform bool uOrthographic, uNodeFootprint;
uniform float uPixelsPerUnit, uFootprintFactor, uNear, uFar, uMaxPointSize;
uniform vec2 uViewport;
uniform int uTreeDepth, uLevel, uPass;
flat out vec4 vColor;
flat out float vNodeDepth;

uint orderFor(vec3 towardViewer) {
  uint corner = (towardViewer.x > 0.0 ? 1u : 0u) | (towardViewer.y > 0.0 ? 2u : 0u) | (towardViewer.z > 0.0 ? 4u : 0u);
  vec3 a = abs(towardViewer);
  uint priority;
  if (a.x >= a.y && a.x >= a.z) priority = a.y >= a.z ? 0u : 1u;
  else if (a.y >= a.z) priority = a.x >= a.z ? 2u : 3u;
  else priority = a.x >= a.y ? 4u : 5u;
  return corner * 6u + priority;
}

// Position (0..7) of 'octant' in the visiting order of 'order' (inverse of CHILD_VISIT_ORDER).
uint rankInOrder(uint octant, uint order) {
  uint priority = order % 6u;
  uvec3 axes = priority == 0u ? uvec3(0u, 1u, 2u) : priority == 1u ? uvec3(0u, 2u, 1u) : priority == 2u ? uvec3(1u, 0u, 2u)
             : priority == 3u ? uvec3(1u, 2u, 0u) : priority == 4u ? uvec3(2u, 0u, 1u) : uvec3(2u, 1u, 0u);
  uint flips = octant ^ (order / 6u);
  return (((flips >> axes.x) & 1u) << 2u) | (((flips >> axes.y) & 1u) << 1u) | ((flips >> axes.z) & 1u);
}

void main() {
  uvec3 cell = uvec3(aPosition & 1023u, (aPosition >> 10u) & 1023u, (aPosition >> 20u) & 1023u);
  bool snapped = uPass < 3 || uNodeFootprint;
  uint levelsBelow = uint(uTreeDepth - uLevel);
  float size = snapped ? exp2(float(levelsBelow)) : 1.0;
  vec3 corner = snapped ? vec3((cell >> levelsBelow) << levelsBelow) : vec3(cell);
  vec3 center = corner + 0.5 * size;
  vec3 relative = center - uEye;
  float viewDepth = dot(relative, uForward);
  vColor = aColor;
  vNodeDepth = (viewDepth - uNear) / (uFar - uNear);
  if (viewDepth < uNear) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
  float scale = uOrthographic ? uPixelsPerUnit : uPixelsPerUnit / viewDepth;
  vec2 pixels = vec2(dot(relative, uRight), dot(relative, uUp)) * scale;
  float depth = vNodeDepth;
  // Node footprint: the point's own depth decides which point of the node is in front.
  if (uPass == 3 && uNodeFootprint) depth = (dot(vec3(cell) + 0.5 - uEye, uForward) - uNear) / (uFar - uNear);
  if (uPass == 1 || uPass == 2) {
    uint order = orderFor(uOrthographic ? -uForward : uEye - center);
    uint key = 0u;
    uint digits = min(levelsBelow, 7u);
    for (uint digit = 0u; digit < digits; digit++) {
      uint bit = levelsBelow - 1u - digit;
      uint octant = ((cell.x >> bit) & 1u) | (((cell.y >> bit) & 1u) << 1u) | (((cell.z >> bit) & 1u) << 2u);
      key = key * 8u + rankInOrder(octant, order);
    }
    depth = float(key) / 2097152.0;
  }
  gl_Position = vec4(pixels / (uViewport * 0.5), depth * 2.0 - 1.0, 1.0);
  gl_PointSize = clamp(size * scale * uFootprintFactor, 1.0, uMaxPointSize);
}`;

export const pointFragmentShader = `#version 300 es
precision highp float;
precision highp int;
uniform int uPass;
uniform highp sampler2D uNodeDepths;
flat in vec4 vColor;
flat in float vNodeDepth;
out vec4 outColor;
void main() {
  if (uPass == 0) { outColor = vec4(vNodeDepth, 0.0, 0.0, 1.0); return; }
  if ((uPass == 1 || uPass == 2) && texelFetch(uNodeDepths, ivec2(gl_FragCoord.xy), 0).r != vNodeDepth) discard;
  outColor = vColor;
}`;

/** Shows the current image with pixels that differ from the reference image in magenta. */
export const differenceFragmentShader = `#version 300 es
precision highp float;
uniform sampler2D uCurrent, uReference;
out vec4 outColor;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 current = texelFetch(uCurrent, pixel, 0);
  outColor = current == texelFetch(uReference, pixel, 0) ? current * 0.55 : vec4(1.0, 0.0, 1.0, 1.0);
}`;
