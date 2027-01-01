// web/js/gpu/pipelines.json from WebGPU captures: the pipelines each program was drawn with, which the layer then makes ahead.
//   node tests/webgpu/parity.cjs capture --web web --out DIR --gpu webgpu      (every scene)
//   node tools/webgpu/pipelines.cjs DIR [DIR ...] [--check]
// A changed shader has another number, so run it again after one; until then that shader's pipelines are made at their first draw.
// --check writes nothing and ends with 1 when the captures used a pipeline the file lacks.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const file = path.resolve(__dirname, '../../web/js/gpu/pipelines.json'), args = process.argv.slice(2), check = args.includes('--check'), out = {};
for (const dir of args.filter(a => a !== '--check')) for (const s of JSON.parse(fs.readFileSync(path.join(dir, 'capture.json'), 'utf8')).scenes)
  for (const [program, list] of Object.entries(s.recipes || {})) for (const r of list) if (!(out[program] ??= []).some(x => x.key === r.key)) out[program].push(r);
const count = o => Object.values(o).reduce((n, l) => n + l.length, 0);
if (!count(out)) { console.error('no pipelines in these captures'); process.exit(2); }
if (check) {
  const had = JSON.parse(fs.readFileSync(file, 'utf8')), lacks = Object.entries(out).flatMap(([p, l]) => l.filter(r => !had[p]?.some(x => x.key === r.key)).map(r => p + ' ' + r.key));
  console.log(`${count(out)} used, ${lacks.length} not in the file`); lacks.forEach(l => console.log('  ' + l)); process.exit(lacks.length ? 1 : 0);
}
const sorted = Object.keys(out).sort().map(p => JSON.stringify(p) + ':[\n' + out[p].sort((a, b) => a.key < b.key ? -1 : 1).map(r => JSON.stringify(r)).join(',\n') + ']');
fs.writeFileSync(file, '{' + sorted.join(',\n') + '}\n');
console.log(`${Object.keys(out).length} programs, ${count(out)} pipelines, ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
