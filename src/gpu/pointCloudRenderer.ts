/**
 * GPU renderer for the LDO-sorted point cloud (core/sortedPointCloud.ts).
 *
 * Modes:
 *   whole          every point, plain                          (an ordinary point cloud)
 *   prefix         the sorted prefix for each chunk's level, plain
 *   prefixLdoRule  the prefix, drawn with the LDO rule (snapped to nodes, order key)
 *   wholeLdoRule   every point, drawn with the LDO rule
 * Plain points use a voxel footprint (each point one voxel in size, as in any point cloud) or a
 * node footprint (x and y snapped to the chunk's level, own depth): see pointCloudShaders.ts.
 *
 * "Show differences" compares the image against a reference: the whole cloud drawn the same way,
 * or the whole cloud as plain voxel-sized points (full detail). Differing pixels are split into
 * holes (background where the reference has a point), extra pixels and other colors.
 *
 * Each chunk gets a level: the shallowest depth whose nodes are at most maxNodePixels on screen
 * (measured at the chunk's nearest point), or the fixed max depth when the limit is off.
 */
import type { LdoModel } from "../core/decoder.ts";
import type { SortedPointCloud } from "../core/sortedPointCloud.ts";
import type { CameraFrame } from "../render/camera.ts";
import type { DetailSettings } from "../render/splatRenderer.ts";
import { createProgram, uniformLocations } from "./glUtil.ts";
import { differenceFragmentShader, pointFragmentShader, pointVertexShader } from "./pointCloudShaders.ts";
import { FULLSCREEN_VERTEX_SHADER } from "./rayCasterShader.ts";

export type PointCloudMode = "whole" | "prefix" | "prefixLdoRule" | "wholeLdoRule";
export type PlainFootprint = "voxel" | "node";
export type DifferenceReference = "sameDrawing" | "fullDetail";

export interface PointCloudOptions {
  mode: PointCloudMode;
  plainFootprint: PlainFootprint;
  /** Compare with a reference image (null: don't). */
  differences: DifferenceReference | null;
}

/** Pixel comparison with the reference, in percent of the pixels covered in either image. */
export interface PixelDifferences {
  differing: number;
  /** Background here, a point in the reference. */
  holes: number;
  /** A point here, background in the reference. */
  extra: number;
  /** Covered in both, different colors. */
  otherColor: number;
  /** Pixels covered in either image (the 100%). */
  coveredPixels: number;
}

export interface PointCloudStats {
  pointsDrawn: number;
  chunksDrawn: number;
  /** Range of the levels chosen for the drawn chunks. */
  minLevel: number;
  maxLevel: number;
  /** Comparison with the reference image (only when differences are requested). */
  differences: PixelDifferences | null;
}

const BACKGROUND = [0.071, 0.082, 0.102, 1];

/** Offscreen targets: two color images (current and reference) and the depth buffers. */
interface Targets {
  width: number;
  height: number;
  colorTextures: [WebGLTexture, WebGLTexture];
  colorFramebuffers: [WebGLFramebuffer, WebGLFramebuffer];
  nodeDepthTexture: WebGLTexture;
  nodeDepthFramebuffer: WebGLFramebuffer;
  keyFramebuffer: WebGLFramebuffer;
  renderbuffers: WebGLRenderbuffer[];
}

export class GpuPointCloud {
  readonly supportsLdoRule: boolean;
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<string, WebGLUniformLocation>;
  private readonly differenceProgram: WebGLProgram;
  private readonly differenceUniforms: Record<string, WebGLUniformLocation>;
  private readonly vertexArray: WebGLVertexArrayObject;
  private readonly emptyVertexArray: WebGLVertexArrayObject;
  private readonly positionBuffer: WebGLBuffer;
  private readonly colorBuffer: WebGLBuffer;
  private readonly maxPointSize: number;
  private cloud: SortedPointCloud | null = null;
  private targets: Targets | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.supportsLdoRule = gl.getExtension("EXT_color_buffer_float") !== null;
    this.program = createProgram(gl, pointVertexShader, pointFragmentShader);
    this.uniforms = uniformLocations(gl, this.program);
    this.differenceProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, differenceFragmentShader);
    this.differenceUniforms = uniformLocations(gl, this.differenceProgram);
    this.maxPointSize = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1];

    this.positionBuffer = gl.createBuffer()!;
    this.colorBuffer = gl.createBuffer()!;
    this.vertexArray = gl.createVertexArray()!;
    gl.bindVertexArray(this.vertexArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindVertexArray(null);
    this.emptyVertexArray = gl.createVertexArray()!;
  }

  setCloud(cloud: SortedPointCloud, model: LdoModel, channel: number): void {
    this.cloud = cloud;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, cloud.positions, gl.STATIC_DRAW);
    this.setChannel(model, channel);
  }

  setChannel(model: LdoModel, channel: number): void {
    if (!this.cloud) return;
    const data = model.channelData[channel];
    const components = model.header.channels[channel].componentCount;
    const colors = new Uint8Array(this.cloud.pointCount * 4);
    this.cloud.voxels.forEach((voxel, point) => {
      for (let component = 0; component < 3; component++)
        colors[point * 4 + component] = data[voxel * components + Math.min(component, components - 1)];
      colors[point * 4 + 3] = 255;
    });
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
  }

  render(frame: CameraFrame, options: PointCloudOptions, detail: DetailSettings): PointCloudStats {
    const { mode, plainFootprint } = options;
    const gl = this.gl;
    const stats: PointCloudStats = {
      pointsDrawn: 0,
      chunksDrawn: 0,
      minLevel: Infinity,
      maxLevel: -Infinity,
      differences: null,
    };
    if (!this.cloud) return stats;
    const ldoRule = mode === "prefixLdoRule" || mode === "wholeLdoRule";
    if (ldoRule && !this.supportsLdoRule)
      throw new Error("the LDO rule needs EXT_color_buffer_float, which this browser lacks");
    const targets = this.ensureTargets(frame.width, frame.height);
    const plan = this.planChunks(frame, detail);

    const whole = mode !== "prefix" && mode !== "prefixLdoRule";
    this.drawPoints(frame, plan, { whole, ldoRule, plainFootprint }, 0, stats);
    if (options.differences) {
      const discard = { ...stats };
      const reference =
        options.differences === "sameDrawing"
          ? { whole: true, ldoRule, plainFootprint }
          : { whole: true, ldoRule: false, plainFootprint: "voxel" as const };
      this.drawPoints(frame, plan, reference, 1, discard);
      stats.differences = this.countDifferences(targets);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, frame.width, frame.height);
      gl.useProgram(this.differenceProgram);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, targets.colorTextures[0]);
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, targets.colorTextures[1]);
      gl.uniform1i(this.differenceUniforms.uCurrent, 5);
      gl.uniform1i(this.differenceUniforms.uReference, 6);
      gl.bindVertexArray(this.emptyVertexArray);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.colorFramebuffers[0]);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(
        0,
        0,
        frame.width,
        frame.height,
        0,
        0,
        frame.width,
        frame.height,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    return stats;
  }

  /** Level and point count of every chunk for this view (count 0 = skip). */
  private planChunks(
    frame: CameraFrame,
    detail: DetailSettings,
  ): { level: Int32Array; prefixCount: Uint32Array; totalCount: Uint32Array } {
    const cloud = this.cloud!;
    const levels = cloud.maxDepth + 1;
    const chunkSize = 2 ** (cloud.maxDepth - cloud.chunkDepth);
    const gridSize = 2 ** cloud.maxDepth;
    const footprintFactor = this.footprintFactor(frame);
    const level = new Int32Array(cloud.chunkCount);
    const prefixCount = new Uint32Array(cloud.chunkCount);
    const totalCount = new Uint32Array(cloud.chunkCount);
    for (let chunk = 0; chunk < cloud.chunkCount; chunk++) {
      const [x, y, z] = [
        cloud.chunkCorners[chunk * 3],
        cloud.chunkCorners[chunk * 3 + 1],
        cloud.chunkCorners[chunk * 3 + 2],
      ];
      let nearest = Infinity;
      let farthest = -Infinity;
      for (let corner = 0; corner < 8; corner++) {
        const depth = frame.viewDepth(
          x + (corner & 1) * chunkSize,
          y + ((corner >> 1) & 1) * chunkSize,
          z + ((corner >> 2) & 1) * chunkSize,
        );
        nearest = Math.min(nearest, depth);
        farthest = Math.max(farthest, depth);
      }
      if (frame.projection === "perspective" && farthest < frame.near) continue; // behind the camera
      const pixelsPerUnit =
        frame.projection === "orthographic"
          ? frame.pixelsPerUnit
          : frame.pixelsPerUnit / Math.max(nearest, frame.near);
      const chunkLevel = detail.limitByScreenSize
        ? Math.ceil(Math.log2((gridSize * pixelsPerUnit * footprintFactor) / detail.maxNodePixels))
        : detail.maxDepth;
      level[chunk] = Math.max(0, Math.min(cloud.maxDepth, chunkLevel));
      prefixCount[chunk] = cloud.prefixCounts[chunk * levels + level[chunk]];
      totalCount[chunk] = cloud.prefixCounts[chunk * levels + cloud.maxDepth];
    }
    return { level, prefixCount, totalCount };
  }

  /** How much wider than (size × pixels per unit) a cube's screen bounding box is. */
  private footprintFactor(frame: CameraFrame): number {
    const sum = (vector: number[]) => Math.abs(vector[0]) + Math.abs(vector[1]) + Math.abs(vector[2]);
    return Math.max(sum(frame.right), sum(frame.up));
  }

  /** Draws into color target `targetIndex` (0 = current, 1 = reference). */
  private drawPoints(
    frame: CameraFrame,
    plan: { level: Int32Array; prefixCount: Uint32Array; totalCount: Uint32Array },
    drawing: { whole: boolean; ldoRule: boolean; plainFootprint: PlainFootprint },
    targetIndex: 0 | 1,
    stats: PointCloudStats,
  ): void {
    const gl = this.gl;
    const cloud = this.cloud!;
    const targets = this.targets!;
    const uniforms = this.uniforms;
    const { whole, ldoRule } = drawing;
    gl.useProgram(this.program);
    gl.uniform1i(uniforms.uNodeFootprint, drawing.plainFootprint === "node" ? 1 : 0);
    gl.uniform3fv(uniforms.uEye, frame.eye);
    gl.uniform3fv(uniforms.uForward, frame.forward);
    gl.uniform3fv(uniforms.uRight, frame.right);
    gl.uniform3fv(uniforms.uUp, frame.up);
    gl.uniform1i(uniforms.uOrthographic, frame.projection === "orthographic" ? 1 : 0);
    gl.uniform1f(uniforms.uPixelsPerUnit, frame.pixelsPerUnit);
    gl.uniform1f(uniforms.uFootprintFactor, this.footprintFactor(frame));
    const gridSize = 2 ** cloud.maxDepth;
    const distanceToCenter = Math.hypot(...frame.eye.map((coordinate) => coordinate - gridSize / 2));
    gl.uniform1f(
      uniforms.uNear,
      frame.projection === "orthographic" ? -distanceToCenter - gridSize * 2 : frame.near,
    );
    gl.uniform1f(uniforms.uFar, distanceToCenter + gridSize * 2);
    gl.uniform1f(uniforms.uMaxPointSize, this.maxPointSize);
    gl.uniform2f(uniforms.uViewport, frame.width, frame.height);
    gl.uniform1i(uniforms.uTreeDepth, cloud.maxDepth);
    gl.uniform1i(uniforms.uNodeDepths, 7);
    gl.bindVertexArray(this.vertexArray);
    gl.viewport(0, 0, frame.width, frame.height);
    gl.enable(gl.DEPTH_TEST);

    const drawChunks = (pass: number) => {
      gl.uniform1i(uniforms.uPass, pass);
      for (let chunk = 0; chunk < cloud.chunkCount; chunk++) {
        const count = whole ? plan.totalCount[chunk] : plan.prefixCount[chunk];
        if (count === 0) continue;
        gl.uniform1i(uniforms.uLevel, plan.level[chunk]);
        gl.drawArrays(gl.POINTS, cloud.chunkStart[chunk], count);
        if (pass === 0 || pass === 3) {
          stats.pointsDrawn += count;
          stats.chunksDrawn++;
          stats.minLevel = Math.min(stats.minLevel, plan.level[chunk]);
          stats.maxLevel = Math.max(stats.maxLevel, plan.level[chunk]);
        }
      }
    };

    if (!ldoRule) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.colorFramebuffers[targetIndex]);
      gl.clearColor(BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      drawChunks(3);
    } else {
      // Pass 0: nearest node depth per pixel.
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.nodeDepthFramebuffer);
      gl.clearColor(-1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      drawChunks(0);
      // Pass 1: smallest order key among that node's points.
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, targets.nodeDepthTexture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.keyFramebuffer);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      drawChunks(1);
      // Pass 2: color of the point with that key.
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.colorFramebuffers[targetIndex]);
      gl.clearColor(BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.depthFunc(gl.EQUAL);
      gl.depthMask(false);
      drawChunks(2);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  /** Compares the current and reference images over the pixels covered in either. */
  private countDifferences(targets: Targets): PixelDifferences {
    const gl = this.gl;
    const read = (index: 0 | 1) => {
      const pixels = new Uint8Array(targets.width * targets.height * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, targets.colorFramebuffers[index]);
      gl.readPixels(0, 0, targets.width, targets.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return new Uint32Array(pixels.buffer);
    };
    const current = read(0);
    const reference = read(1);
    const background = current[0] === reference[0] ? current[0] : -1;
    let covered = 0;
    let holes = 0;
    let extra = 0;
    let otherColor = 0;
    for (let pixel = 0; pixel < current.length; pixel++) {
      const here = current[pixel];
      const there = reference[pixel];
      if (here === background && there === background) continue;
      covered++;
      if (here === there) continue;
      if (here === background) holes++;
      else if (there === background) extra++;
      else otherColor++;
    }
    const percent = (count: number) => (covered ? (100 * count) / covered : 0);
    return {
      differing: percent(holes + extra + otherColor),
      holes: percent(holes),
      extra: percent(extra),
      otherColor: percent(otherColor),
      coveredPixels: covered,
    };
  }

  private ensureTargets(width: number, height: number): Targets {
    if (this.targets && this.targets.width === width && this.targets.height === height) return this.targets;
    const gl = this.gl;
    if (this.targets) {
      const old = this.targets;
      [...old.colorTextures, old.nodeDepthTexture].forEach((texture) => gl.deleteTexture(texture));
      [...old.colorFramebuffers, old.nodeDepthFramebuffer, old.keyFramebuffer].forEach((framebuffer) =>
        gl.deleteFramebuffer(framebuffer),
      );
      old.renderbuffers.forEach((renderbuffer) => gl.deleteRenderbuffer(renderbuffer));
    }
    const texture = (internalFormat: number) => {
      const created = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, created);
      gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return created;
    };
    const renderbuffer = (internalFormat: number) => {
      const created = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, created);
      gl.renderbufferStorage(gl.RENDERBUFFER, internalFormat, width, height);
      return created;
    };
    const framebuffer = (color: WebGLTexture | null, depth: WebGLRenderbuffer) => {
      const created = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, created);
      if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
      else gl.drawBuffers([gl.NONE]);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      return created;
    };
    const colorTextures: [WebGLTexture, WebGLTexture] = [texture(gl.RGBA8), texture(gl.RGBA8)];
    const nodeDepthTexture = this.supportsLdoRule ? texture(gl.R32F) : texture(gl.RGBA8);
    const nodeDepthBuffer = renderbuffer(gl.DEPTH_COMPONENT24);
    const keyDepthBuffer = renderbuffer(gl.DEPTH_COMPONENT32F);
    this.targets = {
      width,
      height,
      colorTextures,
      colorFramebuffers: [
        framebuffer(colorTextures[0], keyDepthBuffer),
        framebuffer(colorTextures[1], keyDepthBuffer),
      ],
      nodeDepthTexture,
      nodeDepthFramebuffer: framebuffer(nodeDepthTexture, nodeDepthBuffer),
      keyFramebuffer: framebuffer(null, keyDepthBuffer),
      renderbuffers: [nodeDepthBuffer, keyDepthBuffer],
    };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return this.targets;
  }
}
