// A camera under the model's smooth ground (a dip of the detailed map): the sky's ground search takes it lower there, so the
// horizon is not specks of ground and sky. The real hook of chase/render.js cloudParts on volume.js's shader, and groundDip.
// node tests/low_camera_ground.cjs
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = f => fs.readFileSync(path.join(__dirname, '../web/js', f), 'utf8').replace(/\r\n/g, '\n');
const render = read('chase/render.js'), vol = read('volume.js');
const cut = (from, to) => { const a = render.indexOf(from), b = render.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return render.slice(a, b); };

const fsCloud = vol.slice(vol.indexOf('uniform vec3 toKm;'));          // (the cloud pass's, after the plain 3-D one's)
const hook = cut("    const gAt = '  float gcross(", "    // the cloud's detail carried with the storm");
const src = new Function('src', 'GDIP_KM', 'console', hook + '; return src;')(fsCloud, '4.0', { warn: m => assert.fail(m) });
assert.ok(src.includes('float gclear(vec3 p) { return p.z - gs(p.xy); }') && src.includes('if (p.z < gs(p.xy)) tb = tm;'));
assert.ok(src.indexOf('float gz(vec2 xy)') < src.indexOf('float gs(vec2 xy)') && src.indexOf('float gs(vec2 xy)') < src.indexOf('float gcross('));

const dip = new Function('terrain', 'gMap', 'box', cut('  function groundDip(eye)', '  function terrain(') + '; return groundDip;');
const d = dip(() => 300, {}, [0, 0, 1, 1]);
assert.strictEqual(d([0, 0, 302]), 0);                                 // over it: nothing changes
assert.strictEqual(d([0, 0, 297]), 3.5);                               // under it: to half a metre below the eye
assert.strictEqual(dip(() => 300, null, null)([0, 0, 0]), 0);          // a flat run
console.log('PASS a low camera is never under the ground the sky is drawn with');
