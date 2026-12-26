"""Artifact metrics for pictures of tests/cloud_suite.py (pure CPU).

  python -m tests.cloud_metrics selftest                       the metrics against pictures with known faults
  python -m tests.cloud_metrics NAME=DIR [NAME=DIR ...] [--json F]

Per scene, on the sky above the horizon only, 8-bit luma levels:
  grid    regular patterns: share (%) of textured 128 px tiles with a spectral line (period 4 .. 48 px: at full and at half size) far over the
          tile's own spectrum at that frequency and over half a level; gamp the median amplitude (levels) of those lines
  lines   contour lines and steps: share (per mille) of pixels on thin, straight-ish ridges or edges >= 40 px long that
          stand in an otherwise smooth neighbourhood
  grain   pixel noise, the sigma in the smoothest third of the 16 px tiles
  speck   per mille of pixels over 4 levels off their 3 x 3 median: dither dots on cloud edges and lit sides
  flick   mean |second difference| of 3 consecutive frames (a still camera: noise in time; moving: also the motion)
  clip    % of pixels with a channel >= 254;  black  % with luma <= 6
  dark    texture in the darkest quarter: mean |band-pass 2 .. 8 px| (0: featureless);  p5 p50 p95 of luma
Sensitivity (selftest): a grid of +-1 level shows in ~10 % of the tiles, +-2 in ~20 %, +-4 in nearly all; steps from
~3 levels.  Streaks (rain, striations) raise "lines" too.  Numbers point at places to look; they do not replace looking.  Real structure can raise "lines"; compare builds.
"""
import argparse, json, math, pathlib, re, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from scipy import ndimage as nd

N = 128
_w = np.outer(np.hanning(N), np.hanning(N)); _w /= math.sqrt((_w ** 2).mean())
_f = np.hypot(*np.meshgrid(np.fft.fftfreq(N), np.fft.fftfreq(N), indexing='ij')); _r = np.rint(_f * N).astype(int)
_ok = (_f >= 1 / 24) & (_f <= 1 / 4)
_dirs = []                                                     # 9 bins each way along 4 directions, the peak's own +-3 left out
for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
    m = np.zeros((19, 19), bool)
    for t in range(-9, 10):
        if abs(t) > 3: m[9 + t * dy, 9 + t * dx] = True
    _dirs.append(m)
LINE = 9.5                                                    # see selftest: clean cloud textures stay under it


def luma(a): return a[..., 0] * .2126 + a[..., 1] * .7152 + a[..., 2] * .0722


def load(p):
    from PIL import Image
    return np.asarray(Image.open(p).convert('RGB'), np.float32)


def grid(y):
    return _grid(y) + [(q, a, 2 * j, 2 * i, 2 * p, t) for q, a, j, i, p, t in _grid(nd.zoom(nd.gaussian_filter(y, .8), .5, order=1))]


def _grid(y):
    """[(peak over the ring's level, amplitude, row, column, period, angle)] of each textured tile."""
    out = []
    for j in range(0, y.shape[0] - N + 1, N // 2):
        for i in range(0, y.shape[1] - N + 1, N // 2):
            t = y[j:j + N, i:i + N]; h = t - nd.gaussian_filter(t, 14)
            if h.std() < .35: continue
            p = np.abs(np.fft.fft2(h * _w)) ** 2 / N ** 4
            s = nd.uniform_filter(p, 3, mode='wrap')
            # a line stands over its ring, over the bins round it and over every straight run of bins through it (a
            # streaky texture's whole spectrum lies along one)
            lab = np.where(_ok, _r, 0)
            med = nd.median(s, lab, np.arange(0, _r.max() + 1))
            q = np.where(_ok, s / np.maximum(np.maximum(med[lab], np.maximum.reduce([nd.median_filter(s, 9, mode='wrap')] + [nd.median_filter(s, footprint=m, mode='wrap') for m in _dirs])), 1e-9), 0)
            k = int(q.argmax()); a, b = divmod(k, N)
            out.append((float(q.flat[k]), 2 * math.sqrt(float(s[a, b]) * 9), j, i, 1 / float(_f[a, b]), math.degrees(math.atan2(np.fft.fftfreq(N)[a], np.fft.fftfreq(N)[b])) % 180))
    return out


def lines(y):
    g = nd.gaussian_filter(y, 1)
    gx, gy = nd.sobel(g, 1) / 8, nd.sobel(g, 0) / 8
    e = np.hypot(gx, gy)
    J = [nd.gaussian_filter(v, 3) for v in (gx * gx, gy * gy, gx * gy)]
    coh = np.sqrt((J[0] - J[1]) ** 2 + 4 * J[2] ** 2) / (J[0] + J[1] + .02)
    smooth = nd.median_filter(e[::3, ::3], 11)                            # the neighbourhood's usual texture
    smooth = np.kron(smooth, np.ones((3, 3), np.float32))[:y.shape[0], :y.shape[1]]
    m = (e > .35 + 2.1 * smooth) & (coh > .7)
    lab, n = nd.label(m, np.ones((3, 3)))
    if not n: return 0.0, np.zeros_like(m)
    sl = nd.find_objects(lab); size = np.bincount(lab.ravel())
    keep = np.zeros(n + 1, bool)
    for k, s in enumerate(sl, 1):
        L = math.hypot(s[0].stop - s[0].start, s[1].stop - s[1].start)
        keep[k] = L >= 40 and size[k] / L < 6
    m = keep[lab]
    return 1000 * float(m.mean()), m


def grain(y):
    k = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], np.float32)               # Immerkaer 1996
    a = np.abs(nd.convolve(y, k))
    h, w = (v // 16 * 16 for v in y.shape)
    t = a[:h, :w].reshape(h // 16, 16, w // 16, 16).mean((1, 3)).ravel() * math.sqrt(math.pi / 2) / 6
    return float(np.sort(t)[:max(1, len(t) // 3)].mean())


def speck(y): return 1000 * float((np.abs(y - nd.median_filter(y, 3)) > 4).mean())


def still(a):
    y = luma(a); g = grid(y); hit = [t for t in g if t[0] > LINE and t[1] > .5]
    d = y <= np.percentile(y, 25)
    bp = np.abs(nd.gaussian_filter(y, 1) - nd.gaussian_filter(y, 4))
    p = np.percentile(y, [5, 50, 95])
    return dict(grid=100 * len(hit) / max(1, len(g)), gamp=float(np.median([t[1] for t in hit])) if hit else 0.0, lines=lines(y)[0], grain=grain(y), speck=speck(y),
                clip=100 * float((a.max(-1) >= 254).mean()), black=100 * float((y <= 6).mean()), dark=float(bp[d].mean()),
                p5=float(p[0]), p50=float(p[1]), p95=float(p[2]))


def horizon(name, h):
    from tests import cloud_scenes as CS
    s = CS.ALL[name]; e, t = s['eye'], s['look']; fov = min(s.get('fov', 1.1), s.get('zoom', 9))
    p = math.atan2(t[2] - e[2], math.hypot(t[0] - e[0], t[1] - e[1]))
    return int(max(h * .3, min(h, h / 2 * (1 + math.tan(p) / math.tan(fov / 2)) - 4)))


def scene(job):
    name, d, files = job
    A = {f: load(p) for f, p in files.items()}
    cut = horizon(name, next(iter(A.values())).shape[0])
    A = {f: a[:cut] for f, a in A.items()}
    fr = sorted(A); pick = fr if len(fr) <= 3 else [fr[0], fr[len(fr) // 2], fr[-1]]
    ms = [still(A[f]) for f in pick]
    o = {k: round(float(np.mean([m[k] for m in ms])), 3) for k in ms[0]}
    fl = [float(np.abs(luma(A[f - 1]) - 2 * luma(A[f]) + luma(A[f + 1])).mean()) for f in fr if f - 1 in A and f + 1 in A]
    o['flick'] = round(float(np.mean(fl)), 3) if fl else None
    return name, d, o


def read(folder):
    out = {}
    for p in sorted(pathlib.Path(folder).glob('*.png')):
        m = re.fullmatch(r'(.+)_f(\d+)', p.stem)
        if m: out.setdefault(m[1], {})[int(m[2])] = p
    return out


def fbm(n, seed, slope=1.7):
    r = np.random.default_rng(seed); f = np.hypot(*np.meshgrid(np.fft.fftfreq(n), np.fft.fftfreq(n), indexing='ij')); f[0, 0] = 1
    v = np.fft.ifft2(np.fft.fft2(r.normal(size=(n, n))) / f ** slope).real; return (v - v.mean()) / v.std()


def selftest():
    y, x = np.mgrid[:512, :512].astype(np.float32); C = []; bad = 0
    def show(t, a, seq=None):
        g = grid(a); hit = [q for q in g if q[0] > LINE]
        r = dict(grid=100 * len(hit) / len(g), gmax=max(q[0] for q in g), per=float(np.median([q[4] for q in hit])) if hit else 0, amp=float(np.median([q[1] for q in hit])) if hit else 0, lines=lines(a)[0], grain=grain(a))
        print(f'{t:44s}', ' '.join(f'{k} {v:7.2f}' for k, v in r.items())); return r
    def want(c, t):
        nonlocal bad
        if not c: bad += 1; print('   FAILED:', t)
    base = [110 + 28 * fbm(512, s) for s in range(4)]
    b = [show(f'clean cloud texture {i}', a) for i, a in enumerate(base)]
    s = show('clean, rougher (slope 1.3)', 110 + 20 * fbm(512, 9, 1.3)); st = show('clean, streaky (stretched 4x)', 110 + 24 * nd.zoom(fbm(512, 5)[:128], (4, 1), order=1))
    want(max(q['grid'] for q in b + [s, st]) <= 2, 'clean textures must not count as grids')
    for amp in (1, 2, 4):
        g = show(f'+ slanted grid, period 11 px, amplitude {amp}', base[0] + amp * (np.sin(2 * np.pi * (x * .9 + y * .43) / 11) + np.sin(2 * np.pi * (y * .9 - x * .43) / 11)))
        if amp >= 2: want(g['grid'] > (15 if amp == 2 else 80) and abs(g['per'] - 11) < 2, 'the grid is found, with its period')
    w = 1 + .5 * y / 512
    g = show('+ perspective grid, amplitude 3', base[1] + 3 * np.sin(2 * np.pi * x / (10 * w)) * np.sin(2 * np.pi * np.log(w) * 60)); want(g['grid'] > 15, 'a grid in perspective')
    sm = 110 + 40 * fbm(512, 3, 2.6); c0 = show('clean, smooth cloud', sm)
    for step in (1.5, 3, 6):
        c = show(f'+ terraces: steps of {step} levels every {4 * step}', np.floor(sm / (4 * step)) * step + sm * .75)
        if step >= 3: want(c['lines'] > 4 * c0['lines'] + 1, 'contour steps are found')
    rn = np.random.default_rng(1).normal(size=(512, 512))
    for q in (.5, 1, 2, 4):
        n = show(f'smooth + noise sigma {q}', sm + q * rn); want(abs(n['grain'] / math.hypot(q, c0['grain']) - 1) < .2, 'grain gives the sigma')
    seq = [sm + np.random.default_rng(k).normal(size=sm.shape) for k in range(3)]
    f = float(np.abs(seq[0] - 2 * seq[1] + seq[2]).mean()); print(f'flicker of sigma 1 noise: {f:.2f} (expected {math.sqrt(6) * .798:.2f})'); want(abs(f - 1.954) < .05, 'flicker')
    dots = sm.copy(); r = np.random.default_rng(4); q = r.random(sm.shape) < .3; q[:, 256:] = False; dots[q] += 12
    a, b2, c2 = speck(sm), speck(base[0]), speck(dots); print(f'speck: smooth {a:.2f}, clean texture {b2:.2f}, 30 % dots of 12 levels on half of it {c2:.1f} per mille'); want(a < 1 and b2 < 1 and 60 < c2 < 160, 'dots are found')
    a = np.repeat((sm - 40)[..., None] * 2.2, 3, 2).clip(0, 255); print('clip', {k: round(v, 2) for k, v in still(a.astype(np.float32)).items()}, 'true share', round(100 * float((a[..., 0] >= 254).mean()), 2))
    print('SELFTEST', 'FAILED' if bad else 'passed'); return bad


def main():
    if sys.argv[1:] == ['selftest']: sys.exit(1 if selftest() else 0)
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); a.add_argument('dirs', nargs='+'); a.add_argument('--json'); o = a.parse_args()
    jobs = [(s, n, f) for n, d in (v.split('=', 1) for v in o.dirs) for s, f in read(d).items()]
    out = {}
    with ProcessPoolExecutor(8) as ex:
        for s, n, r in ex.map(scene, jobs): out.setdefault(s, {})[n] = r
    ks = ['grid', 'gamp', 'lines', 'grain', 'speck', 'flick', 'clip', 'black', 'dark', 'p5', 'p50', 'p95']
    print(f'{"":26s}' + ''.join(f'{k:>8s}' for k in ks))
    for s, d in out.items():
        for n, r in d.items(): print(f'{s[:16]:16s} {n[:9]:9s}' + ''.join(f'{r[k]:8.2f}' if r[k] is not None else '       -' for k in ks))
    if o.json: pathlib.Path(o.json).write_text(json.dumps(out, indent=1))


if __name__ == '__main__': main()
