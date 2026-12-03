/**
 * WebGL2 helpers: programs, integer data textures, GPU timing.
 *
 * Data textures are 2048 texels wide; element i lives at texel (i % 2048, i / 2048), which the
 * shaders read with texelFetch (no filtering, exact integers).
 */
export const DATA_TEXTURE_WIDTH = 2048;

export function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
    return shader;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentSource));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? "program link failed");
  return program;
}

/** All active uniform locations of a program, by name. */
export function uniformLocations(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
): Record<string, WebGLUniformLocation> {
  const locations: Record<string, WebGLUniformLocation> = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let index = 0; index < count; index++) {
    const name = gl.getActiveUniform(program, index)!.name.replace(/\[0\]$/, "");
    locations[name] = gl.getUniformLocation(program, name)!;
  }
  return locations;
}

export type DataTextureFormat = "uint4" | "uint2" | "rgba8";

/** Uploads `data` (4 or 2 uint32s, or 4 bytes, per texel) as a 2048-wide texture. */
export function createDataTexture(
  gl: WebGL2RenderingContext,
  format: DataTextureFormat,
  data: Uint32Array | Uint8Array,
  texelCount: number,
): WebGLTexture {
  const rows = Math.max(1, Math.ceil(texelCount / DATA_TEXTURE_WIDTH));
  const componentsPerTexel = format === "uint2" ? 2 : 4;
  const padded =
    format === "rgba8"
      ? new Uint8Array(DATA_TEXTURE_WIDTH * rows * 4)
      : new Uint32Array(DATA_TEXTURE_WIDTH * rows * componentsPerTexel);
  padded.set(data.subarray(0, Math.min(data.length, padded.length)));
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  if (format === "uint4")
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      DATA_TEXTURE_WIDTH,
      rows,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      padded,
    );
  else if (format === "uint2")
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG32UI,
      DATA_TEXTURE_WIDTH,
      rows,
      0,
      gl.RG_INTEGER,
      gl.UNSIGNED_INT,
      padded,
    );
  else
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, DATA_TEXTURE_WIDTH, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, padded);
  return texture;
}

/** GLSL helper shared by shaders that read data textures. */
export const GLSL_FETCH = `
uvec4 fetchTexel(highp usampler2D data, uint index) {
  return texelFetch(data, ivec2(int(index & 2047u), int(index >> 11u)), 0);
}
uint component(uvec4 texel, uint index) {
  return index == 0u ? texel.x : index == 1u ? texel.y : index == 2u ? texel.z : texel.w;
}`;

/** Measures GPU time of draw calls with EXT_disjoint_timer_query_webgl2 when available. */
export class GpuTimer {
  private readonly extension: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly pending: { query: WebGLQuery; tag: string }[] = [];

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.extension = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }

  get available(): boolean {
    return this.extension !== null;
  }

  /** Runs `draw` inside a timer query tagged with `tag` (results arrive frames later; see poll()). */
  measure(draw: () => void, tag = ""): void {
    if (!this.extension) return draw();
    const query = this.gl.createQuery()!;
    this.gl.beginQuery(this.extension.TIME_ELAPSED_EXT, query);
    draw();
    this.gl.endQuery(this.extension.TIME_ELAPSED_EXT);
    this.pending.push({ query, tag });
  }

  /** Finished measurements since the last call, oldest first, each with the tag it was taken under. */
  poll(): { tag: string; milliseconds: number }[] {
    const gl = this.gl;
    const results: { tag: string; milliseconds: number }[] = [];
    while (this.extension && this.pending.length) {
      const { query, tag } = this.pending[0];
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!gl.getParameter(this.extension.GPU_DISJOINT_EXT))
        results.push({ tag, milliseconds: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 });
      gl.deleteQuery(query);
    }
    return results;
  }
}
