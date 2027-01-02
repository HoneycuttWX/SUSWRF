// The chase page rests when no storm is being made and no hand is on it (priority.js rest). node tests/page_rest.cjs
'use strict';
const assert = require('assert'), { rest } = require('../web/js/chase/priority.js');
const now = 1e6, far = now - 60000, at = (o, n = now) => rest({ run: { status: 'stopped' }, replay: null, heard: now, input: far, busy: false, watching: false, ...o }, n);
for (const s of ['stopped', 'stopping', 'paused', 'error', 'none']) assert.deepStrictEqual(at({ run: { status: s } }), { quiet: true, fps: 10 }, s);
assert.strictEqual(at({ run: null }).fps, 10);
for (const s of ['running', 'building', 'waiting', 'ready']) assert.deepStrictEqual(at({ run: { status: s } }), { quiet: false, fps: 0 }, s);
assert.strictEqual(at({ run: { status: 'running' }, heard: now - 16000 }).fps, 10);        // the server closed: the run as last heard of
assert.deepStrictEqual(at({ input: now - 5000 }), { quiet: true, fps: 0 });                // someone is at it
assert.strictEqual(at({ busy: true }).fps, 0);                                             // rolling, other chasers, a recording
assert.strictEqual(at({ watching: true }).fps, 30);
assert.strictEqual(at({ run: { status: 'stopped', testdrive: true }, heard: far }).quiet, false);
assert.strictEqual(at({ replay: { paused: false } }).quiet, false);
assert.strictEqual(at({ replay: { paused: true } }).fps, 10);
console.log('PASS the page rests only when nothing is happening');
