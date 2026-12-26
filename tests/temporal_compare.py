"""Visual-regression metrics for the 3.4.8 temporal clouds (numpy only for the maths; PNG decoding via Pillow).

Compares a test capture folder (e.g. --temporal balanced) against a reference folder (e.g. --temporal off, the exact
3.4.7 path) captured with the same scene, seed and camera path by tests/chase_gpu_temporal.py --shots/--shot-dir.

  python tests/temporal_compare.py REF_DIR TEST_DIR [--seq] [--mask MASK.png] [--crop x0,y0,x1,y1] [--json OUT]
         [--max-ghost X] [--min-psnr X] [--min-ssim X] [--max-flicker-ratio X]
  python tests/temporal_compare.py --selftest

Per matched file (same name in both folders, or --by-order):
  psnr_rgb, psnr_luma (dB; inf when identical), ssim (luma, 7x7 Gaussian sigma 1.5, the usual constants),
  mean_abs (0..255 luma), p99_abs, and `periodic`: the strongest non-DC peak of the luma difference's power spectrum
  over its local median (a regular low-res grid / mesh pattern shows as a large ratio at period 1/scale px).
With --seq (both folders are frame sequences in name order, consecutive frames):
  flicker      mean |L(t+1) - 2 L(t) + L(t-1)| (temporal second difference: steady motion / fades cancel, frame-to-frame
               shimmer does not) for each folder, and the ratio test/ref (> 1: the temporal path shimmers more)
  static_flux  mean |T(t) - T(t-1)| over pixels that are static in the reference (|R(t) - R(t-1)| < 2 and their 3x3
               neighbourhood too), minus the same for R: content changing where nothing should (smearing, crawling,
               slow ghost decay). With --mask, only inside the mask (white = evaluate).
  lag_error    mean |T(t) - R(t)| over pixels that changed in the reference this frame (|R(t) - R(t-1)| > 8), over
               the same mean on pixels that did not: > 1 means the error concentrates where content just moved =
               history lag / ghost trails; ~1 means the error is uniform (resolution loss, not ghosting).
All values are on 8-bit luma (Rec. 709 weights) unless named rgb. Never compares across different resolutions.
"""
import argparse, json, math, pathlib, re, sys

import numpy as np


# ---------------------------------------------------------------------------------------------------------------- io
def load(path):
    from PIL import Image
    im = Image.open(path)
    im = im.convert('RGB')
    return np.asarray(im, dtype=np.float64)


def luma(rgb):
    return rgb[..., 0] * .2126 + rgb[..., 1] * .7152 + rgb[..., 2] * .0722


def natural_key(p):
    return [int(t) if t.isdigit() else t for t in re.split(r'(\d+)', p.name)]


def pngs(folder):
    return sorted(pathlib.Path(folder).glob('*.png'), key=natural_key)


# ----------------------------------------------------------------------------------------------------------- metrics
def psnr(a, b):
    mse = float(np.mean((a - b) ** 2))
    return math.inf if mse == 0 else 10 * math.log10(255.0 ** 2 / mse)


def _gauss(sigma=1.5, r=3):
    x = np.arange(-r, r + 1, dtype=np.float64)
    k = np.exp(-x * x / (2 * sigma * sigma))
    return k / k.sum()


def _blur(img, k):
    """separable 'valid' convolution"""
    r = len(k) // 2
    h = sum(k[i] * img[:, i:img.shape[1] - 2 * r + i] for i in range(len(k)))
    return sum(k[i] * h[i:h.shape[0] - 2 * r + i, :] for i in range(len(k)))


def ssim(a, b):
    k = _gauss()
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ma, mb = _blur(a, k), _blur(b, k)
    va, vb = _blur(a * a, k) - ma * ma, _blur(b * b, k) - mb * mb
    cab = _blur(a * b, k) - ma * mb
    s = ((2 * ma * mb + c1) * (2 * cab + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))
    return float(s.mean())


def periodic_peak(diff):
    """strongest non-DC spectral peak of a difference image over the local median; returns (ratio, period_x, period_y)"""
    d = diff - diff.mean()
    if not np.any(d):
        return 0.0, None, None
    p = np.abs(np.fft.rfft2(d)) ** 2
    p[0, 0] = 0
    h, w = p.shape
    # ignore the lowest frequencies (large-scale cloud structure differences)
    yy = np.minimum(np.arange(h), h - np.arange(h))[:, None]
    xx = np.arange(w)[None, :]
    low = (yy < h // 32) & (xx < w // 16)
    q = np.where(low, 0, p)
    med = max(float(np.median(q[~low])), 1e-6 * float(q.sum()) / q.size, 1e-12)
    i = int(np.argmax(q))
    y, x = divmod(i, w)
    fy, fx = (y if y <= h // 2 else y - h) / h, x / (2 * (w - 1))
    return float(q.flat[i] / med), (round(1 / fx, 2) if fx else None), (round(1 / abs(fy), 2) if fy else None)


def pair_metrics(ra, ta, mask=None):
    la, lb = luma(ra), luma(ta)
    d = np.abs(la - lb)
    if mask is not None:
        dm = d[mask]
    else:
        dm = d.ravel()
    ratio, px, py = periodic_peak(lb - la)
    return dict(psnr_rgb=psnr(ra, ta), psnr_luma=psnr(la, lb), ssim=ssim(la, lb),
                mean_abs=float(dm.mean()), p99_abs=float(np.percentile(dm, 99)),
                periodic=dict(ratio=round(ratio, 1), period_x=px, period_y=py))


def _dilate3(m):
    p = np.pad(m, 1)
    out = np.zeros_like(m)
    for dy in range(3):
        for dx in range(3):
            out |= p[dy:dy + m.shape[0], dx:dx + m.shape[1]]
    return out


def sequence_metrics(ref, test, mask=None, static_tol=2.0, moved_tol=8.0):
    """ref / test: lists of luma frames (same length >= 3, consecutive frames)"""
    n = min(len(ref), len(test))
    if n < 3:
        raise ValueError('a sequence needs >= 3 frames')
    m = np.ones_like(ref[0], dtype=bool) if mask is None else mask

    def flicker(seq):
        return float(np.mean([np.abs(seq[t + 1] - 2 * seq[t] + seq[t - 1])[m].mean() for t in range(1, n - 1)]))
    fr, ft = flicker(ref), flicker(test)
    flux_t, flux_r, lag = [], [], []
    for t in range(1, n):
        dr = np.abs(ref[t] - ref[t - 1])
        static = ~_dilate3(dr >= static_tol) & m
        moved = (dr > moved_tol) & m
        if static.any():
            flux_t.append(np.abs(test[t] - test[t - 1])[static].mean())
            flux_r.append(dr[static].mean())
        err = np.abs(test[t] - ref[t])
        if moved.sum() > 50 and (m & ~moved).sum() > 50:
            lag.append(err[moved].mean() / max(err[m & ~moved].mean(), 1e-3))
    return dict(frames=n, flicker_ref=round(fr, 4), flicker_test=round(ft, 4),
                flicker_ratio=round(ft / fr, 3) if fr > 1e-6 else (math.inf if ft > 1e-6 else 1.0),
                static_flux=round(float(np.mean(flux_t) - np.mean(flux_r)), 4) if flux_t else None,
                static_fraction=round(float((~_dilate3(np.abs(ref[1] - ref[0]) >= static_tol) & m).mean()), 3),
                lag_error=round(float(np.median(lag)), 3) if lag else None, lag_frames=len(lag))


# ------------------------------------------------------------------------------------------------------------- main
def compare(ref_dir, test_dir, seq=False, by_order=False, mask_path=None, crop=None):
    rf, tf = pngs(ref_dir), pngs(test_dir)
    if by_order:
        pairs = list(zip(rf, tf))
    else:
        tn = {p.name: p for p in tf}
        pairs = [(p, tn[p.name]) for p in rf if p.name in tn]
    if not pairs:
        raise SystemExit(f'no matching PNGs in {ref_dir} and {test_dir} (use --by-order for different names)')
    mask = None
    if mask_path:
        mask = luma(load(mask_path)) > 127
    out, lr, lt = [], [], []
    for a, b in pairs:
        ra, ta = load(a), load(b)
        if ra.shape != ta.shape:
            raise SystemExit(f'size mismatch {a.name}: {ra.shape} vs {ta.shape}')
        if crop:
            x0, y0, x1, y1 = crop
            ra, ta = ra[y0:y1, x0:x1], ta[y0:y1, x0:x1]
        mm = None if mask is None else (mask[crop[1]:crop[3], crop[0]:crop[2]] if crop else mask)
        out.append(dict(ref=a.name, test=b.name, **pair_metrics(ra, ta, mm)))
        if seq:
            lr.append(luma(ra)); lt.append(luma(ta))
    fin = [o['psnr_luma'] for o in out if math.isfinite(o['psnr_luma'])]
    summary = dict(pairs=len(out), psnr_luma_min=min(fin) if fin else math.inf,
                   psnr_luma_mean=float(np.mean(fin)) if fin else math.inf,
                   ssim_min=min(o['ssim'] for o in out), ssim_mean=float(np.mean([o['ssim'] for o in out])),
                   periodic_max=max(o['periodic']['ratio'] for o in out))
    res = dict(ref=str(ref_dir), test=str(test_dir), summary=summary, frames=out)
    if seq:
        res['sequence'] = sequence_metrics(lr, lt, mask if not crop or mask is None else mm)
    return res


def selftest():
    """synthetic checks that the metrics move the right way (no files, no GPU)"""
    rng = np.random.default_rng(1)
    H, W, N = 96, 128, 10
    yy, xx = np.mgrid[0:H, 0:W]

    def scene(t):          # a soft blob moving right over a static textured background
        bg = 80 + 40 * np.sin(xx / 7.0) * np.cos(yy / 9.0)
        blob = 120 * np.exp(-((xx - 30 - 6 * t) ** 2 + (yy - 48) ** 2) / 120.0)
        return bg + blob
    ref = [scene(t) for t in range(N)]
    same = [r.copy() for r in ref]
    ghost = [ref[0]] + [0.4 * ref[t - 1] + 0.6 * ref[t] for t in range(1, N)]        # history lag (alpha 0.6)
    shimmer = [r + rng.normal(0, 4, r.shape) for r in ref]
    grid = [r + 6 * ((xx % 2) == 0) for r in ref]                                     # a 2-px column pattern
    ok = True

    def check(name, cond, val):
        nonlocal ok
        ok &= bool(cond)
        print(('PASS ' if cond else 'FAIL ') + name, val)
    s0 = sequence_metrics(ref, same)
    check('identical: psnr inf, ssim 1', math.isinf(psnr(ref[3], same[3])) and abs(ssim(ref[3], same[3]) - 1) < 1e-9, (psnr(ref[3], same[3]), ssim(ref[3], same[3])))
    check('identical: flicker ratio 1, static flux 0', abs(s0['flicker_ratio'] - 1) < 1e-9 and abs(s0['static_flux']) < 1e-9, s0)
    sg = sequence_metrics(ref, ghost)
    check('ghost trail: lag_error > 2', sg['lag_error'] > 2, sg['lag_error'])
    sn = sequence_metrics(ref, shimmer)
    check('shimmer: flicker ratio > 3, static flux > 2', sn['flicker_ratio'] > 3 and sn['static_flux'] > 2, (sn['flicker_ratio'], sn['static_flux']))
    check('shimmer: lag_error ~ 1 (uniform error, not ghosting)', 0.7 < sn['lag_error'] < 1.4, sn['lag_error'])
    pr, px, py = periodic_peak(grid[2] - ref[2])
    check('2-px grid pattern: periodic ratio > 100 at period 2', pr > 100 and px == 2.0, (round(pr), px, py))
    pr2, _, _ = periodic_peak(shimmer[2] - ref[2])
    check('white noise: periodic ratio < 30', pr2 < 30, round(pr2, 1))
    check('noise lowers ssim, psnr finite', ssim(ref[2], shimmer[2]) < .99 and 30 < psnr(ref[2], shimmer[2]) < 45, (ssim(ref[2], shimmer[2]), psnr(ref[2], shimmer[2])))
    print('selftest', 'passed' if ok else 'FAILED')
    return 0 if ok else 1


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('ref', nargs='?')
    ap.add_argument('test', nargs='?')
    ap.add_argument('--seq', action='store_true', help='folders are consecutive-frame sequences')
    ap.add_argument('--by-order', action='store_true', help='pair files by sorted order instead of by name')
    ap.add_argument('--mask', help='PNG, white = evaluate (e.g. sky/cloud region only)')
    ap.add_argument('--crop', help='x0,y0,x1,y1')
    ap.add_argument('--json', help='write the full result here')
    ap.add_argument('--min-psnr', type=float)
    ap.add_argument('--min-ssim', type=float)
    ap.add_argument('--max-flicker-ratio', type=float)
    ap.add_argument('--max-ghost', type=float, help='max lag_error')
    ap.add_argument('--max-periodic', type=float, help='max spectral peak ratio of the difference')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if not a.ref or not a.test:
        ap.error('REF_DIR and TEST_DIR are required (or --selftest)')
    crop = tuple(int(v) for v in a.crop.split(',')) if a.crop else None
    res = compare(a.ref, a.test, a.seq, a.by_order, a.mask, crop)
    s, q = res['summary'], res.get('sequence', {})
    print(json.dumps(dict(summary=s, sequence=q), indent=1, default=str))
    if a.json:
        pathlib.Path(a.json).write_text(json.dumps(res, indent=1, default=str))
    fails = []
    if a.min_psnr is not None and s['psnr_luma_min'] < a.min_psnr: fails.append(f"psnr {s['psnr_luma_min']:.2f} < {a.min_psnr}")
    if a.min_ssim is not None and s['ssim_min'] < a.min_ssim: fails.append(f"ssim {s['ssim_min']:.4f} < {a.min_ssim}")
    if a.max_periodic is not None and s['periodic_max'] > a.max_periodic: fails.append(f"periodic {s['periodic_max']} > {a.max_periodic}")
    if q and a.max_flicker_ratio is not None and q['flicker_ratio'] > a.max_flicker_ratio: fails.append(f"flicker x{q['flicker_ratio']} > {a.max_flicker_ratio}")
    if q and a.max_ghost is not None and (q['lag_error'] or 0) > a.max_ghost: fails.append(f"lag_error {q['lag_error']} > {a.max_ghost}")
    for f in fails:
        print('FAIL', f)
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
