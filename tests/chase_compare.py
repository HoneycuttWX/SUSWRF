"""Compare Chase renderer builds:  python -m tests.chase_compare OUT --variant A=ROOT [--variant B=ROOT,WEB] --runs 3 -- <harness args>

Interleaved runs (A B, B A, A B ...) of tests.chase_gpu_temporal, after one discarded warm-up run each, then
  - per scene: the median and range over runs of GPU ms, with the SM clock and performance states during each run.
    A GPU time only means something at one clock: a variant pair whose clocks differ by over 5 % is marked NOT COMPARABLE.
  - per picture that every variant has: the metrics below, on a region (default: everything above the ground).
ROOT is a patch copy (its arhtmodelviewer and web/); WEB another web folder.  --lock CMD is put before each run.
python -m tests.chase_compare --images DIR_OR_PNG ... [--roi x0,y0,x1,y1] only measures pictures.

Metrics (8-bit luma; lower is smoother, and an over-smoothed picture also scores low: look at the pictures too):
  grain    noise sigma, Immerkaer's 3x3 operator                        ripple  coherent 2-8 px stripes, any direction
  rows     the part of ripple in horizontal stripes                     cols    ... in vertical stripes
  worst    ripple of the worst 64-pixel square: a small ringed patch does not show in the whole picture's figure
  boxy     strong edges within 8 degrees of an axis / the share an isotropic picture has (1 = none)
  detail   texture at 2-8 px that is not coherent stripes (falls when a build only blurs)
  flicker  mean |difference| between consecutive frames, and its 99th percentile
"""
import argparse, json, pathlib, re, statistics, subprocess, sys

import numpy as np


def luma(path):
    from PIL import Image
    return np.asarray(Image.open(path).convert('L'), np.float64)


def crop(a, roi):
    h, w = a.shape
    x0, y0, x1, y1 = roi
    return a[int(y0 * h):int(y1 * h), int(x0 * w):int(x1 * w)]


def metrics(a):
    from scipy import ndimage as nd
    lap = nd.convolve(a, np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], float))[1:-1, 1:-1]
    grain = np.sqrt(np.pi / 2) * np.abs(lap).mean() / 6
    band = nd.gaussian_filter(a, 1.2) - nd.gaussian_filter(a, 4.0)
    gx, gy = nd.sobel(nd.gaussian_filter(band, 1.0), 1), nd.sobel(nd.gaussian_filter(band, 1.0), 0)
    jx, jy, jc = (nd.gaussian_filter(v, 5.0) for v in (gx * gx, gy * gy, gx * gy))
    coh = np.sqrt((jx - jy) ** 2 + 4 * jc ** 2) / (jx + jy + 1e-6)
    ang = np.degrees(0.5 * np.arctan2(2 * jc, jx - jy))             # the stripes' normal: 0 = vertical stripes
    # stripes repeat: an isolated edge is coherent too, so ask for sign changes along the normal
    s = np.sign(band) * (np.abs(band) > 0.15)
    many = nd.uniform_filter((np.maximum(np.abs(np.diff(s, axis=0, prepend=s[:1])), np.abs(np.diff(s, axis=1, prepend=s[:, :1]))) > 1).astype(float), 25)
    # ripple is faint; leave out the surroundings of real outlines (the horizon, a cloud's edge against the sky)
    outline = nd.gaussian_gradient_magnitude(a, 3.0) > 3.0
    keep = ~nd.binary_dilation(outline, iterations=8)
    if keep.mean() < 0.1: keep[:] = True
    e = band ** 2 * keep / keep.mean()
    rep = np.clip(many / 0.06, 0, 1)
    stripe = e * coh ** 2 * rep
    worst = np.sqrt(nd.uniform_filter(band ** 2 * keep * coh ** 2 * rep, 64)[::16, ::16].max())
    rms = lambda v: float(np.sqrt(v.mean()))
    g = nd.gaussian_filter(a, 1.5)
    hx, hy = nd.sobel(g, 1), nd.sobel(g, 0)
    mag = np.hypot(hx, hy)
    strong = mag > max(8.0, np.percentile(mag, 97))
    d = np.degrees(np.arctan2(np.abs(hy), np.abs(hx)))[strong]
    boxy = float(((d < 8) | (d > 82)).mean() / (16 / 90)) if strong.sum() > 200 else None
    return dict(grain=float(grain), ripple=rms(stripe), worst=float(worst), rows=rms(stripe * (np.abs(ang) > 82)), cols=rms(stripe * (np.abs(ang) < 8)),
                boxy=boxy, detail=rms(e * (1 - coh ** 2 * rep)))


def flicker(a, b):
    d = np.abs(a - b)
    return float(d.mean()), float(np.percentile(d, 99))


def frame(p):
    m = re.search(r'_f(\d+)\.png$', p.name)
    return (p.name[:m.start()], int(m[1])) if m else (p.stem, None)


def measure(files, roi):
    out = {}
    pics = {frame(p): p for p in files}
    for (name, n), p in sorted(pics.items(), key=lambda i: (i[0][0], i[0][1] or 0)):
        a = crop(luma(p), roi)
        r = metrics(a)
        after = pics.get((name, n + 1)) if n is not None else None
        r['flicker'], r['flicker99'] = flicker(a, crop(luma(after), roi)) if after else (None, None)
        out[p.name] = r
    return out


def table(rows):
    w = [max(len(str(r[i])) for r in rows) for i in range(len(rows[0]))]
    return '\n'.join('  '.join(str(c).ljust(k) for c, k in zip(r, w)).rstrip() for r in rows)


def num(v, n=2): return '-' if v is None else f'{v:.{n}f}'


KEYS = ('grain', 'ripple', 'worst', 'rows', 'cols', 'boxy', 'detail', 'flicker', 'flicker99')


def run_all(args, extra):
    out = pathlib.Path(args.out).resolve(); out.mkdir(parents=True, exist_ok=True)
    variants = {}
    for v in args.variant:
        name, where = v.split('=', 1)
        root, _, web = where.partition(',')
        variants[name] = (root, web)
    order = [(n, None) for n in variants]                            # the warm-up (shader caches), discarded
    for i in range(args.runs):
        order += [(n, i) for n in (list(variants) if i % 2 == 0 else list(variants)[::-1])]
    results = {n: [] for n in variants}
    for name, i in order:
        root, web = variants[name]
        tag = f'{name}_{"warm" if i is None else i}'
        cmd = args.lock.split() + [sys.executable, '-m', 'tests.chase_gpu_temporal', '--root', root, *(['--web', web] if web else []),
               '--profile-dir', str(out / ('profile_' + name)), '--output', str(out / (tag + '.json')), *extra]
        if i == args.runs - 1: cmd += ['--shot-dir', str(out / name), '--tag', 's']   # (a capture stalls a frame: last run only)
        with open(out / (tag + '.log'), 'w') as log: rc = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT).returncode
        print(tag, 'rc', rc, flush=True)
        if rc: raise SystemExit(f'{tag} failed: see {out / (tag + ".log")}')
        if i is not None: results[name].append(json.loads((out / (tag + '.json')).read_text()))
    return out, results


MIN_READS = 20   # GPU timer reads in one scene of one run


def speed(results):
    rows, clocks, notes = [('variant', 'scene', 'runs', 'reads', 'gpu ms median', 'range', 'fps', '1% low', 'retained', 'SM MHz', 'mem MHz', 'pstates')], {}, []
    for name, rs in results.items():
        smi = [x for r in rs for x in r['nvidia_smi'].get('samples') or [] if x.get('util', 0) > 5]
        sm, mem = ([x[k] for x in smi] for k in ('sm', 'mem'))
        clocks[name] = (statistics.median(sm), statistics.median(mem)) if smi else None
        c = [f'{int(statistics.median(a))} ({min(a)}-{max(a)})' if a else '-' for a in (sm, mem)]
        med = lambda k: [r[k] for r in rs if r.get(k) is not None]
        each = [r.get('scene_gpu_ms') or {'all': r['gpu_frame_ms']} for r in rs]
        for scene in dict.fromkeys(k for e in each for k in e):      # (a run with no timer read in a scene still counts as a gap)
            got = [e[scene] for e in each if e.get(scene) and e[scene].get('p50')]
            v, reads = [g['p50'] for g in got], sum(g.get('n') or 0 for g in got)
            if len(got) < len(rs) or min(g.get('n') or 0 for g in got) < MIN_READS:
                notes.append(f'{name} {scene}: TOO FEW timer reads, {[(e.get(scene) or {}).get("n", 0) for e in each]} a run; no conclusion from its GPU ms')
            rows.append((name, scene, len(v), reads, num(statistics.median(v)) if v else '-', f'{min(v):.2f}-{max(v):.2f}' if v else '-',
                         *(num(statistics.median(med(k)), 3 if k == 'retained' else 1) if med(k) else '-' for k in ('avg_fps', 'low1_fps', 'retained')),
                         *c, '/'.join(sorted({x['pstate'] for x in smi})) or '-'))
    first = next(iter(clocks))
    for n, c in clocks.items():
        if n != first and (not c or not clocks[first] or any(abs(p / q - 1) > .05 for p, q in zip(c, clocks[first]))):
            notes.append(f'GPU ms of {first} and {n}: NOT COMPARABLE, clocks {clocks[first]} against {c}')
    return table(rows) + ('\n' + '\n'.join(notes) if notes else '')


def pictures(sets, roi):
    data = {n: measure(sorted(pathlib.Path(p).glob('*.png')) if pathlib.Path(p).is_dir() else [pathlib.Path(p)], roi) for n, p in sets.items()}
    common = [f for f in next(iter(data.values())) if all(f in d for d in data.values())] if len({len(d) for d in data.values()}) else []
    rows = [('picture', 'variant', *KEYS)]
    for f in common or []:
        for n, d in data.items(): rows.append((f, n, *(num(d[f][k]) for k in KEYS)))
    if not common:
        for n, d in data.items():
            for f, m in d.items(): rows.append((f, n, *(num(m[k]) for k in KEYS)))
    return table(rows), data


def main():
    argv, extra = sys.argv[1:], []
    if '--' in argv: argv, extra = argv[:argv.index('--')], argv[argv.index('--') + 1:]
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('out', nargs='?')
    ap.add_argument('--variant', action='append', default=[])
    ap.add_argument('--runs', type=int, default=3)
    ap.add_argument('--lock', default='')
    ap.add_argument('--images', nargs='+')
    ap.add_argument('--roi', default='0,0,1,0.62', help='fractions of the picture: x0,y0,x1,y1')
    args = ap.parse_args(argv)
    roi = tuple(float(v) for v in args.roi.split(','))
    if args.images:
        print(pictures({pathlib.Path(p).name: p for p in args.images}, roi)[0]); return
    if not args.out or not args.variant: ap.error('OUT and --variant, or --images')
    out, results = run_all(args, extra)
    text = speed(results)
    sets = {n: out / n for n in results if (out / n).is_dir()}
    if sets: text += '\n\n' + pictures(sets, roi)[0]
    (out / 'compare.txt').write_text(text + '\n')
    print(text)


if __name__ == '__main__':
    main()
