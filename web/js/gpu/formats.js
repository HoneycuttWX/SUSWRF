// GL's texture, pixel and vertex formats in WebGPU's terms, and the conversions between client memory and a texture.
// Formats WebGPU lacks (three channels) are kept with four, the alpha always 1.

export const GL = globalThis.WebGL2RenderingContext;
const names = new Map();
for (const k of Object.keys(GL || {})) if (typeof GL[k] === 'number' && !/_BIT$|^(ZERO|ONE|NONE|NO_ERROR|POINTS|LINES|LINE_|TRIANGLE)/.test(k)) names.set(GL[k], (names.has(GL[k]) ? names.get(GL[k]) + '|' : '') + k);
/** an enum's name for a message */
export const nameOf = e => names.get(e) || (typeof e === 'number' ? '0x' + e.toString(16) : String(e));
export const unsupported = what => { throw new Error('WebGPU layer: ' + what + ' is not supported'); };

// ---- textures: internal format -> { gpu, ch: GL's channels, n: stored channels, t: a channel's type, kind, bytes a pixel }
const F = new Map(), SIZE = { u8: 1, s8: 1, u16: 2, i16: 2, f16: 2, u32: 4, i32: 4, f32: 4, packed: 4, depth: 0, i8: 1 };
const KIND = { u8: 'float', s8: 'float', f16: 'float', f32: 'float', packed: 'float', depth: 'depth' };
function add(name, gpu, ch, n, t, kind, draw = true) {
  F.set(GL[name], { name, gpu, ch, n, t, kind: kind || KIND[t], draw, bytes: t === 'packed' ? 4 : n * SIZE[t], rgb: ch === 3 && n === 4 });
}
if (GL) {
  const SFX = ['', 'r', 'rg', 'rgba', 'rgba'], PRE = ['', 'R', 'RG', 'RGB', 'RGBA'];
  for (const ch of [1, 2, 3, 4]) {
    const g = SFX[ch], P = PRE[ch], n = ch === 3 ? 4 : ch;
    add(P + '8', g + '8unorm', ch, n, 'u8');
    add(P + '8_SNORM', g + '8snorm', ch, n, 's8', 'float', false);
    add(P + '16F', g + '16float', ch, n, 'f16'); add(P + '32F', g + '32float', ch, n, 'f32');
    for (const [b, x] of [['8', '8'], ['16', '16'], ['32', '32']]) {
      add(P + b + 'I', g + x + 'sint', ch, n, 'i' + x, 'int', ch !== 3); add(P + b + 'UI', g + x + 'uint', ch, n, 'u' + x, 'uint', ch !== 3);
    }
  }
  add('SRGB8', 'rgba8unorm-srgb', 3, 4, 'u8', 'float', false); add('SRGB8_ALPHA8', 'rgba8unorm-srgb', 4, 4, 'u8');
  add('RGB10_A2', 'rgb10a2unorm', 4, 4, 'packed'); add('R11F_G11F_B10F', 'rg11b10ufloat', 3, 3, 'packed'); add('RGB9_E5', 'rgb9e5ufloat', 3, 3, 'packed', 'float', false);
  add('DEPTH_COMPONENT16', 'depth16unorm', 1, 1, 'depth'); add('DEPTH_COMPONENT24', 'depth24plus', 1, 1, 'depth'); add('DEPTH_COMPONENT32F', 'depth32float', 1, 1, 'depth');
  add('DEPTH24_STENCIL8', 'depth24plus-stencil8', 1, 1, 'depth'); add('DEPTH32F_STENCIL8', 'depth32float-stencil8', 1, 1, 'depth');
  for (const k of ['DEPTH24_STENCIL8', 'DEPTH32F_STENCIL8']) F.get(GL[k]).stencil = true;
}
/** the entry of an internal format; the unsized ones take their size from the pixels' type */
export function formatOf(internal, type) {
  if (internal === GL.RGBA && type === GL.UNSIGNED_BYTE) internal = GL.RGBA8;
  else if (internal === GL.RGB && type === GL.UNSIGNED_BYTE) internal = GL.RGB8;
  else if (internal === GL.DEPTH_COMPONENT) internal = type === GL.UNSIGNED_SHORT ? GL.DEPTH_COMPONENT16 : type === GL.FLOAT ? GL.DEPTH_COMPONENT32F : GL.DEPTH_COMPONENT24;
  else if (internal === GL.DEPTH_STENCIL) internal = GL.DEPTH24_STENCIL8;
  return F.get(internal) || unsupported('internal format ' + nameOf(internal));
}

// ---- half floats (to the nearest, ties to even, as ANGLE's conversion)
const f1 = new Float32Array(1), u1 = new Uint32Array(f1.buffer);
export function toHalf(x) {
  f1[0] = x; const b = u1[0], s = b >>> 16 & 0x8000; let a = b & 0x7fffffff;
  if (a >= 0x7f800000) return s | (a > 0x7f800000 ? 0x7e00 : 0x7c00);
  if (a >= 0x477ff000) return s | 0x7c00;
  if (a < 0x38800000) { const v = Math.abs(f1[0]) * 16777216, r = Math.floor(v), d = v - r; return s | (r + (d > .5 || (d === .5 && (r & 1)) ? 1 : 0)); }
  a -= 0x38000000; return s | ((a + 0xfff + (a >>> 13 & 1)) >>> 13);
}
export function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1, e = h >> 10 & 31, m = h & 1023;
  return e === 0 ? s * m / 16777216 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
}

// ---- client memory -> texture
const channels = f => f === GL.RGBA || f === GL.RGBA_INTEGER ? 4 : f === GL.RGB || f === GL.RGB_INTEGER ? 3 : f === GL.RG || f === GL.RG_INTEGER ? 2 : f === GL.RED || f === GL.RED_INTEGER ? 1 : unsupported('pixel format ' + nameOf(f));
function scalar(type) {
  switch (type) {
    case GL.UNSIGNED_BYTE: return ['u8', Uint8Array]; case GL.BYTE: return ['s8', Int8Array];
    case GL.UNSIGNED_SHORT: return ['u16', Uint16Array]; case GL.SHORT: return ['i16', Int16Array];
    case GL.UNSIGNED_INT: return ['u32', Uint32Array]; case GL.INT: return ['i32', Int32Array];
    case GL.HALF_FLOAT: return ['f16', Uint16Array]; case GL.FLOAT: return ['f32', Float32Array];
    default: return unsupported('pixel type ' + nameOf(type));
  }
}
const PACKED = () => [GL.UNSIGNED_INT_2_10_10_10_REV, GL.UNSIGNED_INT_10F_11F_11F_REV, GL.UNSIGNED_INT_5_9_9_9_REV];
const ARRAY = { u8: Uint8Array, s8: Int8Array, i8: Int8Array, u16: Uint16Array, i16: Int16Array, f16: Uint16Array, u32: Uint32Array, i32: Int32Array, f32: Float32Array };
/** alpha's 1 for a format; an integer one's is 1 */
const oneOf = fmt => fmt.kind === 'int' || fmt.kind === 'uint' ? 1 : ONE[fmt.t] ?? 1;
const ONE = { u8: 255, s8: 127, f16: 0x3c00, f32: 1 };

/** n black pixels, the alpha that GL does not have 1 */
export function blank(fmt, n) { const o = new Uint8Array(n * fmt.bytes); if (fmt.rgb) { const a = new ARRAY[fmt.t](o.buffer); for (let i = 3; i < a.length; i += 4) a[i] = oneOf(fmt); } return o; }
/** pixels in GL's unpack layout -> what queue.writeTexture takes: { data, offset, bytesPerRow, rowsPerImage } */
export function unpack(fmt, w, h, d, format, type, view, st) {
  const packed = PACKED().includes(type), ch = packed ? 1 : channels(format), [src, A] = packed ? ['packed', Uint32Array] : scalar(type);
  const px = packed ? 4 : ch * SIZE[src], row = st.rowLength || w, img = st.imageHeight || h;
  const stride = Math.ceil(row * px / st.alignment) * st.alignment, skip = st.skipImages * stride * img + st.skipRows * stride + st.skipPixels * px;
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const need = skip + ((d - 1) * img + h - 1) * stride + w * px;
  if (bytes.length < need) return null;
  if (packed ? fmt.t !== 'packed' : ch !== fmt.ch) unsupported(`upload of ${nameOf(format)} to ${fmt.name}`);
  const plain = packed || (src === fmt.t || (src === 's8' && fmt.t === 'i8'));
  if (!plain && !(src === 'f32' && fmt.t === 'f16')) unsupported(`upload of ${nameOf(type)} to ${fmt.name}`);
  const flip = st.flipY, pre = st.premultiply && ch === 4;
  if (plain && ch === (packed ? 1 : fmt.n) && !flip && !pre) return { data: bytes, offset: skip, bytesPerRow: stride, rowsPerImage: img };
  const n = packed ? 1 : fmt.n, D = packed ? Uint32Array : ARRAY[fmt.t], out = new D(w * h * d * n), half = !plain;
  if (pre && !['u8', 'f32', 'f16'].includes(src)) unsupported('premultiplying ' + nameOf(type));
  for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) {
    const at = skip + (z * img + (flip ? h - 1 - y : y)) * stride, from = new A(bytes.slice(at, at + w * px).buffer);
    let o = (z * h + y) * w * n;
    if (pre) for (let x = 0; x < w; x++, o += 4) {
      const i = 4 * x;
      if (src === 'u8') { const a = from[i + 3], k = Math.fround(a / 255), up = st.round ? .5 : 0; for (let c = 0; c < 3; c++) out[o + c] = Math.fround(from[i + c] * k) + up; out[o + 3] = a; }   // (as Chromium does: an array's rounded down, a picture's to the nearest)
      else {
        const g = src === 'f16' ? fromHalf : Number, p = fmt.t === 'f16' ? toHalf : Number, a = g(from[i + 3]);
        for (let c = 0; c < 3; c++) out[o + c] = p(g(from[i + c]) * a); out[o + 3] = p(a);
      }
    } else if (ch === n && !half) out.set(from, o);
    else if (ch === 3 && n === 4 && !half) {
      const one = oneOf(fmt);
      for (let i = 0, e = 3 * w; i < e; i += 3, o += 4) { out[o] = from[i]; out[o + 1] = from[i + 1]; out[o + 2] = from[i + 2]; out[o + 3] = one; }
    }
    else {
      const one = oneOf(fmt);
      for (let x = 0, i = 0; x < w; x++) { for (let c = 0; c < ch; c++, i++) out[o + c] = half ? toHalf(from[i]) : from[i]; if (n > ch) out[o + 3] = one; o += n; }
    }
  }
  const b = packed ? 4 : fmt.bytes;
  return { data: new Uint8Array(out.buffer), offset: 0, bytesPerRow: w * b, rowsPerImage: h };
}

// ---- texture -> client memory
/** how a rectangle read as (format, type) leaves the texture; null: GL refuses the pair */
export function packer(fmt, format, type) {
  const ch = channels(format), ints = [GL.RGBA_INTEGER, GL.RGB_INTEGER, GL.RG_INTEGER, GL.RED_INTEGER].includes(format), [t, A] = scalar(type);
  const ok = fmt.kind === 'int' ? ints && type === GL.INT : fmt.kind === 'uint' ? ints && type === GL.UNSIGNED_INT :
    !ints && (fmt.t === 'u8' ? type === GL.UNSIGNED_BYTE : (fmt.t === 'f16' || fmt.t === 'f32') && (type === GL.FLOAT || (type === GL.HALF_FLOAT && fmt.t === 'f16')));
  if (!ok) return null;
  const S = ARRAY[fmt.t], one = ints ? 1 : ONE[t], conv = fmt.t === 'f16' && t === 'f32' ? fromHalf : null;
  return { px: ch * A.BYTES_PER_ELEMENT, A,
    /** one row: w pixels from src (bytes at i) into dst (bytes at o) */
    row(src, i, dst, o, w) {
      const s = new S(src.buffer, src.byteOffset + i, w * fmt.n), r = new A(w * ch);
      for (let x = 0; x < w; x++) for (let c = 0; c < ch; c++) { const v = c < fmt.ch ? s[x * fmt.n + c] : c === 3 ? null : 0; r[x * ch + c] = v === null ? one : conv ? conv(v) : v; }
      dst.set(new Uint8Array(r.buffer), o);
    } };
}

// ---- vertex attributes: { format } when WebGPU reads the memory as it is, else { convert }
export function vertexFormat(size, type, normalized, integer, stride, offset) {
  const [t, A] = type === GL.INT_2_10_10_10_REV || type === GL.UNSIGNED_INT_2_10_10_10_REV || type === GL.FIXED ? unsupported('vertex type ' + nameOf(type)) : scalar(type);
  const b = A.BYTES_PER_ELEMENT, bits = b * 8, x = size > 1 ? 'x' + size : '';
  const float = t === 'f32' || t === 'f16', signed = t[0] !== 'u';
  let format = null;
  if (float) format = 'float' + bits + x; else if (integer) format = (signed ? 'sint' : 'uint') + bits + x; else if (normalized && b < 4) format = (signed ? 'snorm' : 'unorm') + bits + x;
  const ok = format && (b === 4 || size === 2 || size === 4) && stride % 4 === 0 && offset % 4 === 0;
  return ok ? { format, bytes: size * b } : { convert: true, format: (integer ? signed ? 'sint32' : 'uint32' : 'float32') + x, bytes: size * 4, A, half: t === 'f16', src: size * b,
    scale: normalized && !float && !integer ? 2 ** (bits - (signed ? 1 : 0)) - 1 : 0, out: integer ? signed ? Int32Array : Uint32Array : Float32Array };
}
/** vertices WebGPU cannot read, as 32-bit ones without gaps */
export function convertVertices(f, bytes, size, stride, offset) {
  const n = Math.max(0, Math.floor((bytes.length - offset - f.src) / stride) + 1), out = new f.out(n * size), v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const get = 'get' + (f.half ? 'Uint16' : f.A.name.replace('Array', '')), b = f.A.BYTES_PER_ELEMENT;
  for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) {
    const x = v[get](offset + i * stride + c * b, true);
    out[i * size + c] = f.half ? fromHalf(x) : f.scale ? Math.max(x / f.scale, -1) : x;
  }
  return out;
}
