'use strict';
// Invented map data for the detailed 3D world (web/js/chase/world/), made by code from SEED in the formats the game
// asks the outside services for: Terrarium PNG elevation, Mapbox vector tiles (OpenMapTiles layers), Planetary
// Computer photo / NDVI / crop-class tiles, USA Structures GeoJSON, Overpass JSON, Poly Haven colour and normal maps,
// and the viewer's /api/c/damage. No real map data: the place has the test drive's anchor and nothing else of it.
// Coordinates here are the world's own: x east, z south, metres from the anchor.
const SEED = 20261231, NT = 16384, LAT = 35.33, LON = -97.62;
const U0 = (LON + 180) / 360;
const latToV = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2; };
const V0 = latToV(LAT), SCALE = 40075016.686 * Math.cos(LAT * Math.PI / 180), S = SCALE / NT;
const xOf = lon => ((lon + 180) / 360 - U0) * SCALE, zOf = lat => (latToV(lat) - V0) * SCALE;
const lonOf = x => (U0 + x / SCALE) * 360 - 180;
const latOf = z => Math.atan(Math.sinh(Math.PI * (1 - 2 * (V0 + z / SCALE)))) * 180 / Math.PI;

function hash(a, b, c = 0) {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1440662683) + SEED | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x, y, c = 0) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j, c), b = hash(i + 1, j, c), d = hash(i, j + 1, c), e = hash(i + 1, j + 1, c);
  return a + (b - a) * u + (d - a) * v + (a - b - d + e) * u * v;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------ the place
const inTown = (x, z) => Math.abs(x) < 380 && Math.abs(z) < 290;
const inPark = (x, z) => x > -172 && x < -98 && z > -172 && z < -98;
const riverX = z => 1400 + 90 * Math.sin(z / 260);
const LAKE = { x: 1170, z: -330, r: 110 };
function height(x, z) {
  const far = clamp((Math.max(Math.abs(x) - 450, Math.abs(z) - 350, 0)) / 600, 0, 1);
  return 360 + far * (9 * (noise(x / 700, z / 700, 1) - 0.5) + 3 * (noise(x / 190, z / 190, 2) - 0.5));
}
// USDA crop-class codes, as the game reads them
function classAt(x, z) {
  if (Math.abs(x - riverX(z)) < 17 || Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r) return 111;
  if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 25) return 195;                  // mud round the lake
  if (inPark(x, z)) return 141;
  // yard trees: small patches between the houses, which the game's tree finder takes for woods
  if (inTown(x, z) && Math.abs(z) > 55 && hash(Math.floor(x / 11), Math.floor(z / 11), 16) < 0.16) return 141;
  if (inTown(x, z)) return hash(Math.floor(x / 45), Math.floor(z / 45), 3) < 0.45 ? 121 : 122;
  if (x > 1240 && x < riverX(z) - 30 && z > -230 && z < 40) return 141;              // woods by the river
  if (x > riverX(z) + 30 && x < 1750 && noise(x / 130, z / 130, 4) > 0.42) return 141;
  if (noise(x / 420, z / 420, 5) > 0.7) return 141;
  const k = hash(Math.floor((x + 40) / 260), Math.floor((z + 70) / 260), 6);
  return k < 0.25 ? 1 : k < 0.45 ? 24 : k < 0.68 ? 176 : k < 0.8 ? 61 : k < 0.92 ? 152 : 131;
}
const LOOK = {   // photo colour, NDVI
  111: [[52, 72, 78], -0.25], 195: [[92, 78, 58], 0.05], 121: [[104, 128, 72], 0.5], 122: [[138, 132, 122], 0.12],
  141: [[48, 82, 40], 0.75], 1: [[96, 134, 56], 0.7], 24: [[186, 164, 96], 0.3], 176: [[116, 140, 76], 0.5],
  61: [[140, 108, 80], 0.1], 152: [[128, 122, 88], 0.28], 131: [[176, 158, 124], 0.03],
};

// ---- roads: { pts: [x, z, ...], p: tags }
const line = (pts, cls, more) => ({ pts, p: { class: cls, ...more } });
const roads = [
  line([-3000, 0, -400, 0, 400, 0, 1330, 0], 'primary'),
  line([1330, 0, 1480, 0], 'primary', { brunnel: 'bridge', layer: 1 }),
  line([1480, 0, 3000, 0], 'primary'),
  line([0, -3000, 0, 3000], 'secondary'),
  line([-340, -45, 340, -45], 'service'),
  line([900, 0, 900, 200, 1150, 260, 1330, 250], 'track', { surface: 'gravel' }),
  line([1150, 0, 1150, -180, 1220, -260], 'track', { surface: 'dirt' }),
  line([-3000, 380, 3000, 380], 'rail'),
];
for (const z of [-270, -180, -90, 90, 180, 270]) roads.push(line([-360, z, 360, z], Math.abs(z) === 180 ? 'tertiary' : 'minor'));
for (const x of [-360, -270, -180, -90, 90, 180, 270, 360]) roads.push(line([x, -270, x, 270], 'minor'));

const river = [];
for (let z = -3000; z <= 3000; z += 40) river.push(riverX(z), z);
const ring = (cx, cz, r, n) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos(i / n * 2 * Math.PI), cz + r * Math.sin(i / n * 2 * Math.PI)]).flat();
const waters = [{ pts: ring(LAKE.x, LAKE.z, LAKE.r, 24), p: { class: 'lake' } }];
for (let z = -3000; z < 3000; z += 100)                                              // the river's banks
  waters.push({ pts: [riverX(z) - 15, z, riverX(z) + 15, z, riverX(z + 100) + 15, z + 100, riverX(z + 100) - 15, z + 100], p: { class: 'river' } });

// ---- buildings, places of interest, land use
const rect = (x, z, w, d) => [x - w / 2, z - d / 2, x + w / 2, z - d / 2, x + w / 2, z + d / 2, x - w / 2, z + d / 2];
const buildings = [], pois = [];
const building = (x, z, w, d, h, more) => buildings.push({ x, z, w, d, pts: rect(x, z, w, d), p: { render_height: h, ...more } });
// shop fronts along the main street, both sides
for (let x = -250; x < 260; x += 21) {
  if (Math.abs(x) < 16 || Math.abs(Math.abs(x) - 90) < 12 || Math.abs(Math.abs(x) - 180) < 12) continue;
  for (const z of [-19, 19]) {
    const k = hash(x, z, 7), h = 5 + Math.round(k * 5);
    building(x, z, 15, 13, h);
    pois.push({ pts: [x, z], p: { class: 'shop' } });
  }
}
// houses on the other blocks
for (let z = -247; z < 260; z += 30) for (let x = -338; x < 340; x += 24) {
  if (Math.abs(z) < 55 || roads.some(r => r.pts.length === 4 && (r.pts[0] === r.pts[2] ? Math.abs(x - r.pts[0]) < 13 : Math.abs(z - r.pts[1]) < 13))) continue;
  if (inPark(x, z) || x > 20 && x < 170 && z > -170 && z < -100) continue;                            // the school's ground
  const k = hash(x, z, 8);
  if (k > 0.12) building(x, z, 10 + 4 * hash(x, z, 9), 8 + 3 * hash(x, z, 10), 3.5 + 3.5 * hash(x, z, 11));
}
building(95, -135, 46, 22, 9);   pois.push({ pts: [95, -135], p: { class: 'school' } });
building(-45, -66, 14, 26, 12);  pois.push({ pts: [-45, -66], p: { class: 'place_of_worship' } });
building(45, 62, 24, 18, 24);    pois.push({ pts: [45, 62], p: { class: 'office' } });
building(-45, 62, 20, 16, 11);   pois.push({ pts: [-45, 62], p: { class: 'hospital' } });
building(45, -66, 18, 14, 10);   pois.push({ pts: [45, -66], p: { class: 'town_hall' } });
building(-135, 62, 22, 16, 13);  pois.push({ pts: [-135, 62], p: { class: 'lodging' } });
building(430, 60, 40, 28, 9);                                                          // warehouses
building(430, -70, 36, 24, 8);
const area = (x0, z0, x1, z1, cls) => ({ pts: [x0, z0, x1, z0, x1, z1, x0, z1], p: { class: cls } });
const landuse = [area(-380, -290, 380, 290, 'residential'), area(-260, -35, 260, 35, 'retail'), area(390, -100, 480, 100, 'industrial'),
  area(1000, 40, 1120, 160, 'farmyard')];
// farmsteads: only USA Structures has them
const farms = [[1040, 80, 16, 24, 7, 'Agriculture'], [1075, 125, 10, 8, 4, 'Unclassified'], [1030, 130, 11, 9, 5, 'Residential'],
  [1290, 150, 12, 9, 5, 'Residential'], [1270, 120, 14, 20, 6, 'Agriculture']];

// ---- what Overpass has
const node = (x, z, tags) => ({ type: 'node', x, z, tags });
const osm = [node(6, -6, { highway: 'traffic_signals' }), node(-6, 6, { highway: 'traffic_signals' }), node(-96, 4, { highway: 'stop' }),
  node(86, -4, { highway: 'stop' }), node(-60, 0, { highway: 'crossing' }), node(30, 0, { highway: 'crossing' }),
  node(-30, 8, { highway: 'bus_stop' }), node(-84, -8, { emergency: 'fire_hydrant' }), node(22, 8, { emergency: 'fire_hydrant' }),
  node(520, 40, { man_made: 'water_tower', height: '32' }), node(1085, 70, { man_made: 'silo', height: '18' }),
  node(470, -40, { man_made: 'storage_tank', height: '10' }), node(-520, -60, { man_made: 'mast', height: '60' })];
const lamps = [];
for (let x = -240; x <= 240; x += 30) for (const z of [-8.5, 8.5]) if (Math.abs(x) > 5) { lamps.push([x, z]); osm.push(node(x, z, { highway: 'street_lamp' })); }
for (let x = -900; x <= 900; x += 60) osm.push(node(x, -104 - (x > -380 && x < 380 ? 240 : 0), { power: 'pole' }));
for (let x = 500; x <= 2300; x += 300) osm.push(node(x, -520, { power: 'tower' }));
osm.push({ type: 'way', line: [500, -520, 800, -520, 1100, -520, 1400, -520, 1700, -520, 2000, -520, 2300, -520], tags: { power: 'line', voltage: '138000' } });

// ------------------------------------------------ encoders
const varint = (out, v) => { while (v > 127) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); };
const field = (out, f, wire, body) => { varint(out, f * 8 + wire); if (wire === 2) { varint(out, body.length); for (const b of body) out.push(b); } else varint(out, body); };
const zig = v => v < 0 ? -2 * v - 1 : 2 * v;
function mvtLayer(name, features) {
  const keys = [], values = [], out = [];
  const index = (list, v) => { let i = list.indexOf(v); if (i < 0) i = list.push(v) - 1; return i; };
  field(out, 15, 0, 2);
  field(out, 1, 2, [...Buffer.from(name)]);
  for (const f of features) {
    const tags = [], geom = [];
    for (const [k, v] of Object.entries(f.p)) { varint(tags, index(keys, k)); varint(tags, index(values, v)); }
    let cx = 0, cy = 0;
    const to = (x, y) => { varint(geom, zig(x - cx)); varint(geom, zig(y - cy)); cx = x; cy = y; };
    for (const part of f.parts) {
      varint(geom, 9); to(part[0], part[1]);
      if (f.type === 1) continue;
      varint(geom, 2 + 8 * (part.length / 2 - 1));
      for (let i = 2; i < part.length; i += 2) to(part[i], part[i + 1]);
      if (f.type === 3) varint(geom, 15);
    }
    const body = [];
    field(body, 2, 2, tags); field(body, 3, 0, f.type); field(body, 4, 2, geom);
    field(out, 2, 2, body);
  }
  for (const k of keys) field(out, 3, 2, [...Buffer.from(k)]);
  for (const v of values) {
    const body = [];
    if (typeof v === 'string') field(body, 1, 2, [...Buffer.from(v)]);
    else if (Number.isInteger(v) && v >= 0) field(body, 5, 0, v);
    else { const b = Buffer.alloc(8); b.writeDoubleLE(v); varint(body, 25); body.push(...b); }
    field(out, 4, 2, body);
  }
  field(out, 5, 0, 4096);
  return out;
}
function clipRing(pts, axis, bound, keepBelow) {
  const out = [], n = pts.length / 2, inside = i => keepBelow ? pts[2 * i + axis] <= bound : pts[2 * i + axis] >= bound;
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n;
    if (inside(i) !== inside(j)) {
      const t = (bound - pts[2 * j + axis]) / (pts[2 * i + axis] - pts[2 * j + axis]);
      out.push(pts[2 * j] + t * (pts[2 * i] - pts[2 * j]), pts[2 * j + 1] + t * (pts[2 * i + 1] - pts[2 * j + 1]));
    }
    if (inside(i)) out.push(pts[2 * i], pts[2 * i + 1]);
  }
  return out;
}
function vectorTile(tx, ty) {
  const x0 = (tx / NT - U0) * SCALE, z0 = (ty / NT - V0) * SCALE, pad = 40;
  const px = pts => pts.map((v, i) => Math.round((v - (i % 2 ? z0 : x0)) * 4096 / S));
  const near = pts => {
    const xs = pts.filter((_, i) => !(i % 2)), zs = pts.filter((_, i) => i % 2);
    return Math.max(...xs) >= x0 - pad && Math.min(...xs) <= x0 + S + pad && Math.max(...zs) >= z0 - pad && Math.min(...zs) <= z0 + S + pad;
  };
  const here = (x, z) => x >= x0 && x < x0 + S && z >= z0 && z < z0 + S;
  const lines = (list) => list.filter(r => near(r.pts)).map(r => ({ type: 2, parts: [px(r.pts)], p: r.p }));
  const polys = list => list.flatMap(r => {
    if (!near(r.pts)) return [];
    let p = clipRing(r.pts, 0, x0, false); p = clipRing(p, 0, x0 + S, true); p = clipRing(p, 1, z0, false); p = clipRing(p, 1, z0 + S, true);
    return p.length >= 6 ? [{ type: 3, parts: [px(p)], p: r.p }] : [];
  });
  const layers = {
    transportation: lines(roads),
    waterway: lines([{ pts: river, p: { class: 'river' } }]),
    water: polys(waters),
    building: buildings.filter(b => here(b.x, b.z)).map(b => ({ type: 3, parts: [px(b.pts)], p: b.p })),
    landuse: polys(landuse),
    poi: pois.filter(p => here(...p.pts)).map(p => ({ type: 1, parts: [px(p.pts)], p: p.p })),
  };
  const out = [];
  for (const [name, features] of Object.entries(layers)) if (features.length) field(out, 3, 2, mvtLayer(name, features));
  return Buffer.from(out);
}

function image(size, pixel) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) pixels.set(pixel(i, j), (j * size + i) * 4);
  return { width: size, height: size, pixels };
}
function terrarium(z, tx, ty) {
  const n = 2 ** z;
  return image(256, (i, j) => {
    const v = height(((tx + (i + 0.5) / 256) / n - U0) * SCALE, ((ty + (j + 0.5) / 256) / n - V0) * SCALE) + 32768;
    return [Math.floor(v / 256), Math.floor(v) % 256, Math.floor(v * 256) % 256, 255];
  });
}
function mosaic(kind, tx, ty, size) {
  return image(size, (i, j) => {
    const x = ((tx + (i + 0.5) / size) / NT - U0) * SCALE, z = ((ty + (j + 0.5) / size) / NT - V0) * SCALE;
    const c = classAt(x, z);
    if (kind === 'cdl') return [c, c, c, 255];
    const [rgb, ndvi] = LOOK[c], n = noise(x / 9, z / 9, 12) - 0.5;
    if (kind === 'ndvi') { const v = Math.round((clamp(ndvi + 0.1 * n, -1, 1) + 1) * 127.5); return [v, v, v, 255]; }
    const k = 1 + 0.3 * n + 0.18 * (noise(x / 55, z / 55, 13) - 0.5) + 0.08 * (hash(Math.round(x), Math.round(z), 14) - 0.5);
    return [clamp(rgb[0] * k, 0, 255), clamp(rgb[1] * k, 0, 255), clamp(rgb[2] * k, 0, 255), 255];
  });
}
const SETS = {
  leafy_grass: [92, 118, 52], sparse_grass: [128, 128, 78], farm_soil: [122, 92, 64], forest_floor: [88, 74, 50],
  brown_mud: [98, 76, 56], gravel_ground_01: [140, 134, 124], concrete_pavement: [160, 158, 152], rock_face: [122, 116, 108],
  sand_01: [190, 170, 130], snow_02: [232, 236, 244], asphalt_02: [72, 72, 74], gravel_road: [148, 138, 120], dirt: [134, 102, 72],
};
function material(name, kind) {
  const N = 256, id = Object.keys(SETS).indexOf(name), base = SETS[name];
  // noise that repeats across the edges
  const tile = (i, j, cells, c) => {
    const x = i * cells / N, y = j * cells / N, a = Math.floor(x), b = Math.floor(y), fx = x - a, fy = y - b;
    const h = (p, q) => hash(p % cells, q % cells, c + 100 * id);
    return (h(a, b) * (1 - fx) + h(a + 1, b) * fx) * (1 - fy) + (h(a, b + 1) * (1 - fx) + h(a + 1, b + 1) * fx) * fy;
  };
  const bump = (i, j) => tile((i + N) % N, (j + N) % N, 32, 20) + 0.5 * tile((i + N) % N, (j + N) % N, 96, 21);
  return image(N, (i, j) => {
    if (kind === 'nor_gl') return [clamp(128 + 90 * (bump(i - 1, j) - bump(i + 1, j)), 0, 255), clamp(128 + 90 * (bump(i, j + 1) - bump(i, j - 1)), 0, 255), 240, 255];
    const k = 0.55 + 0.6 * bump(i, j) + 0.2 * (hash(i, j, id) - 0.5);
    return [clamp(base[0] * k, 0, 255), clamp(base[1] * k, 0, 255), clamp(base[2] * k, 0, 255), 255];
  });
}

// ------------------------------------------------ the services
// One outside request: { json } | { bytes } | { image: { width, height, pixels } } (the server makes the PNG), or null
// for an address the stand-ins do not know.
function answer(address, body) {
  const u = new URL(address), p = u.pathname;
  let m;
  if (u.hostname === 'tiles.openfreemap.org') {
    if (p === '/planet') return { json: { tiles: ['https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf'] } };
    if ((m = p.match(/^\/planet\/v1\/14\/(\d+)\/(\d+)\.pbf$/))) return { bytes: vectorTile(+m[1], +m[2]) };
  }
  if (u.hostname === 's3.amazonaws.com' && (m = p.match(/^\/elevation-tiles-prod\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/)))
    return { image: terrarium(+m[1], +m[2], +m[3]) };
  if (u.hostname === 'planetarycomputer.microsoft.com') {
    if (p === '/api/data/v1/mosaic/register') return { json: { searchid: JSON.parse(body).collections[0] } };
    if ((m = p.match(/^\/api\/data\/v1\/mosaic\/([\w-]+)\/tiles\/WebMercatorQuad\/14\/(\d+)\/(\d+)@(\d)x\.(jpg|png)$/))) {
      const kind = u.searchParams.has('expression') ? 'ndvi' : m[1] === 'usda-cdl' ? 'cdl' : 'photo';
      return { image: mosaic(kind, +m[2], +m[3], 256 * m[4]) };
    }
  }
  if (u.hostname === 'dl.polyhaven.org' && (m = p.match(/\/1k\/(\w+)\/\w+_(diff|nor_gl)_1k\.jpg$/)) && SETS[m[1]])
    return { image: material(m[1], m[2]) };
  if (u.hostname === 'services2.arcgis.com' && p.endsWith('/USA_Structures_View/FeatureServer/0/query')) {
    const [w, s, e, n] = u.searchParams.get('geometry').split(',').map(Number);
    const features = farms.filter(([x, z]) => lonOf(x) >= w && lonOf(x) < e && latOf(z) >= s && latOf(z) < n).map(([x, z, fw, fd, h, occ]) => {
      const r = rect(x, z, fw, fd), c = [0, 1, 2, 3, 0].map(i => [lonOf(r[2 * i]), latOf(r[2 * i + 1])]);
      return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [c] }, properties: { HEIGHT: h, OCC_CLS: occ, OUTBLDG: null } };
    });
    return { json: { type: 'FeatureCollection', features } };
  }
  if (p.endsWith('/api/interpreter')) {
    const [s, w, n, e] = decodeURIComponent(body.replace(/^data=/, '')).match(/\[bbox:([^\]]+)\]/)[1].split(',').map(Number);
    const x0 = xOf(w), x1 = xOf(e), z0 = zOf(n), z1 = zOf(s), here = (x, z) => x >= x0 && x < x1 && z >= z0 && z < z1;
    const elements = osm.flatMap(o => {
      if (o.type === 'node') return here(o.x, o.z) ? [{ type: 'node', lat: latOf(o.z), lon: lonOf(o.x), tags: o.tags }] : [];
      const geometry = [];
      for (let i = 0; i < o.line.length; i += 2) geometry.push({ lat: latOf(o.line[i + 1]), lon: lonOf(o.line[i]) });
      return here(o.line[0], o.line[1]) ? [{ type: 'way', geometry, tags: o.tags }] : [];
    });
    return { json: { elements } };
  }
  return null;
}

// The viewer's damage reply: a tornado's swath of peak gusts (m/s x 10, 25 m cells, x east, y north) across the town.
function damage() {
  const fine = [], ax = -270, ay = 40, bx = 30, by = 240, dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
  for (let i = -16; i < 8; i++) for (let j = -2; j < 14; j++) {
    const x = (i + 0.5) * 25, y = (j + 0.5) * 25, d = Math.abs((x - ax) * dy - (y - ay) * dx) / L;
    const g = 76 * Math.exp(-((d / 95) ** 2)) * (0.9 + 0.2 * hash(i, j, 15));
    if (g > 30) fine.push([i, j, Math.round(g * 10)]);
  }
  return { ver: 1, reset: false, cell: [25, 250], fine, coarse: [] };
}

// Runs inside the game's tile worker before its own code: outside requests go to the harness's server.
const workerPrelude = `(() => {
  const real = self.fetch.bind(self), imports = self.importScripts.bind(self);
  const outside = u => /^https?:/.test(u) && !u.startsWith(self.location.origin);
  self.fetch = (u, o) => real(outside(String(u)) ? '/standin?u=' + encodeURIComponent(u) : u, o);
  // (earcut from the CDN: not fetched; the worker's own fan fallback is exact on these rectangles)
  self.importScripts = (...a) => { if (a.some(u => outside(String(u)))) throw new Error('blocked by the harness'); return imports(...a); };
})();
`;

module.exports = { SEED, answer, damage, lamps, workerPrelude };
