// Scenes drawn by three.js r170's own WebGLRenderer in the context it is given, as world.js gives it render.js's.
import * as T from 'three';
import { helpers } from './cases.js';

function start(gl, w = 320, hh = 200) {
  gl.canvas.width = w; gl.canvas.height = hh;
  const r = new T.WebGLRenderer({ canvas: gl.canvas, context: gl, antialias: false, preserveDrawingBuffer: true }); r.setPixelRatio(1); r.setSize(w, hh, false); return r;
}
function things(h) {
  const scene = new T.Scene(), cam = new T.PerspectiveCamera(50, 1.6, .1, 200); cam.position.set(6, 5, 9); cam.lookAt(0, .5, 0); scene.background = new T.Color(0x88aacc); scene.fog = new T.Fog(0x88aacc, 10, 40);
  const sun = new T.DirectionalLight(0xffeecc, 2.5); sun.position.set(5, 9, 4); sun.castShadow = true; sun.shadow.mapSize.set(512, 512); Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: .5, far: 30 }); scene.add(sun, new T.HemisphereLight(0x99bbff, 0x554433, 1));
  const c = new OffscreenCanvas(64, 64), g = c.getContext('2d'); g.fillStyle = '#7a8a4a'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#c9b27a'; for (let i = 0; i < 8; i++) g.fillRect(i * 8, (i * 24) % 64, 6, 10);
  const map = new T.CanvasTexture(c); map.colorSpace = T.SRGBColorSpace; map.wrapS = map.wrapT = T.RepeatWrapping; map.repeat.set(6, 6); map.anisotropy = 8;
  const ground = new T.Mesh(new T.PlaneGeometry(24, 24), new T.MeshStandardMaterial({ map, roughness: .9 })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  const im = new T.InstancedMesh(new T.BoxGeometry(.8, 1, .8), new T.MeshStandardMaterial({ roughness: .4, metalness: .2 }), 20), m = new T.Matrix4(), r = h.rnd(9); for (let i = 0; i < 20; i++) { m.makeRotationY(r() * 6).setPosition(r() * 10 - 5, .5 + r(), r() * 10 - 5); im.setMatrixAt(i, m); im.setColorAt(i, new T.Color(r(), r(), r())); } im.castShadow = im.receiveShadow = true; scene.add(im);
  const data = new T.DataTexture(h.bytes(256), 8, 8, T.RGBAFormat); data.minFilter = T.LinearMipmapLinearFilter; data.magFilter = T.LinearFilter; data.generateMipmaps = true; data.needsUpdate = true;
  const ball = new T.Mesh(new T.SphereGeometry(1, 24, 16), new T.MeshLambertMaterial({ map: data })); ball.position.set(0, 2.2, 0); ball.castShadow = true; const glass = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshBasicMaterial({ color: 0x3366ff, transparent: true, opacity: .4, side: T.DoubleSide })); glass.position.set(1.5, 1.6, 3); scene.add(ball, glass);
  return { scene, cam };
}
const scene = (shadows, tone) => async gl => { const h = helpers(gl), r = start(gl), { scene, cam } = things(h); r.shadowMap.enabled = shadows; r.shadowMap.type = T.PCFSoftShadowMap; r.toneMapping = tone; r.render(scene, cam); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return h.read(0, 0, 320, 200); };
const three_plain = scene(false, T.NoToneMapping), three_shadows = scene(true, T.NoToneMapping), three_tone = scene(false, T.ACESFilmicToneMapping);
async function three_targets(gl) {
  const h = helpers(gl), r = start(gl), { scene, cam } = things(h), rt = new T.WebGLRenderTarget(320, 200, { type: T.HalfFloatType, samples: 4 }), depth = new T.DepthTexture(320, 200), rd = new T.WebGLRenderTarget(320, 200, { type: T.HalfFloatType, depthTexture: depth, depthBuffer: true });
  r.setRenderTarget(rt); r.render(scene, cam); r.setRenderTarget(rd); r.render(scene, cam); r.setRenderTarget(null);
  const q = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({ uniforms: { a: { value: rt.texture }, b: { value: rd.texture }, d: { value: depth } }, vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'uniform sampler2D a, b, d; varying vec2 u; void main(){ gl_FragColor = vec4(u.x < 0.5 ? texture2D(a, u).rgb : u.y < 0.5 ? texture2D(b, u).rgb : vec3(pow(texture2D(d, u).r, 20.0)), 1.0); }', depthTest: false }));
  const s = new T.Scene(); s.add(q); r.render(s, new T.Camera()); return h.read(0, 0, 320, 200);
}
export const cases = { three_plain, three_shadows, three_tone, three_targets };
for (const f of Object.values(cases)) f.size = [320, 200];
