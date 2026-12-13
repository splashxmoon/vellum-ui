/*
 * One pipeline draws everything. Each instance is a quad with a signed-distance rounded rect:
 *   mode 0  solid box: fill + border, antialiased at device-pixel scale; with softness > 0 a blurred shadow
 *   mode 1  glyph: coverage from the single-channel atlas, tinted with the fill colour
 *   mode 2  image: premultiplied RGBA texture, clipped to the rounded rect
 *   mode 3  box shadow: blurred (or crisp, for focus rings) rounded rect with its box cut out
 * Every instance carries its own clip rect, so clipping never splits a batch.
 */

export const WGSL = /* wgsl */ `
struct Uniforms { viewport: vec2f, dpr: f32, pad: f32 };
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct Inst {
  @location(0) rect: vec4f,
  @location(1) fill: vec4f,
  @location(2) border: vec4f,
  @location(3) radii: vec4f,
  @location(4) params: vec4f,
  @location(5) uv: vec4f,
  @location(6) clip: vec4f,
};

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) world: vec2f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) half: vec2f,
  @location(4) @interpolate(flat) fill: vec4f,
  @location(5) @interpolate(flat) border: vec4f,
  @location(6) @interpolate(flat) radii: vec4f,
  @location(7) @interpolate(flat) params: vec4f,
  @location(8) @interpolate(flat) clip: vec4f,
  @location(9) @interpolate(flat) box: vec4f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, i: Inst) -> VOut {
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
                                vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let c = corners[vi];
  // Solid and shadow quads grow by the blur radius plus a pixel so edges can antialias.
  let textured = i.params.z > 0.5 && i.params.z < 2.5;
  let grow = select(i.params.y + 1.0, 0.0, textured);
  let world = i.rect.xy - vec2f(grow) + c * (i.rect.zw + vec2f(grow * 2.0));
  var o: VOut;
  o.pos = vec4f(world.x / u.viewport.x * 2.0 - 1.0, 1.0 - world.y / u.viewport.y * 2.0, 0.0, 1.0);
  o.world = world;
  o.local = world - (i.rect.xy + i.rect.zw * 0.5);
  o.half = i.rect.zw * 0.5;
  o.uv = mix(i.uv.xy, i.uv.zw, (world - i.rect.xy) / max(i.rect.zw, vec2f(1e-5)));
  o.fill = i.fill;
  o.border = i.border;
  o.radii = i.radii;
  o.params = i.params;
  o.clip = i.clip;
  o.box = i.uv;
  return o;
}

fn sdRoundRect(p: vec2f, b: vec2f, r4: vec4f) -> f32 {
  var r = select(select(r4.w, r4.x, p.y < 0.0), select(r4.z, r4.y, p.y < 0.0), p.x >= 0.0);
  r = min(r, min(b.x, b.y));
  let q = abs(p) - b + vec2f(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0))) - r;
}

@fragment
fn fs(v: VOut) -> @location(0) vec4f {
  let t = textureSample(tex, samp, v.uv);
  if (v.world.x < v.clip.x || v.world.y < v.clip.y || v.world.x >= v.clip.z || v.world.y >= v.clip.w) {
    discard;
  }
  let mode = v.params.z;
  if (mode > 2.5) {
    // Shadow, minus the box it belongs to (box rect in v.box, box radii in v.border).
    let d = sdRoundRect(v.local, v.half, v.radii);
    let soft = v.params.y;
    var a = clamp(0.5 - d * u.dpr, 0.0, 1.0);
    if (soft > 0.0) { a = 1.0 - smoothstep(-soft, soft, d); }
    let db = sdRoundRect(v.world - (v.box.xy + v.box.zw * 0.5), v.box.zw * 0.5, v.border);
    let inner = clamp(0.5 - db * u.dpr, 0.0, 1.0);
    // Crisp rings subtract coverage (a product would leak along shared antialiased edges).
    if (soft > 0.0) { return v.fill * a * (1.0 - inner); }
    return v.fill * max(a - inner, 0.0);
  }
  if (mode > 1.5) {
    let d = sdRoundRect(v.local, v.half, v.radii);
    return t * v.fill * clamp(0.5 - d * u.dpr, 0.0, 1.0);
  }
  if (mode > 0.5) {
    return v.fill * t.r;
  }
  let d = sdRoundRect(v.local, v.half, v.radii);
  let soft = v.params.y;
  if (soft > 0.0) {
    return v.fill * (1.0 - smoothstep(-soft, soft, d));
  }
  let cov = clamp(0.5 - d * u.dpr, 0.0, 1.0);
  let bw = v.params.x;
  if (bw > 0.0) {
    let inner = clamp(0.5 - (d + bw) * u.dpr, 0.0, 1.0);
    // Like CSS: the background runs under the border, and the border is painted over it.
    let over = v.border + v.fill * (1.0 - v.border.a);
    return mix(over, v.fill, inner) * cov;
  }
  return v.fill * cov;
}
`;

export const GLSL_VERTEX = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 u_viewport;
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_fill;
layout(location = 2) in vec4 a_border;
layout(location = 3) in vec4 a_radii;
layout(location = 4) in vec4 a_params;
layout(location = 5) in vec4 a_uv;
layout(location = 6) in vec4 a_clip;
out vec2 v_local;
out vec2 v_world;
out vec2 v_uv;
flat out vec2 v_half;
flat out vec4 v_fill;
flat out vec4 v_border;
flat out vec4 v_radii;
flat out vec4 v_params;
flat out vec4 v_clip;
flat out vec4 v_box;
const vec2 CORNERS[6] = vec2[6](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
                                vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0));
void main() {
  vec2 c = CORNERS[gl_VertexID];
  float grow = (a_params.z > 0.5 && a_params.z < 2.5) ? 0.0 : a_params.y + 1.0;
  vec2 world = a_rect.xy - vec2(grow) + c * (a_rect.zw + vec2(grow * 2.0));
  gl_Position = vec4(world.x / u_viewport.x * 2.0 - 1.0, 1.0 - world.y / u_viewport.y * 2.0, 0.0, 1.0);
  v_world = world;
  v_local = world - (a_rect.xy + a_rect.zw * 0.5);
  v_half = a_rect.zw * 0.5;
  v_uv = mix(a_uv.xy, a_uv.zw, (world - a_rect.xy) / max(a_rect.zw, vec2(1e-5)));
  v_fill = a_fill;
  v_border = a_border;
  v_radii = a_radii;
  v_params = a_params;
  v_clip = a_clip;
  v_box = a_uv;
}
`;

export const GLSL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform float u_dpr;
uniform sampler2D u_tex;
in vec2 v_local;
in vec2 v_world;
in vec2 v_uv;
flat in vec2 v_half;
flat in vec4 v_fill;
flat in vec4 v_border;
flat in vec4 v_radii;
flat in vec4 v_params;
flat in vec4 v_clip;
flat in vec4 v_box;
out vec4 outColor;

float sdRoundRect(vec2 p, vec2 b, vec4 r4) {
  float r = p.x >= 0.0 ? (p.y < 0.0 ? r4.y : r4.z) : (p.y < 0.0 ? r4.x : r4.w);
  r = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2(0.0))) - r;
}

void main() {
  vec4 t = texture(u_tex, v_uv);
  if (v_world.x < v_clip.x || v_world.y < v_clip.y || v_world.x >= v_clip.z || v_world.y >= v_clip.w) discard;
  float mode = v_params.z;
  if (mode > 2.5) {
    float d = sdRoundRect(v_local, v_half, v_radii);
    float soft = v_params.y;
    float a = soft > 0.0 ? 1.0 - smoothstep(-soft, soft, d) : clamp(0.5 - d * u_dpr, 0.0, 1.0);
    float db = sdRoundRect(v_world - (v_box.xy + v_box.zw * 0.5), v_box.zw * 0.5, v_border);
    float inner = clamp(0.5 - db * u_dpr, 0.0, 1.0);
    outColor = soft > 0.0 ? v_fill * a * (1.0 - inner) : v_fill * max(a - inner, 0.0);
    return;
  }
  if (mode > 1.5) {
    float d = sdRoundRect(v_local, v_half, v_radii);
    outColor = t * v_fill * clamp(0.5 - d * u_dpr, 0.0, 1.0);
    return;
  }
  if (mode > 0.5) { outColor = v_fill * t.r; return; }
  float d = sdRoundRect(v_local, v_half, v_radii);
  float soft = v_params.y;
  if (soft > 0.0) { outColor = v_fill * (1.0 - smoothstep(-soft, soft, d)); return; }
  float cov = clamp(0.5 - d * u_dpr, 0.0, 1.0);
  float bw = v_params.x;
  if (bw > 0.0) {
    float inner = clamp(0.5 - (d + bw) * u_dpr, 0.0, 1.0);
    vec4 over = v_border + v_fill * (1.0 - v_border.a);
    outColor = mix(over, v_fill, inner) * cov;
    return;
  }
  outColor = v_fill * cov;
}
`;
