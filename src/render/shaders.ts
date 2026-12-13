/*
 * One pipeline draws everything. Each instance is a quad with a signed-distance rounded rect:
 *   mode 0  solid box: fill + border, antialiased at device-pixel scale; with softness > 0 a blurred shadow
 *   mode 1  glyph: coverage from the single-channel atlas, tinted with the fill colour
 *   mode 2  image: premultiplied RGBA texture, clipped to the rounded rect
 *   mode 3  box shadow: blurred (or crisp, for focus rings) rounded rect with its box cut out
 *   mode 4  gradient: two premultiplied colours (fill, border slot) blended along a line or an ellipse
 * Every instance carries its own clip rect (screen space), so clipping never splits a batch, and its
 * own 2D affine transform (identity for almost everything), so scaled/rotated subtrees batch too.
 * Geometry ("layout space") is untransformed; the SDF runs there, and the transform only moves the
 * vertices, so edges stay exact under rotation. Antialiasing widths scale with the transform.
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
  @location(7) xf: vec4f,
  @location(8) xt: vec4f,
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
  @location(10) lp: vec2f,
  @location(11) @interpolate(flat) aa: vec4f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, i: Inst) -> VOut {
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0),
                                vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let c = corners[vi];
  // Device pixels per layout pixel along this instance's transform.
  let sc = max(sqrt(abs(i.xf.x * i.xf.w - i.xf.y * i.xf.z)), 0.02);
  // Solid and shadow quads grow by the blur radius plus a pixel so edges can antialias.
  let textured = i.params.z > 0.5 && i.params.z < 2.5;
  let grow = select(i.params.y + 1.0 / sc, 0.0, textured);
  let lp = i.rect.xy - vec2f(grow) + c * (i.rect.zw + vec2f(grow * 2.0));
  let world = vec2f(i.xf.x * lp.x + i.xf.z * lp.y + i.xt.x, i.xf.y * lp.x + i.xf.w * lp.y + i.xt.y);
  var o: VOut;
  o.pos = vec4f(world.x / u.viewport.x * 2.0 - 1.0, 1.0 - world.y / u.viewport.y * 2.0, 0.0, 1.0);
  o.world = world;
  o.lp = lp;
  o.local = lp - (i.rect.xy + i.rect.zw * 0.5);
  o.half = i.rect.zw * 0.5;
  o.uv = mix(i.uv.xy, i.uv.zw, (lp - i.rect.xy) / max(i.rect.zw, vec2f(1e-5)));
  o.fill = i.fill;
  o.border = i.border;
  o.radii = i.radii;
  o.params = i.params;
  o.clip = i.clip;
  o.box = i.uv;
  o.aa = vec4f(u.dpr * sc, i.xt.z, i.xt.w, 0.0);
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
  let px = v.aa.x;
  let mode = v.params.z;
  if (mode > 3.5) {
    // Gradient. box = (dir.x, dir.y, s0, s1) for linear, (center.x, center.y, s0, s1) for radial.
    let d = sdRoundRect(v.local, v.half, v.radii);
    let cov = clamp(0.5 - d * px, 0.0, 1.0);
    var g = 0.0;
    if (v.params.w < 1.5) {
      g = dot(v.local, v.box.xy) + 0.5;
    } else {
      g = length((v.local - v.box.xy) * v.aa.yz);
    }
    g = clamp((g - v.box.z) / max(v.box.w - v.box.z, 1e-5), 0.0, 1.0);
    return mix(v.fill, v.border, g) * cov;
  }
  if (mode > 2.5) {
    // Shadow, minus the box it belongs to (box rect in v.box, box radii in v.border).
    let d = sdRoundRect(v.local, v.half, v.radii);
    let soft = v.params.y;
    var a = clamp(0.5 - d * px, 0.0, 1.0);
    if (soft > 0.0) { a = 1.0 - smoothstep(-soft, soft, d); }
    let db = sdRoundRect(v.lp - (v.box.xy + v.box.zw * 0.5), v.box.zw * 0.5, v.border);
    let inner = clamp(0.5 - db * px, 0.0, 1.0);
    // Crisp rings subtract coverage (a product would leak along shared antialiased edges).
    if (soft > 0.0) { return v.fill * a * (1.0 - inner); }
    return v.fill * max(a - inner, 0.0);
  }
  if (mode > 1.5) {
    let d = sdRoundRect(v.local, v.half, v.radii);
    return t * v.fill * clamp(0.5 - d * px, 0.0, 1.0);
  }
  if (mode > 0.5) {
    return v.fill * t.r;
  }
  let d = sdRoundRect(v.local, v.half, v.radii);
  let soft = v.params.y;
  if (soft > 0.0) {
    return v.fill * (1.0 - smoothstep(-soft, soft, d));
  }
  let cov = clamp(0.5 - d * px, 0.0, 1.0);
  let bw = v.params.x;
  if (bw > 0.0) {
    let inner = clamp(0.5 - (d + bw) * px, 0.0, 1.0);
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
uniform float u_dpr;
layout(location = 0) in vec4 a_rect;
layout(location = 1) in vec4 a_fill;
layout(location = 2) in vec4 a_border;
layout(location = 3) in vec4 a_radii;
layout(location = 4) in vec4 a_params;
layout(location = 5) in vec4 a_uv;
layout(location = 6) in vec4 a_clip;
layout(location = 7) in vec4 a_xf;
layout(location = 8) in vec4 a_xt;
out vec2 v_local;
out vec2 v_world;
out vec2 v_uv;
out vec2 v_lp;
flat out vec2 v_half;
flat out vec4 v_fill;
flat out vec4 v_border;
flat out vec4 v_radii;
flat out vec4 v_params;
flat out vec4 v_clip;
flat out vec4 v_box;
flat out vec4 v_aa;
const vec2 CORNERS[6] = vec2[6](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
                                vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0));
void main() {
  vec2 c = CORNERS[gl_VertexID];
  float sc = max(sqrt(abs(a_xf.x * a_xf.w - a_xf.y * a_xf.z)), 0.02);
  float grow = (a_params.z > 0.5 && a_params.z < 2.5) ? 0.0 : a_params.y + 1.0 / sc;
  vec2 lp = a_rect.xy - vec2(grow) + c * (a_rect.zw + vec2(grow * 2.0));
  vec2 world = vec2(a_xf.x * lp.x + a_xf.z * lp.y + a_xt.x, a_xf.y * lp.x + a_xf.w * lp.y + a_xt.y);
  gl_Position = vec4(world.x / u_viewport.x * 2.0 - 1.0, 1.0 - world.y / u_viewport.y * 2.0, 0.0, 1.0);
  v_world = world;
  v_lp = lp;
  v_local = lp - (a_rect.xy + a_rect.zw * 0.5);
  v_half = a_rect.zw * 0.5;
  v_uv = mix(a_uv.xy, a_uv.zw, (lp - a_rect.xy) / max(a_rect.zw, vec2(1e-5)));
  v_fill = a_fill;
  v_border = a_border;
  v_radii = a_radii;
  v_params = a_params;
  v_clip = a_clip;
  v_box = a_uv;
  v_aa = vec4(u_dpr * sc, a_xt.z, a_xt.w, 0.0);
}
`;

export const GLSL_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_tex;
in vec2 v_local;
in vec2 v_world;
in vec2 v_uv;
in vec2 v_lp;
flat in vec2 v_half;
flat in vec4 v_fill;
flat in vec4 v_border;
flat in vec4 v_radii;
flat in vec4 v_params;
flat in vec4 v_clip;
flat in vec4 v_box;
flat in vec4 v_aa;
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
  float px = v_aa.x;
  float mode = v_params.z;
  if (mode > 3.5) {
    float d = sdRoundRect(v_local, v_half, v_radii);
    float cov = clamp(0.5 - d * px, 0.0, 1.0);
    float g = v_params.w < 1.5 ? dot(v_local, v_box.xy) + 0.5 : length((v_local - v_box.xy) * v_aa.yz);
    g = clamp((g - v_box.z) / max(v_box.w - v_box.z, 1e-5), 0.0, 1.0);
    outColor = mix(v_fill, v_border, g) * cov;
    return;
  }
  if (mode > 2.5) {
    float d = sdRoundRect(v_local, v_half, v_radii);
    float soft = v_params.y;
    float a = soft > 0.0 ? 1.0 - smoothstep(-soft, soft, d) : clamp(0.5 - d * px, 0.0, 1.0);
    float db = sdRoundRect(v_lp - (v_box.xy + v_box.zw * 0.5), v_box.zw * 0.5, v_border);
    float inner = clamp(0.5 - db * px, 0.0, 1.0);
    outColor = soft > 0.0 ? v_fill * a * (1.0 - inner) : v_fill * max(a - inner, 0.0);
    return;
  }
  if (mode > 1.5) {
    float d = sdRoundRect(v_local, v_half, v_radii);
    outColor = t * v_fill * clamp(0.5 - d * px, 0.0, 1.0);
    return;
  }
  if (mode > 0.5) { outColor = v_fill * t.r; return; }
  float d = sdRoundRect(v_local, v_half, v_radii);
  float soft = v_params.y;
  if (soft > 0.0) { outColor = v_fill * (1.0 - smoothstep(-soft, soft, d)); return; }
  float cov = clamp(0.5 - d * px, 0.0, 1.0);
  float bw = v_params.x;
  if (bw > 0.0) {
    float inner = clamp(0.5 - (d + bw) * px, 0.0, 1.0);
    vec4 over = v_border + v_fill * (1.0 - v_border.a);
    outColor = mix(over, v_fill, inner) * cov;
    return;
  }
  outColor = v_fill * cov;
}
`;
