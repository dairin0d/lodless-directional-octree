/**
 * A minimal CPU rasterizer for axis-aligned screen rectangles ("splats"), with a depth buffer.
 * Unwritten pixels have depth +Infinity, which doubles as the coverage mask for occlusion culling.
 */
import type { ScreenRect } from "./camera.ts";

/** Inclusive pixel bounds. */
export interface PixelBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export class SoftwareRasterizer {
  readonly colors: Uint32Array;
  readonly depths: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.colors = new Uint32Array(width * height);
    this.depths = new Float32Array(width * height);
  }

  clear(backgroundAbgr: number): void {
    this.colors.fill(backgroundAbgr);
    this.depths.fill(Infinity);
  }

  /**
   * Pixels whose centers lie inside the rectangle, clipped to the screen. A rectangle too small
   * to contain any pixel center still gets the pixel under its center, so sub-pixel nodes never
   * leave holes. Returns false if nothing is on screen.
   */
  pixelBounds(rect: ScreenRect, out: PixelBounds): boolean {
    let x0 = Math.ceil(rect.left - 0.5);
    let x1 = Math.floor(rect.right - 0.5);
    let y0 = Math.ceil(rect.top - 0.5);
    let y1 = Math.floor(rect.bottom - 0.5);
    if (x1 < x0) x0 = x1 = Math.floor((rect.left + rect.right) / 2);
    if (y1 < y0) y0 = y1 = Math.floor((rect.top + rect.bottom) / 2);
    out.x0 = Math.max(0, x0);
    out.y0 = Math.max(0, y0);
    out.x1 = Math.min(this.width - 1, x1);
    out.y1 = Math.min(this.height - 1, y1);
    return out.x0 <= out.x1 && out.y0 <= out.y1;
  }

  /** Writes pixels where `depth` is nearer than what is there (classic z-buffer). */
  fillDepthTested(bounds: PixelBounds, depth: number, colorAbgr: number): void {
    for (let y = bounds.y0; y <= bounds.y1; y++) {
      for (let pixel = y * this.width + bounds.x0, end = y * this.width + bounds.x1; pixel <= end; pixel++) {
        if (depth < this.depths[pixel]) {
          this.depths[pixel] = depth;
          this.colors[pixel] = colorAbgr;
        }
      }
    }
  }

  /** Writes only pixels nothing has been drawn to yet (front-to-back drawing: first write wins). */
  fillUncovered(bounds: PixelBounds, depth: number, colorAbgr: number): void {
    for (let y = bounds.y0; y <= bounds.y1; y++) {
      for (let pixel = y * this.width + bounds.x0, end = y * this.width + bounds.x1; pixel <= end; pixel++) {
        if (this.depths[pixel] === Infinity) {
          this.depths[pixel] = depth;
          this.colors[pixel] = colorAbgr;
        }
      }
    }
  }

  isFullyCovered(bounds: PixelBounds): boolean {
    for (let y = bounds.y0; y <= bounds.y1; y++) {
      for (let pixel = y * this.width + bounds.x0, end = y * this.width + bounds.x1; pixel <= end; pixel++) {
        if (this.depths[pixel] === Infinity) return false;
      }
    }
    return true;
  }
}
