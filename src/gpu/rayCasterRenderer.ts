/**
 * GPU ray caster: uploads the tables (gpuTables.ts) and draws one full-screen triangle with the
 * ray-casting fragment shader, either the LDO version or the averaged-octree version.
 */
import type { LdoModel } from "../core/decoder.ts";
import { stepTableFor } from "../core/stepTable.ts";
import type { VoxelLookup } from "../render/treeCursors.ts";
import type { Octree } from "../core/octree.ts";
import type { CameraFrame } from "../render/camera.ts";
import type { DetailSettings } from "../render/splatRenderer.ts";
import { createDataTexture, createProgram, uniformLocations } from "./glUtil.ts";
import { packGpuTables, packVoxelColors, type GpuTables } from "./gpuTables.ts";
import { FULLSCREEN_VERTEX_SHADER, MAX_GPU_DEPTH, rayCasterFragmentShader } from "./rayCasterShader.ts";

export interface RayCastSettings extends DetailSettings {
  useLdo: boolean;
  faceShading: boolean;
  /** 0 color, 1 heat map of traversal iterations, 2 heat map of backtrack steps. */
  view: number;
  /** How the LDO version finds the hit node's voxel. */
  lookup: VoxelLookup;
  /** LDO descent through the compact child table (one fetch per step down; see gpuTables.ts). */
  compactDescent: boolean;
}

const LOOKUP_VARIANT: Record<VoxelLookup, number> = { walkUp: 0, stepTable: 1, skip: 2 };

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation>;
}

export class GpuRayCaster {
  /** Compiled on first use: "averaged", or "ldo" + lookup variant (0–2) + "c" for the compact descent. */
  private readonly programs = new Map<string, Program>();
  private readonly vertexArray: WebGLVertexArrayObject;
  private textures: WebGLTexture[] = [];
  private tables: GpuTables | null = null;
  private model: LdoModel | null = null;
  private octree: Octree | null = null;
  private channel = 0;
  /** True when the tables include step rows (built on first use of the step-table lookup). */
  private withSteps = false;
  /** False when the model's step table has too many rows for 16-bit row ids. */
  stepTableFits = true;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.programFor({ useLdo: true, lookup: "walkUp", compactDescent: false });
    this.programFor({ useLdo: false, lookup: "walkUp", compactDescent: false });
    this.vertexArray = gl.createVertexArray()!;
  }

  private programFor(settings: { useLdo: boolean; lookup: VoxelLookup; compactDescent: boolean }): Program {
    const lookup = this.effectiveLookup(settings.lookup);
    const compact = settings.useLdo && settings.compactDescent;
    const key = settings.useLdo ? `ldo${LOOKUP_VARIANT[lookup]}${compact ? "c" : ""}` : "averaged";
    let entry = this.programs.get(key);
    if (!entry) {
      const gl = this.gl;
      const program = createProgram(
        gl,
        FULLSCREEN_VERTEX_SHADER,
        rayCasterFragmentShader(settings.useLdo, LOOKUP_VARIANT[lookup], compact),
      );
      entry = { program, uniforms: uniformLocations(gl, program) };
      this.programs.set(key, entry);
    }
    return entry;
  }

  /** Without rows (too many for 16-bit ids) the step-table mode falls back to the walk-up. */
  private effectiveLookup(lookup: VoxelLookup): VoxelLookup {
    return lookup === "stepTable" && this.tables && this.withSteps && !this.tables.stepRows
      ? "walkUp"
      : lookup;
  }

  /** Builds what `settings` need (step rows, shader variant) ahead of a timed render. */
  prepare(settings: RayCastSettings): void {
    if (!this.model) return;
    if (settings.useLdo && settings.lookup === "stepTable" && !this.withSteps)
      this.setModel(this.model, this.octree!, this.channel, true);
    this.programFor(settings);
  }

  /** Texture memory in bytes, for the stats panel. */
  get memory(): {
    ldoBytes: number;
    octreeBytes: number;
    records: number;
    partitions: number;
    stepRowBytes: number;
    descentBytes: number;
  } | null {
    if (!this.tables || !this.model) return null;
    const tables = this.tables;
    return {
      ldoBytes:
        tables.records.byteLength +
        tables.partitions.byteLength +
        tables.lookups.byteLength +
        this.model.voxelCount * 4,
      octreeBytes: tables.octree.byteLength,
      records: tables.recordCount,
      partitions: tables.distinctPartitions,
      stepRowBytes: tables.stepRows?.byteLength ?? 0,
      descentBytes: tables.descent.byteLength,
    };
  }

  setModel(model: LdoModel, octree: Octree, channel: number, withSteps = false): void {
    if (model.maxDepth > MAX_GPU_DEPTH)
      throw new Error(`the GPU ray caster supports depth ≤ ${MAX_GPU_DEPTH}`);
    const gl = this.gl;
    for (const texture of this.textures) gl.deleteTexture(texture);
    Object.assign(this, { model, octree, channel, withSteps });
    this.tables = packGpuTables(model, octree, withSteps ? stepTableFor(model) : null);
    this.stepTableFits = !withSteps || this.tables.stepRows !== null;
    const tables = this.tables;
    gl.activeTexture(gl.TEXTURE0);
    const records = createDataTexture(gl, "uint4", tables.records, tables.records.length / 4);
    gl.activeTexture(gl.TEXTURE1);
    const partitions = createDataTexture(gl, "uint4", tables.partitions, tables.partitionTexels);
    gl.activeTexture(gl.TEXTURE2);
    const lookups = createDataTexture(gl, "uint4", tables.lookups, tables.lookups.length / 4);
    gl.activeTexture(gl.TEXTURE3);
    const octreeTexture = createDataTexture(gl, "uint2", tables.octree, octree.nodeCount);
    this.textures = [records, partitions, lookups, octreeTexture];
    this.setChannel(channel);
    // A one-texel stand-in keeps the sampler bound when there are no rows.
    const stepRows = tables.stepRows ?? new Uint32Array(4);
    gl.activeTexture(gl.TEXTURE5);
    this.textures[5] = createDataTexture(gl, "uint4", stepRows, stepRows.length / 4);
    gl.activeTexture(gl.TEXTURE6);
    this.textures[6] = createDataTexture(gl, "uint4", tables.descent, tables.descent.length / 4);
  }

  setChannel(channel: number): void {
    if (!this.model) return;
    this.channel = channel;
    const gl = this.gl;
    if (this.textures[4]) gl.deleteTexture(this.textures[4]);
    gl.activeTexture(gl.TEXTURE4);
    this.textures[4] = createDataTexture(
      gl,
      "rgba8",
      packVoxelColors(this.model, channel),
      this.model.voxelCount,
    );
  }

  /** Draws into the bound framebuffer; `scissorX/Width` limit drawing to a vertical strip (split view). */
  render(frame: CameraFrame, settings: RayCastSettings, scissorX = 0, scissorWidth = frame.width): void {
    if (!this.tables || !this.model) return;
    this.prepare(settings);
    const gl = this.gl;
    const { program, uniforms } = this.programFor(settings);
    gl.useProgram(program);
    this.textures.forEach((texture, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
    const setInt = (name: string, value: number) => uniforms[name] && gl.uniform1i(uniforms[name], value);
    const setFloat = (name: string, value: number) => uniforms[name] && gl.uniform1f(uniforms[name], value);
    const setVec3 = (name: string, value: number[]) => uniforms[name] && gl.uniform3fv(uniforms[name], value);
    setInt("uRecords", 0);
    setInt("uPartitions", 1);
    setInt("uLookups", 2);
    setInt("uOctree", 3);
    setInt("uVoxelColors", 4);
    setInt("uStepRows", 5);
    setInt("uDescent", 6);
    setVec3("uEye", frame.eye);
    setVec3("uForward", frame.forward);
    setVec3("uRight", frame.right);
    setVec3("uUp", frame.up);
    if (uniforms.uViewport) gl.uniform2f(uniforms.uViewport, frame.width, frame.height);
    setInt("uOrthographic", frame.projection === "orthographic" ? 1 : 0);
    setFloat(
      "uViewHalfHeight",
      frame.projection === "orthographic" ? frame.viewHeightAtTarget / 2 : frame.tanHalfFov,
    );
    setFloat("uPixelsPerUnit", frame.pixelsPerUnit);
    setInt("uLimitByScreenSize", settings.limitByScreenSize ? 1 : 0);
    setFloat("uMaxNodePixels", settings.maxNodePixels);
    setInt("uMaxDepthSetting", settings.maxDepth);
    setInt("uTreeDepth", this.model.maxDepth);
    setFloat("uGridSize", 2 ** this.model.maxDepth);
    if (uniforms.uRootSegmentStart) gl.uniform1ui(uniforms.uRootSegmentStart, this.tables.rootSegmentStart);
    setInt("uFaceShading", settings.faceShading ? 1 : 0);
    setInt("uView", settings.view);

    gl.viewport(0, 0, frame.width, frame.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(scissorX, 0, scissorWidth, frame.height);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
  }
}
