"""Scene-by-scene comparison of temporal clouds with native ones, against the native path's own run-to-run noise.

  python -m tests.temporal_visual REF REF2 NAME=DIR [NAME=DIR ...] [--json OUT] [--sheet DIR]

Every folder holds captures of the same  tests/chase_gpu_temporal.py --mature SCENES --tag s  run.  REF and REF2 are two
runs with --temporal off (REF2 may be -): what differs between them is the noise floor.  Per scene and folder (8-bit luma, native REF):
  ssim, ssim_min   mean and worst frame           mae, p99    absolute error
  flick            mean |second difference| over consecutive frames; x is its ratio to REF's
  pops             pixels per frame that leave both neighbours by > 24 the same way, beyond REF's own change there
  line             pixels a frame on such rows, the mean (the length of the wrong line: steadier than its worst spot)
  dash             the worst row segment: mean |error| over 24 x 1 px that the rows 3 above and below do not share
                   (a horizon dash or a dark line), and how many frames have one over 12
--sheet writes, per scene, the worst frame of the first NAME: REF | NAME | 4 x difference.
"""
import argparse, json, pathlib, re, sys

import numpy as np

from tests.temporal_compare import load, luma, ssim


def runs(folder):
    out = {}
    for p in sorted(pathlib.Path(folder).glob('*.png')):
        m = re.match(r'.*?_(.+)_f(\d+)\.png$', p.name)
        if m: out.setdefault(m[1], {})[int(m[2])] = p
    return out


def dash(ref, test, n=24):
    """The worst thin horizontal error: a 1 px row segment that the rows 3 px above and below do not share."""
    d = test - ref
    k = np.cumsum(np.pad(d, ((0, 0), (1, 0))), 1)
    m = (k[:, n:] - k[:, :-n]) / n
    c = m[3:-3]
    s = np.minimum(np.abs(c - m[:-6]), np.abs(c - m[6:]))
    i = int(s.argmax())
    y, x = divmod(i, s.shape[1])
    return float(s.flat[i]), y + 3, x, int((s > 12).sum())


def scene(ref, test):
    fr = sorted(set(ref) & set(test))
    R, T = {}, {}
    o = dict(ssim=[], mae=[], p99=[], dash=[])
    for f in fr:
        R[f], T[f] = (luma(load(d[f])).astype(np.float32) for d in (ref, test))
        e = np.abs(R[f] - T[f])
        o['ssim'].append(ssim(R[f], T[f])); o['mae'].append(float(e.mean())); o['p99'].append(float(np.percentile(e, 99)))
        o['dash'].append(dash(R[f], T[f]))
    fk, pops = [[], []], []
    for f in fr:
        if f - 1 not in R or f + 1 not in R: continue
        spike = []
        for i, s in enumerate((R, T)):
            a, b = s[f] - s[f - 1], s[f] - s[f + 1]
            fk[i].append(float(np.abs(a + b).mean()))
            spike.append(np.where(a * b > 0, np.sign(a) * np.minimum(np.abs(a), np.abs(b)), 0))
        pops.append(int(((np.abs(spike[1]) > 24) & (np.abs(spike[1] - spike[0]) > 16)).sum()))
    d = [v[0] for v in o['dash']]; w = int(np.argmax(d))
    return dict(n=len(fr), ssim=float(np.mean(o['ssim'])), ssim_min=min(o['ssim']), worst=fr[int(np.argmin(o['ssim']))],
                mae=float(np.mean(o['mae'])), p99=float(np.mean(o['p99'])),
                flick=float(np.mean(fk[1])) if fk[1] else None,
                flick_x=float(np.mean(fk[1]) / max(np.mean(fk[0]), 1e-3)) if fk[1] else None,
                pops=float(np.mean(pops)) if pops else None, pops_max=max(pops) if pops else None,
                dash=d[w], dash_at=[fr[w], o['dash'][w][1], o['dash'][w][2]], dash_n=sum(v > 12 for v in d),
                line=float(np.mean([v[3] for v in o['dash']])),
                per_frame={f: [round(o['ssim'][i], 4), round(o['mae'][i], 2), round(d[i], 1)] for i, f in enumerate(fr)})


def job(a):
    return a[0], a[1], scene(a[2], a[3])


def sheet(ref, test, path):
    from PIL import Image
    a, b = load(ref), load(test)
    h = np.concatenate([a, b, np.clip(np.abs(b - a) * 4, 0, 255)], 1).astype(np.uint8)
    im = Image.fromarray(h); im.resize((im.width * 2 // 3, im.height * 2 // 3), Image.LANCZOS).save(path)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('ref'); ap.add_argument('ref2'); ap.add_argument('tests', nargs='+')
    ap.add_argument('--json'); ap.add_argument('--sheet')
    a = ap.parse_args()
    ref, out = runs(a.ref), {}
    cols = [('noise', runs(a.ref2))] if a.ref2 != '-' else []
    cols += [(t.split('=', 1)[0], runs(t.split('=', 1)[1])) for t in a.tests]
    print(f'{"scene":12s}{"":10s}  ssim   min     mae   p99   flick    x   pops/max    line   dash @frame,y,x  n>12')
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor(8) as pool:
        for s, name, r in pool.map(job, [(s, name, ref[s], d[s]) for s in ref for name, d in cols if s in d]):
            out.setdefault(s, {})[name] = r
            f = lambda v, w, p: ' ' * (w - 1) + '-' if v is None else f'{v:{w}.{p}f}'
            print(f'{s:12s}{name:10s}{r["ssim"]:.4f} {r["ssim_min"]:.4f} {r["mae"]:6.2f}{r["p99"]:6.1f}{f(r["flick"], 8, 3)}{f(r["flick_x"], 6, 2)}'
                  f'{f(r["pops"], 6, 0)}/{r["pops_max"]}  {r["line"]:6.0f} {r["dash"]:6.1f} {r["dash_at"]} {r["dash_n"]}/{r["n"]}', flush=True)
    for s in ref:
        name, d = cols[-len(a.tests)]
        if a.sheet and name in out.get(s, {}):
            pathlib.Path(a.sheet).mkdir(parents=True, exist_ok=True)
            w = out[s][name]['worst']
            sheet(ref[s][w], d[s][w], pathlib.Path(a.sheet) / f'{s}_f{w:04d}.png')
    if a.json: pathlib.Path(a.json).write_text(json.dumps(out, indent=1))


if __name__ == '__main__':
    sys.exit(main())
