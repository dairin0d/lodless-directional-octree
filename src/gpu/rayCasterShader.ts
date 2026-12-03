/**
 * GLSL ES 3.00 ray caster, compiled twice: with LDO defined it walks the LDO tables and resolves
 * the hit node's voxel by backtracking; without, it walks the input octree and shows its averaged
 * colors. The traversal rules match render/rayCaster.ts.
 *
 * WebGL2 shaders have no recursion, so the descent keeps an explicit stack in local arrays, one
 * entry per level (MAX_DEPTH levels). Each entry also holds the not-yet-visited children of that
 * level as a packed list (3 bits per octant, count in bits 12..14), so popping a level resumes
 * with the next child along the ray.
 */
import { GLSL_FETCH } from "./glUtil.ts";

export const FULLSCREEN_VERTEX_SHADER = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

export const MAX_GPU_DEPTH = 12;

/**
 * `lookup` (LDO only) picks how the hit node's voxel is found: 0 walk-up, 1 step table, 2 none
 * (timing only). It is compiled in rather than a uniform, so each variant only carries the
 * registers and code its own path needs, and timing the variants compares like with like.
 */
export const rayCasterFragmentShader = (ldo: boolean, lookup = 0, compact = false) => `#version 300 es
${ldo ? "#define LDO" : ""}
#define LOOKUP ${lookup}
#define COMPACT ${compact ? 1 : 0}
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2D;

uniform usampler2D uRecords, uPartitions, uLookups, uOctree, uStepRows, uDescent;
uniform sampler2D uVoxelColors;
uniform vec3 uEye, uForward, uRight, uUp;
uniform vec2 uViewport;          // render target size in pixels
uniform bool uOrthographic;
uniform float uViewHalfHeight;   // orthographic: world units; perspective: tan(fov / 2)
uniform float uPixelsPerUnit;    // as CameraFrame.pixelsPerUnit
uniform bool uLimitByScreenSize;
uniform float uMaxNodePixels;
uniform int uMaxDepthSetting, uTreeDepth;
uniform float uGridSize;
uniform uint uRootSegmentStart;
uniform bool uFaceShading;
uniform int uView;               // 0 color, 1 heat map of loop iterations, 2 heat map of backtrack steps
out vec4 outColor;

${GLSL_FETCH}

#define MAX_DEPTH ${MAX_GPU_DEPTH}
uint stackMask[MAX_DEPTH + 1], stackOctant[MAX_DEPTH + 1], stackRecord[MAX_DEPTH + 1];
uint stackPending[MAX_DEPTH + 1];
#if defined(LDO) && !COMPACT
uint stackPartition[MAX_DEPTH + 1], stackSegment[MAX_DEPTH + 1];
#endif
vec3 stackOrigin[MAX_DEPTH + 1];
int backtrackSteps = 0;

uint popcount8(uint x) { x = x - ((x >> 1u) & 0x55u); x = (x & 0x33u) + ((x >> 2u) & 0x33u); return (x + (x >> 4u)) & 0x0Fu; }
uint lowestBitIndex(uint x) { return uint(log2(float(x & (~x + 1u))) + 0.5); }

// Entry and exit distances through the cube [corner, corner + size]^3 (entry clamped at 0).
vec2 slab(vec3 corner, float size, vec3 origin, vec3 inverseDirection) {
  vec3 near = (corner - origin) * inverseDirection, far = (corner + size - origin) * inverseDirection;
  vec3 low = min(near, far), high = max(near, far);
  return vec2(max(max(low.x, low.y), max(low.z, 0.0)), min(min(high.x, high.y), high.z));
}

// Same as orderForViewDirection(): towardViewer points from the scene to the viewer.
uint orderFor(vec3 towardViewer) {
  uint corner = (towardViewer.x > 0.0 ? 1u : 0u) | (towardViewer.y > 0.0 ? 2u : 0u) | (towardViewer.z > 0.0 ? 4u : 0u);
  vec3 a = abs(towardViewer);
  uint priority;
  if (a.x >= a.y && a.x >= a.z) priority = a.y >= a.z ? 0u : 1u;
  else if (a.y >= a.z) priority = a.x >= a.z ? 2u : 3u;
  else priority = a.x >= a.y ? 4u : 5u;
  return corner * 6u + priority;
}

// Children of the cube (corner, half size) crossed by the ray within [t.x, t.y], front to back:
// the child holding the entry point, then one axis flip per mid-plane crossing, in crossing order.
uint childrenAlongRay(vec3 corner, float halfSize, vec2 t, vec3 origin, vec3 direction, vec3 inverseDirection) {
  vec3 crossing = (corner + halfSize - origin) * inverseDirection;
  uint octant = 0u;
  if (direction.x > 0.0 ? crossing.x <= t.x : crossing.x > t.x) octant |= 1u;
  if (direction.y > 0.0 ? crossing.y <= t.x : crossing.y > t.x) octant |= 2u;
  if (direction.z > 0.0 ? crossing.z <= t.x : crossing.z > t.x) octant |= 4u;
  float c0 = (crossing.x > t.x && crossing.x < t.y) ? crossing.x : 1e30; uint b0 = 1u;
  float c1 = (crossing.y > t.x && crossing.y < t.y) ? crossing.y : 1e30; uint b1 = 2u;
  float c2 = (crossing.z > t.x && crossing.z < t.y) ? crossing.z : 1e30; uint b2 = 4u;
  float swapT; uint swapB;
  if (c1 < c0) { swapT = c0; c0 = c1; c1 = swapT; swapB = b0; b0 = b1; b1 = swapB; }
  if (c2 < c1) { swapT = c1; c1 = c2; c2 = swapT; swapB = b1; b1 = b2; b2 = swapB; }
  if (c1 < c0) { swapT = c0; c0 = c1; c1 = swapT; swapB = b0; b0 = b1; b1 = swapB; }
  uint list = octant, count = 1u;
  if (c0 < 1e29) { octant ^= b0; list |= octant << (3u * count); count++; }
  if (c1 < 1e29) { octant ^= b1; list |= octant << (3u * count); count++; }
  if (c2 < 1e29) { octant ^= b2; list |= octant << (3u * count); count++; }
  return list | (count << 12u);
}

#ifdef LDO
#if COMPACT
// Compact descent (gpuTables.ts, "descent"): the stack holds only records and masks, and the
// partition and segment start of a level are fetched when the voxel lookup needs them.
uint partitionAt(int level) {
  if (level == uTreeDepth) return 0u;                                                      // a leaf
  if (uTreeDepth - level == 1) return fetchTexel(uLookups, 2048u + stackMask[level]).x;   // height 1
  return fetchTexel(uRecords, stackRecord[level] * 8u).y;
}
uint segmentAt(int level) {
  uint start = uRootSegmentStart;
  for (int above = 0; above < level; above++) {
    uint octant = stackOctant[above + 1];
    start += component(fetchTexel(uRecords, stackRecord[above] * 8u + 5u + (octant >> 2u)), octant & 3u);
  }
  return start;
}
#define PARTITION(level) partitionAt(level)
#define SEGMENT(level) segmentAt(level)
#else
#define PARTITION(level) stackPartition[level]
#define SEGMENT(level) stackSegment[level]
#endif

uint classOfOrder(uint partitionOffset, uint order) {
  uint word = component(fetchTexel(uPartitions, partitionOffset + 1u + (order >> 4u)), (order >> 2u) & 3u);
  return (word >> ((order & 3u) * 8u)) & 255u;
}
uvec2 classOrders(uint partitionOffset, uint classIndex) {
  uvec4 texel = fetchTexel(uPartitions, partitionOffset + 4u + (classIndex >> 1u));
  return (classIndex & 1u) == 0u ? texel.xy : texel.zw;
}
uvec2 ordersEnteringChild(uint parentMask, uint octant) { return fetchTexel(uLookups, parentMask * 8u + octant).xy; }

// Voxel shown by the node at 'level' under 'order' (see decoder.ts: Cursor.resolve).
uint resolveVoxel(int level, uint order) {
  uint classIndex = classOfOrder(PARTITION(level), order);
  while (level > 0) {
    uvec2 orders = classOrders(PARTITION(level), classIndex) & ordersEnteringChild(stackMask[level - 1], stackOctant[level]);
    if ((orders.x | orders.y) == 0u) break;                      // new here: stored in the parent's segment
    bool keepsOrder = order < 24u ? ((orders.x >> order) & 1u) != 0u : ((orders.y >> (order - 24u)) & 1u) != 0u;
    if (!keepsOrder) order = orders.x != 0u ? lowestBitIndex(orders.x) : 24u + lowestBitIndex(orders.y);
    level--;
    classIndex = classOfOrder(PARTITION(level), order);
    backtrackSteps++;
  }
  if (level == 0) return classIndex;
  uint parent = stackRecord[level - 1], octant = stackOctant[level];
  uvec2 entering = ordersEnteringChild(stackMask[level - 1], octant);
  uint rank = 0u;
  for (uint other = 0u; other < classIndex; other++) {
    uvec2 orders = classOrders(PARTITION(level), other) & entering;
    if ((orders.x | orders.y) == 0u) rank++;
  }
  return SEGMENT(level - 1) + component(fetchTexel(uRecords, parent * 8u + 3u + (octant >> 2u)), octant & 3u) + rank;
}

// The same with step rows (core/stepTable.ts): one row read per level, the stop gives the rank.
uint stepEntry(uint row, uint order) {
  uint word = component(fetchTexel(uStepRows, row * 3u + (order >> 4u)), (order >> 2u) & 3u);
  return (word >> ((order & 3u) * 8u)) & 255u;
}
uint resolveVoxelWithTable(int level, uint order) {
  uint rank = 0u;
  while (level > 0) {
    uint octant = stackOctant[level];
    uint row = level == uTreeDepth
      ? fetchTexel(uLookups, stackMask[level - 1] * 8u + octant).z                                     // below a height-1 node
      : (component(fetchTexel(uRecords, stackRecord[level - 1] * 8u + 7u), octant >> 1u) >> ((octant & 1u) * 16u)) & 0xFFFFu;
    uint entry = stepEntry(row, order);
    if ((entry & 128u) != 0u) { rank = entry & 127u; break; }      // new here
    order = entry;
    level--;
    backtrackSteps++;
  }
  if (level == 0) return classOfOrder(PARTITION(0), order);
  uint parent = stackRecord[level - 1], octant = stackOctant[level];
  return SEGMENT(level - 1) + component(fetchTexel(uRecords, parent * 8u + 3u + (octant >> 2u)), octant & 3u) + rank;
}
#endif

bool stopsHere(int depth, float size, float entry) {
  if (depth == uTreeDepth) return true;
  if (!uLimitByScreenSize) return depth >= uMaxDepthSetting;
  float pixels = uOrthographic ? size * uPixelsPerUnit : size * uPixelsPerUnit / max(entry, 1e-6);
  return pixels <= uMaxNodePixels;
}

vec3 heat(float value, float maximum) {
  float t = clamp(value / maximum, 0.0, 1.0);
  return clamp(vec3(-0.2 + 2.2 * t, -0.9 + 2.4 * t, 0.55 + 1.6 * t * (0.6 - t)), 0.0, 1.0);
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uViewport * 2.0 - 1.0;
  vec2 offset = ndc * uViewHalfHeight * vec2(uViewport.x / uViewport.y, 1.0);
  vec3 origin = uEye, direction = uForward;
  if (uOrthographic) origin += offset.x * uRight + offset.y * uUp;
  else direction = normalize(uForward + offset.x * uRight + offset.y * uUp);
  if (abs(direction.x) < 1e-7) direction.x = 1e-7;
  if (abs(direction.y) < 1e-7) direction.y = 1e-7;
  if (abs(direction.z) < 1e-7) direction.z = 1e-7;
  vec3 inverseDirection = 1.0 / direction;
  uint order = orderFor(-direction);

  int iterations = 0, hitDepth = -1;
  vec3 hitCorner = vec3(0.0); float hitSize = 0.0;
  vec2 rootSpan = slab(vec3(0.0), uGridSize, origin, inverseDirection);
  if (rootSpan.x <= rootSpan.y) {
    stackOrigin[0] = vec3(0.0);
    stackRecord[0] = 0u;
#ifdef LDO
    uvec4 root = fetchTexel(uRecords, 0u);
    stackMask[0] = root.x & 255u;
#if !COMPACT
    stackPartition[0] = root.y; stackSegment[0] = uRootSegmentStart;
#endif
#else
    stackMask[0] = fetchTexel(uOctree, 0u).y & 255u;
#endif
    if (stopsHere(0, uGridSize, rootSpan.x)) { hitDepth = 0; hitSize = uGridSize; }
    else stackPending[0] = childrenAlongRay(vec3(0.0), uGridSize * 0.5, rootSpan, origin, direction, inverseDirection);
    int depth = 0;
    for (; hitDepth < 0 && iterations < 4096; iterations++) {
      uint pending = stackPending[depth], count = pending >> 12u;
      if (count == 0u) { if (depth == 0) break; depth--; continue; }   // level done: pop
      uint octant = pending & 7u;
      stackPending[depth] = ((pending & 0xFFFu) >> 3u) | ((count - 1u) << 12u);
      if (((stackMask[depth] >> octant) & 1u) == 0u) continue;         // empty child
      float size = uGridSize * exp2(float(-depth - 1));
      vec3 corner = stackOrigin[depth] + vec3(float(octant & 1u), float((octant >> 1u) & 1u), float((octant >> 2u) & 1u)) * size;
      vec2 span = slab(corner, size, origin, inverseDirection);
      if (span.x > span.y) continue;
      int child = depth + 1;
      stackOctant[child] = octant;
#ifdef LDO
#if COMPACT
      // Compact descent: one fetch gives the child's record and child mask.
      if (child < uTreeDepth) {
        uint word = component(fetchTexel(uDescent, stackRecord[depth] * 2u + (octant >> 2u)), octant & 3u);
        stackRecord[child] = word >> 8u; stackMask[child] = word & 255u;
      }
#else
      // Descend in the LDO tables (decoder.ts: Cursor.descend).
      if (child == uTreeDepth) stackPartition[child] = 0u;              // a leaf
      else {
        uint record = stackRecord[depth];
        uint reference = component(fetchTexel(uRecords, record * 8u + 1u + (octant >> 2u)), octant & 3u);
        if (uTreeDepth - child >= 2) {
          uvec4 childHeader = fetchTexel(uRecords, reference * 8u);
          stackRecord[child] = reference; stackMask[child] = childHeader.x & 255u; stackPartition[child] = childHeader.y;
          stackSegment[child] = stackSegment[depth] + component(fetchTexel(uRecords, record * 8u + 5u + (octant >> 2u)), octant & 3u);
        } else {
          stackMask[child] = reference; stackPartition[child] = fetchTexel(uLookups, 2048u + reference).x;   // height 1
        }
      }
#endif
#else
      uvec2 node = fetchTexel(uOctree, stackRecord[depth]).xy;
      uint childNode = node.x + popcount8((node.y & 255u) & ((1u << octant) - 1u));
      stackRecord[child] = childNode;
      stackMask[child] = fetchTexel(uOctree, childNode).y & 255u;
#endif
      if (stopsHere(child, size, span.x)) { hitDepth = child; hitCorner = corner; hitSize = size; break; }
      stackOrigin[child] = corner;
      stackPending[child] = childrenAlongRay(corner, size * 0.5, span, origin, direction, inverseDirection);
      depth = child;
    }
  }

  vec3 color = vec3(0.071, 0.082, 0.102);
  if (hitDepth >= 0) {
#ifdef LDO
#if LOOKUP == 2
    color = vec3(0.54);
#else
#if LOOKUP == 1
    uint voxel = resolveVoxelWithTable(hitDepth, order);
#else
    uint voxel = resolveVoxel(hitDepth, order);
#endif
    color = texelFetch(uVoxelColors, ivec2(int(voxel & 2047u), int(voxel >> 11u)), 0).rgb;
#endif
#else
    uint packedColor = fetchTexel(uOctree, stackRecord[hitDepth]).y;
    color = vec3(float((packedColor >> 8u) & 255u), float((packedColor >> 16u) & 255u), float(packedColor >> 24u)) / 255.0;
#endif
    if (uFaceShading) {
      vec3 near = (hitCorner - origin) * inverseDirection, far = (hitCorner + hitSize - origin) * inverseDirection, low = min(near, far);
      color *= (low.x >= low.y && low.x >= low.z) ? 0.8 : (low.y >= low.z ? 1.0 : 0.64);
    }
  }
  if (uView == 1) color = heat(float(iterations), 24.0 + 4.0 * float(uTreeDepth));
  else if (uView == 2 && hitDepth >= 0) color = heat(float(backtrackSteps), 6.0);
  outColor = vec4(color, 1.0);
}`;
