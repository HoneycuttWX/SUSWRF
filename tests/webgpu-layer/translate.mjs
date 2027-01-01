// The translator alone, in Node, without a GPU: what its WGSL says, for shaders a text translation can get wrong in silence.
//   node tests/webgpu-layer/translate.mjs [harvest.json] [--gpu DIR]      (DIR: another copy of web/js/gpu)
// With the harvest, every program the game and three.js were recorded with has to link too.  Exit code 1 when anything is wrong.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath, pathToFileURL } from 'node:url';
globalThis.WebGL2RenderingContext = new Proxy({}, { get: (t, k) => typeof k === 'string' ? k : undefined, ownKeys: () => [] });
globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2 };
const web = globalThis.fetch; globalThis.fetch = async (u, o) => String(u).startsWith('file:') ? new Response(fs.readFileSync(fileURLToPath(String(u))), { headers: { 'content-type': 'application/wasm' } }) : web(u, o);
const args = process.argv.slice(2), k = args.indexOf('--gpu'), dir = k < 0 ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/js/gpu') : path.resolve(args.splice(k, 2)[1]);
const { translate, ready } = await import(pathToFileURL(path.join(dir, 'translate.js'))), { Program } = await import(pathToFileURL(path.join(dir, 'program.js'))), { preprocess } = await import(pathToFileURL(path.join(dir, 'preprocess.js')));
await ready;

const H = '#version 300 es\nprecision highp float;\n', VS = H + 'out vec2 uv; void main(){ uv = vec2(0.5); gl_Position = vec4(0.0); }';
const frag = (body, vs = VS) => translate(vs, H + 'in vec2 uv; out vec4 o;\n' + body);
const device = { createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }) };
const link = (v, f) => { const p = new Program(); p.shaders = [{ $: { type: 'VERTEX_SHADER', source: v } }, { $: { type: 'FRAGMENT_SHADER', source: f } }]; p.link(device, console.log); if (!p.linked) throw new Error(p.log); return p; };
/** the byte a uniform is written to */
const at = (p, n) => { const x = p.b.places.get(n); return 4 * (x.u.at + x.i * x.u.stride); };
const fail = why => { throw new Error(why); }, has = (t, re) => re.test(t) || fail(`no ${re} in\n${t.slice(0, 1500)}`), not = (t, re) => !re.test(t) || fail(`${re} in\n${t.slice(0, 1500)}`);
const refuses = (f, re) => { let e; try { f(); } catch (x) { e = String(x.message); } if (e === undefined) fail('taken in silence'); if (!re.test(e)) fail('another error: ' + e.slice(0, 300)); };
const picks = (src, yes) => { const t = preprocess(`${src}\nYES\n#else\nNO\n#endif`); if (/YES/.test(t) !== yes || /NO/.test(t) === yes) fail('the other branch: ' + t); };
const becomes = (src, want) => { const t = preprocess(src).replace(/\s+/g, ''); if (t !== want) fail(`${t} for ${want}`); };

const anyName = f => { const [a, b] = ['a', 'other'].map(n => f(n).fragment.replace(/\b(a|other)(_L?\d+)*_?\b/g, 'NAME')); if (a !== b) fail('the name changes the meaning'); };

const tests = {
  pow_in_a_constant: () => { const t = frag('const float c = pow(2.0, 3.0); void main(){ const float d = pow(c, 2.0); o = vec4(c, d, pow(uv, vec2(2.0))); }').fragment; has(t, /glPow/); },
  // ---- names
  // (a parameter's name must not matter: the same function with another one gives the same WGSL)
  other_stage_array_keeps_its_name: () => anyName(n => translate(H + 'uniform float a[2]; out vec2 uv; void main(){ uv = vec2(a[1]); gl_Position = vec4(a[0]); }', H + `in vec2 uv; out vec4 o; float g(mat2 ${n}){ return length(${n}[0]); } void main(){ o = vec4(g(mat2(3.0, 4.0, uv))); }`)),
  parameter_hides_a_uniform_array: () => anyName(n => frag(`uniform float a[2]; float g(mat2 ${n}){ return length(${n}[0]); } void main(){ o = vec4(g(mat2(3.0, 4.0, uv)) + a[1]); }`)),
  parameter_hides_a_sampler: () => { const t = frag('uniform sampler2D a; float pick(sampler2D s){ return texture(s, vec2(0.0)).r; } float pick(float x){ return x + 7.0; } float g(float a){ return pick(a); } void main(){ o = vec4(g(uv.x)) + pick(a); }').fragment; if ((t.match(/textureSample/g) || []).length !== 1) fail('reads the texture'); has(t, /fn g_\w*\([^)]*\)[^{]*\{[^}]*pick_u0028_f1/); },
  local_hides_a_uniform_from_there_on: () => { const t = frag('uniform mat2 m; uniform float k; void main(){ float a = k; { float k = k * 3.0; a += k; } for (int k = 0; k < 2; k++) a += float(k); o = vec4(a + k, m[1], 1.0); }').fragment; if ((t.match(/unnamed\.k\b/g) || []).length !== 3) fail('the uniform is read another number of times\n' + t); },
  a_uniform_and_a_sampler_of_one_name: () => refuses(() => translate(H + 'uniform float a; out vec2 uv; void main(){ uv = vec2(a); gl_Position = vec4(a); }', H + 'in vec2 uv; out vec4 o; uniform sampler2D a; void main(){ o = texture(a, uv); }'), /differs between stages: a/),
  a_uniform_of_two_types: () => refuses(() => translate(H + 'uniform float a; out vec2 uv; void main(){ uv = vec2(a); gl_Position = vec4(a); }', H + 'in vec2 uv; out vec4 o; uniform int a; void main(){ o = vec4(a, uv, 1.0); }'), /differs between stages: a/),
  sampler_arrays_in_both_stages: () => frag('uniform sampler2D t[2]; void main(){ o = texture(t[1], uv) + texture(t[0], uv); }', H + 'uniform sampler2D t[2]; out vec2 uv; void main(){ uv = texture(t[0], vec2(0.0)).xy; gl_Position = vec4(0.0); }'),
  // ---- the uniform block: program.js compares its offsets with WGSL's own when it links
  struct_after_a_float: () => { const p = link(VS, H + 'in vec2 uv; out vec4 o; uniform float a; struct S { float x; float y; }; uniform S s; uniform float z; void main(){ o = vec4(a, s.x, s.y, z + uv.x); }'); if (at(p, 's.x') !== 16 || at(p, 'z') !== 32) fail('offsets'); places(p.b.fragment, { a: 0, s: 16, z: 32 }); },
  struct_arrays_are_16_apart: () => { const p = link(VS, H + 'in vec2 uv; out vec4 o; struct S { float x; }; uniform S a[2]; uniform float z; void main(){ o = vec4(a[0].x, a[1].x, z, uv.x); }'); if (at(p, 'a[1].x') !== 16 || at(p, 'z') !== 32) fail('offsets'); places(p.b.fragment, { a: 0, z: 32 }); },
  three_shadow_struct: () => { const p = link(VS, H + 'in vec2 uv; out vec4 o; struct DirectionalLightShadow { float shadowIntensity; float shadowBias; float shadowNormalBias; float shadowRadius; vec2 shadowMapSize; }; uniform DirectionalLightShadow q[2]; uniform vec3 c; void main(){ DirectionalLightShadow d = q[1]; o = vec4(d.shadowMapSize, d.shadowRadius, uv.x) + vec4(c, 1.0); }'); if (at(p, 'q[1].shadowMapSize') !== 48 || at(p, 'c') !== 64) fail('offsets'); places(p.b.fragment, { q: 0, c: 64 }); },
  int_arrays: () => has(frag('uniform int a[3]; void main(){ o = vec4(a[int(uv.x)]); }').fragment, /array<vec4<i32>, 3>/),
  array_in_a_struct: () => refuses(() => frag('struct S { float x[2]; float y; }; uniform S s; void main(){ o = vec4(s.x[1], s.y, uv); }'), /in a struct that is a uniform: S\.x/),
  mat2_in_a_struct: () => refuses(() => frag('struct S { mat2 m; }; uniform S s; void main(){ o = vec4(s.m[1], uv); }'), /in a struct that is a uniform: S\.m/),
  mat2_arrays: () => refuses(() => frag('uniform mat2 a[2]; void main(){ int i = int(uv.x); o = vec4(a[i + 1] * uv, 0.0, 1.0); }'), /array of mat2/),
  uniform_blocks: () => refuses(() => frag('uniform B { vec4 a; }; void main(){ o = a + uv.x; }'), /uniform block/),
  // ---- varyings
  centroid_kept: () => { const t = translate(VS.replace('out vec2', 'centroid out vec2'), H + 'centroid in vec2 uv; out vec4 o; void main(){ o = vec4(uv, 0.0, 1.0); }'); for (const s of [t.vertex, t.fragment]) has(s, /@location\(0\) @interpolate\(perspective, centroid\)/); not(t.fragment, /-> @location\(0\) @interpolate/); },
  flat_is_told: () => { if (!translate(VS.replace('out vec2', 'flat out vec2'), H + 'flat in vec2 uv; out vec4 o; void main(){ o = uv.xyxy; }').flat) fail('not told'); if (frag('void main(){ o = uv.xyxy; }').flat) fail('told without'); },
  flat_in_one_stage: () => refuses(() => translate(VS, H + 'flat in vec2 uv; out vec4 o; void main(){ o = uv.xyxy; }'), /varying differs between stages: uv/),
  a_read_varying_without_its_output: () => refuses(() => frag('in float missing; void main(){ o = vec4(uv, missing, 1.0); }'), /no output for missing/),
  an_unread_one: () => { frag('in float missing; void main(){ o = uv.xyxy; }'); },
  point_coord: () => refuses(() => frag('void main(){ o = vec4(gl_PointCoord, uv); }'), /gl_PointCoord/),
  // ---- array textures
  array_layer_is_rounded: () => { for (const c of ['texture(t, vec3(uv, 0.75))', 'textureLod(t, vec3(uv, 0.75), 0.0)', 'textureGrad(t, vec3(uv, 0.75), uv, uv)']) has(frag(`precision highp sampler2DArray; uniform sampler2DArray t; void main(){ o = ${c}; }`).fragment, /floor\(\([^\n]*\.z \+ 0\.5f?\)\)|floor\(\(_e\d+ \+ 0\.5f\)\)/); },
  array_fetch_and_size: () => { for (const c of ['texelFetch(t, ivec3(1, 2, 0), 0)', 'vec4(textureSize(t, 1).z)']) refuses(() => frag(`precision highp sampler2DArray; uniform sampler2DArray t; void main(){ o = ${c} + uv.x; }`), /of a sampler2DArray/); frag('void main(){ o = uv.xyxy; }'); },
  // ---- the preprocessor
  logical_operators_give_1: () => { picks('#if (2 && 3) == 1', true); picks('#if (0 || 5) == 1', true); picks('#if (2 && 0) == 0', true); },
  function_macros_are_defined: () => { picks('#define F(x) (x)\n#ifdef F', true); picks('#define F(x) (x)\n#if defined(F)', true); picks('#define F(x) (x)\n#undef F\n#ifdef F', false); picks('#define F(x) (x)\n#if F(1)', true); },
  comments_are_not_directives: () => { picks('/* one\n#define X 1\n*/\n#ifdef X', false); picks('#if 1 // why', true); picks('#if 0 /* 1 */', false); becomes('#define A 2 // two\nx = A + 1;', 'x=2+1;'); becomes('#define A(x) (x * 2) // twice\ny = A(3) + 1;', 'y=(3*2)+1;'); },
  joined_lines_have_no_gap: () => { const t = preprocess('#define N 1\\\n2\nx = N;'); if (!/x = 12;/.test(t)) fail(t); },
  macro_calls: () => { becomes('#define M(a, b) max(a, b)\n#define K 3.0\nx = M(M(1.0, K), vec2(1,\n2).x);', 'x=max(max(1.0,3.0),vec2(1,2).x);'); becomes('#define f(x) g(x)\n#define g(x) (x + f)\n#define T f\ny = T(2);', 'y=(2+f);'); becomes('#define x 5\na = q.y + 1.e5 + x;', 'a=q.y+1.e5+5;'); },
};
/** the block's members are where they should be by WGSL's own rules */
function places(wgsl, want) {
  const up = (x, a) => Math.ceil(x / a) * a, S = new Map();
  const size = t => { let m; if ((m = t.match(/^vec(\d)</))) return m[1] === '2' ? [8, 8] : [16, 4 * m[1]]; if ((m = t.match(/^array<(.*), (\d+)>$/))) { const [a, s] = size(m[1]); return [a, up(s, a) * m[2]]; } return S.get(t) || [4, 4]; };
  for (const [, n, body] of wgsl.matchAll(/^struct (\w+) \{([^}]*)\}/gm)) { let o = 0, most = 4; const is = {}; for (const [, f, t] of body.matchAll(/(\w+): (.+?),?\s*$/gm)) { const [a, s] = size(t); o = up(o, a); is[f] = o; o += s; most = Math.max(most, a); } S.set(n, [most, up(o, most)]); if (n === 'GLU') for (const k in want) if (is[k] !== want[k]) fail(`${k} is at ${is[k]} in WGSL and at ${want[k]} in std140`); }
}
let bad = 0;
for (const [n, f] of Object.entries(tests)) { try { f(); console.log('OK    ', n); } catch (e) { bad++; console.log('WRONG ', n, ' ', String(e.message || e).replace(/\s+/g, ' ').slice(0, 220)); } }
if (args[0]) {
  const P = JSON.parse(fs.readFileSync(args[0], 'utf8')).programs; let n = 0;
  P.forEach((p, i) => { try { const q = link(p.vertex, p.fragment), a = new Map(q.b.info.map(u => [u.name, u.type + u.size])), lost = p.uniforms.filter(u => a.get(u.name) !== u.type + u.size).map(u => u.name); if (lost.length) fail('active uniforms lost: ' + lost); n++; } catch (e) { bad++; console.log('WRONG  program', i, String(e.message).slice(0, 400)); } });
  console.log(`${n} of ${P.length} recorded programs link`);
}
console.log(bad + ' wrong'); process.exit(bad ? 1 : 0);
