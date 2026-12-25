/**
 * Turns a smooth picture into a few inks: every point takes one of the two inks
 * that mix to its colour, in a fixed pattern. The table says which two and how
 * much of the lighter one. It was made together with the pictures.
 */
import tableUrl from "./inks.png";

/** The inks of the winter night, as they stand in the table. */
const INKS =
  "05070e0a1020101b34192a4b243c6432517f456b9a5f89b380a6c8a6c4dbcbdeeaedf5f7" + // snow
  "16121f29213442354a604f60846f79aa9596cebdb6" + // dusk
  "2a12084d23107a3b16a8581dd07e2beca545fbcb75fee8abfff9e0" + // lamps
  "23060a480c1276151aa62424cf3d2fea6a4af7a27e" + // red
  "150d0a2a191244291b623e27825738a5774ec79d6e" + // wood
  "07181a0e2c2c1947412d68594e8d7780b399badabf" + // pine
  "0b0d12151922222834333b4a4a5365697386"; // wool

const step = (x: number, y: number) => (x << 1) ^ (y * 3);
/** How far a point of the eight by eight pattern is on, from 0 to 1. Where the table asks for more, the lighter ink is taken. */
export const cell = (x: number, y: number): number => (step(x & 1, y & 1) * 16 + step((x >> 1) & 1, (y >> 1) & 1) * 4 + step((x >> 2) & 1, (y >> 2) & 1) + 0.5) / 64;

const CORNERS = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }`;
const POINT = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D film, was, table, inks;
uniform ivec2 at, size;
uniform float mixed;
out vec4 ink;
int s(ivec2 p) { return (p.x << 1) ^ (p.y * 3); }
void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), size.y - 1 - int(gl_FragCoord.y)) + at;
  ivec2 from = ivec2(min(p.x, 2 * textureSize(film, 0).x - 1 - p.x), p.y);
  vec3 c = texelFetch(film, from, 0).rgb;
  if (mixed < 1.) c = mix(texelFetch(was, from, 0).rgb, c, mixed);
  ivec3 q = ivec3(c * 39. + .5);
  int k = (q.r * 40 + q.g) * 40 + q.b;
  vec3 t = texelFetch(table, ivec2(k & 255, k >> 8), 0).rgb * 255.;
  float cell = (float(s(p & 1) * 16 + s((p >> 1) & 1) * 4 + s((p >> 2) & 1)) + .5) / 64.;
  ink = vec4(texelFetch(inks, ivec2(int((t.b > cell * 255. ? t.g : t.r) + .5), 0), 0).rgb, 1.);
}`;

export interface Ink {
  /** Draws the part of the picture that is in the window. mixed: how much of the new picture is there yet, from 0 to 1. */
  draw(film: TexImageSource, part: { x: number; y: number; cols: number; rows: number }, mixed?: number): void;
  /** What was drawn last becomes the picture that the next one grows out of. */
  keep(): void;
  readonly gone: boolean;
  end(): void;
}

const picture = (url: string) =>
  new Promise<HTMLImageElement>((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => no(new Error("The table of inks did not load."));
    i.src = url;
  });

/** null: this browser cannot draw it. The film is then shown as it is. */
export async function inkOn(canvas: HTMLCanvasElement): Promise<Ink | null> {
  const table = await picture(tableUrl);
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [kind, text] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, POINT]] as const) {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  // Asking too early makes the whole page wait for the graphics driver.
  const later = gl.getExtension("KHR_parallel_shader_compile");
  while (later && !gl.isContextLost() && !gl.getProgramParameter(program, later.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 15));
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const texture = (unit: number, name: string) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.NEAREST);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE);
    if (name) gl.uniform1i(gl.getUniformLocation(program, name), unit);
    return t;
  };
  const films = [texture(0, ""), texture(1, "")];
  texture(2, "table");
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, table);
  texture(3, "inks");
  const inks = Uint8Array.from(INKS.match(/../g)!, (h) => parseInt(h, 16));
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, inks.length / 3, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, inks);
  const [film, was, at, size, mix] = ["film", "was", "at", "size", "mixed"].map((n) => gl.getUniformLocation(program, n));
  let now = 0;
  let gone = false;
  canvas.addEventListener("webglcontextlost", () => (gone = true));
  return {
    draw(source, part, mixed = 1) {
      if (canvas.width !== part.cols || canvas.height !== part.rows) {
        canvas.width = part.cols;
        canvas.height = part.rows;
        gl.viewport(0, 0, part.cols, part.rows);
      }
      gl.activeTexture(gl.TEXTURE0 + now);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1i(film!, now);
      gl.uniform1i(was!, 1 - now);
      gl.uniform2i(at!, part.x, part.y);
      gl.uniform2i(size!, part.cols, part.rows);
      gl.uniform1f(mix!, mixed);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    keep() {
      now = 1 - now;
    },
    get gone() {
      return gone;
    },
    end() {
      for (const t of films) gl.deleteTexture(t);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
