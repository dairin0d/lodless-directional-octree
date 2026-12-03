/**
 * Orbit camera with orthographic or perspective projection, and the per-frame quantities the
 * renderers need: screen projection, rays, and screen rectangles of octree nodes.
 *
 * Conventions: world is Y-up; screen x grows right, screen y grows DOWN (canvas pixels).
 * The orthographic view shows the same height at the target as the perspective view does
 * (2 · distance · tan(fov / 2)), so zooming means the same in both.
 */
export type Projection = "orthographic" | "perspective";
export type Vec3 = [number, number, number];

export class OrbitCamera {
  target: Vec3 = [64, 64, 64];
  yaw = 0.75;
  pitch = 0.55;
  distance = 300;
  fovYDegrees = 50;
  projection: Projection = "orthographic";

  /** Frames a cube of `size` voxels. */
  reset(size: number): void {
    this.target = [size / 2, size * 0.4, size / 2];
    this.yaw = 0.75;
    this.pitch = 0.55;
    this.distance = size * 2.2;
  }

  orbit(deltaYaw: number, deltaPitch: number): void {
    this.yaw += deltaYaw;
    this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch + deltaPitch));
  }

  /** Moves the target in the view plane by a screen-space offset in pixels. */
  pan(frame: CameraFrame, deltaX: number, deltaY: number): void {
    const unitsPerPixel = frame.viewHeightAtTarget / frame.height;
    for (let axis = 0; axis < 3; axis++) {
      this.target[axis] += (-deltaX * frame.right[axis] + deltaY * frame.up[axis]) * unitsPerPixel;
    }
  }

  frame(width: number, height: number): CameraFrame {
    return new CameraFrame(this, width, height);
  }
}

export class CameraFrame {
  readonly projection: Projection;
  readonly eye: Vec3;
  /** Unit vectors: viewing direction, screen right, screen up. */
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly tanHalfFov: number;
  /** World height visible at the target distance. */
  readonly viewHeightAtTarget: number;
  /** Orthographic: pixels per world unit. Perspective: pixels per world unit at distance 1. */
  readonly pixelsPerUnit: number;
  readonly near = 0.5;

  constructor(
    camera: OrbitCamera,
    readonly width: number,
    readonly height: number,
  ) {
    this.projection = camera.projection;
    const cosPitch = Math.cos(camera.pitch);
    const offset: Vec3 = [
      cosPitch * Math.sin(camera.yaw),
      Math.sin(camera.pitch),
      cosPitch * Math.cos(camera.yaw),
    ];
    this.eye = [0, 1, 2].map((axis) => camera.target[axis] + camera.distance * offset[axis]) as Vec3;
    this.forward = offset.map((component) => -component) as Vec3;
    this.right = normalize([-this.forward[2], 0, this.forward[0]]); // forward × world up
    this.up = cross(this.right, this.forward);
    this.tanHalfFov = Math.tan((camera.fovYDegrees * Math.PI) / 360);
    this.viewHeightAtTarget = 2 * camera.distance * this.tanHalfFov;
    this.pixelsPerUnit =
      this.projection === "orthographic" ? height / this.viewHeightAtTarget : height / 2 / this.tanHalfFov;
  }

  /** Distance of a point in front of the eye, measured along the viewing direction. */
  viewDepth(x: number, y: number, z: number): number {
    return (
      (x - this.eye[0]) * this.forward[0] +
      (y - this.eye[1]) * this.forward[1] +
      (z - this.eye[2]) * this.forward[2]
    );
  }

  /** Screen position (pixels) of a world point; perspective points must be in front of the eye. */
  project(x: number, y: number, z: number, out: { x: number; y: number }): void {
    const dx = x - this.eye[0];
    const dy = y - this.eye[1];
    const dz = z - this.eye[2];
    const scale =
      this.projection === "orthographic" ? this.pixelsPerUnit : this.pixelsPerUnit / this.viewDepth(x, y, z);
    out.x = this.width / 2 + (dx * this.right[0] + dy * this.right[1] + dz * this.right[2]) * scale;
    out.y = this.height / 2 - (dx * this.up[0] + dy * this.up[1] + dz * this.up[2]) * scale;
  }

  /**
   * Direction from a point toward the viewer: what orderForViewDirection() expects.
   * Orthographic: the same everywhere. Perspective: from the point to the eye.
   */
  towardViewer(x: number, y: number, z: number, out: number[]): void {
    if (this.projection === "orthographic") {
      out[0] = -this.forward[0];
      out[1] = -this.forward[1];
      out[2] = -this.forward[2];
    } else {
      out[0] = this.eye[0] - x;
      out[1] = this.eye[1] - y;
      out[2] = this.eye[2] - z;
    }
  }

  /**
   * Screen bounding rectangle of the cube [min, min + size]³, in pixels (fractional).
   * Returns false when the cube is entirely behind the near plane. For a perspective cube that
   * crosses the near plane, the rectangle is the whole screen and `rect.crossesNearPlane` is set.
   */
  cubeRect(minX: number, minY: number, minZ: number, size: number, rect: ScreenRect): boolean {
    rect.crossesNearPlane = false;
    if (this.projection === "orthographic") {
      // The projection is affine: center ± half the cube's extent along each screen axis.
      this.project(minX + size / 2, minY + size / 2, minZ + size / 2, scratchPoint);
      const half = (size / 2) * this.pixelsPerUnit;
      const extentX = half * (Math.abs(this.right[0]) + Math.abs(this.right[1]) + Math.abs(this.right[2]));
      const extentY = half * (Math.abs(this.up[0]) + Math.abs(this.up[1]) + Math.abs(this.up[2]));
      rect.left = scratchPoint.x - extentX;
      rect.right = scratchPoint.x + extentX;
      rect.top = scratchPoint.y - extentY;
      rect.bottom = scratchPoint.y + extentY;
      return true;
    }
    let behind = 0;
    for (let corner = 0; corner < 8; corner++) {
      if (
        this.viewDepth(
          minX + (corner & 1) * size,
          minY + ((corner >> 1) & 1) * size,
          minZ + ((corner >> 2) & 1) * size,
        ) < this.near
      )
        behind++;
    }
    if (behind === 8) return false;
    if (behind > 0) {
      rect.crossesNearPlane = true;
      rect.left = rect.top = -Infinity;
      rect.right = rect.bottom = Infinity;
      return true;
    }
    rect.left = rect.top = Infinity;
    rect.right = rect.bottom = -Infinity;
    for (let corner = 0; corner < 8; corner++) {
      this.project(
        minX + (corner & 1) * size,
        minY + ((corner >> 1) & 1) * size,
        minZ + ((corner >> 2) & 1) * size,
        scratchPoint,
      );
      rect.left = Math.min(rect.left, scratchPoint.x);
      rect.right = Math.max(rect.right, scratchPoint.x);
      rect.top = Math.min(rect.top, scratchPoint.y);
      rect.bottom = Math.max(rect.bottom, scratchPoint.y);
    }
    return true;
  }

  /** Origin and unit direction of the ray through pixel center (px, py) (screen y down). */
  ray(px: number, py: number, origin: number[], direction: number[]): void {
    const ndcX = ((px + 0.5) / this.width) * 2 - 1;
    const ndcY = 1 - ((py + 0.5) / this.height) * 2;
    const halfHeight = this.projection === "orthographic" ? this.viewHeightAtTarget / 2 : this.tanHalfFov;
    const offsetX = ndcX * halfHeight * (this.width / this.height);
    const offsetY = ndcY * halfHeight;
    for (let axis = 0; axis < 3; axis++) {
      const sideways = offsetX * this.right[axis] + offsetY * this.up[axis];
      if (this.projection === "orthographic") {
        origin[axis] = this.eye[axis] + sideways;
        direction[axis] = this.forward[axis];
      } else {
        origin[axis] = this.eye[axis];
        direction[axis] = this.forward[axis] + sideways;
      }
    }
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    for (let axis = 0; axis < 3; axis++) direction[axis] /= length;
  }
}

export interface ScreenRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  crossesNearPlane: boolean;
}

export const newScreenRect = (): ScreenRect => ({
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
  crossesNearPlane: false,
});

const scratchPoint = { x: 0, y: 0 };

function normalize(vector: Vec3): Vec3 {
  const length = Math.hypot(...vector) || 1;
  return vector.map((component) => component / length) as Vec3;
}

function cross(first: Vec3, second: Vec3): Vec3 {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}
