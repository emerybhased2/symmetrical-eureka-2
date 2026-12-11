export const TERRAIN_VS = `#version 300 es
in vec2 aPos; uniform vec2 uCam; uniform float uScale; uniform vec2 uRes; uniform float uWorld;
out vec2 vUv;
void main(){ vec2 w = aPos * uWorld; vUv = aPos; vec2 s = (w - uCam) * uScale; gl_Position = vec4(s.x / (uRes.x*0.5), -s.y / (uRes.y*0.5), 0., 1.); }`;
export const TERRAIN_FS = `#version 300 es
precision mediump float; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
void main(){ vec3 c = texture(uTex, vUv).rgb; c *= 0.94 + 0.06 * h(floor(vUv * 900.)); o = vec4(c, 1.); }`;
export const SPRITE_VS = `#version 300 es
in vec2 aQuad; in vec4 iPosR; in vec4 iColA; in vec4 iExtra;   // x,y,radius,angle | rgb,alpha | flags,hp,kind,_
uniform vec2 uCam; uniform float uScale; uniform vec2 uRes;
out vec2 vL; out vec4 vCol; out vec4 vEx;
void main(){ vL = aQuad; vCol = iColA; vEx = iExtra;
  vec2 w = iPosR.xy + aQuad * iPosR.z * 1.25; vec2 s = (w - uCam) * uScale;
  gl_Position = vec4(s.x / (uRes.x*0.5), -s.y / (uRes.y*0.5), 0., 1.);
  vL = aQuad * 1.25; vEx.w = iPosR.w; }`;
export const SPRITE_FS = `#version 300 es
precision mediump float; in vec2 vL; in vec4 vCol; in vec4 vEx; out vec4 o;
void main(){
  float d = length(vL); if (d > 1.0) discard;
  vec3 c = vCol.rgb; float flags = vEx.x; float kind = vEx.z;
  float rim = smoothstep(0.86, 0.96, d);
  c = mix(c * (1.08 - 0.25 * d), c * 0.45, rim);
  if (mod(floor(flags / 4.0), 2.0) > 0.5) c = mix(c, vec3(0.7,0.72,0.78), 0.45 * (1.0 - rim));   // hardened
  if (kind < 0.5) {                                          // animal: eyes toward heading
    float a = vEx.w; vec2 f = vec2(cos(a), sin(a)), p = vec2(-f.y, f.x);
    for (int i = 0; i < 2; i++) { float sgn = i == 0 ? 1.0 : -1.0; vec2 e = f * 0.45 + p * 0.3 * sgn;
      float de = length(vL - e); c = mix(c, vec3(1.0), smoothstep(0.2, 0.18, de));
      c = mix(c, vec3(0.05), smoothstep(0.1, 0.08, length(vL - e - f * 0.06))); }
  }
  o = vec4(c, vCol.a * smoothstep(1.0, 0.97, d));
}`;
