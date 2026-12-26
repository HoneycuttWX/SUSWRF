"""Independent check of a changed cloud resampler:  python -m tests.check_volume OLD_ROOT NEW_ROOT
On the mature scene: every byte but the cloud's identical; cloud only taken away; the funnel's foot, width and its
connection to the parent cloud, against the analytic storm sampled at the packed points (the truth); extraction time."""
import json, pathlib, struct, subprocess, sys, time
import numpy as np

CASES = [dict(t=0.0, k=k) for k in (.35, .6, .85)] + [dict(t=4.0, k=.85), dict(t=0.0, k=.85, tier=1), dict(t=0.0, k=.85, terrain=True)]


def dump(root, out):
    sys.path.insert(0, root)
    import cupy as cp
    from arhtmodelviewer import volume
    from tests import chase_mature as M
    assert str(pathlib.Path(root).resolve()) in str(pathlib.Path(volume.__file__).resolve()), volume.__file__
    M.snapshot(**CASES[0]); real, spent = volume.extract, []
    def timed(*a, **k):
        cp.cuda.Device().synchronize(); t = time.perf_counter(); r = real(*a, **k); spent.append(1000 * (time.perf_counter() - t)); return r
    volume.extract = timed
    got = {str(i): np.frombuffer([M.snapshot(**c) for _ in range(6)][-1], np.uint8) for i, c in enumerate(CASES)}
    np.savez(out, ms=np.array(spent).reshape(len(CASES), 6), **got)


def parts(raw):
    raw = raw.tobytes(); n = struct.unpack('<I', raw[:4])[0]; h = json.loads(raw[4:4 + n]); o = 4 + n
    grids = []
    for g in [h] + h['insets']:
        s = g['nx'] * g['ny'] * g['nz'] * 2
        grids.append((g, np.frombuffer(raw, np.uint8, s, o).reshape(g['nz'], g['ny'], g['nx'], 2))); o += s
        if g is h and h['ground']: o += 2 * g['nx'] * g['ny']
    return h, grids, raw[o:]


def truth(g, case):
    import cupy as cp
    from tests import chase_mature as M
    b, z = g['box'], (np.arange(g['nz']) + .5) * g['ztop'] / g['nz']
    x, y = (b[i] + (np.arange(g[n]) + .5) * (b[i + 2] - b[i]) / g[n] for i, n in ((0, 'nx'), (1, 'ny')))
    Z, Y, X = cp.meshgrid(*(cp.asarray(v) for v in (z, y, x)), indexing='ij')
    return cp.asnumpy(M.storm(X, Y, Z, g['dx'], case['t'], case['k'])[0])


def shape(q, g, case, cut=.03):
    """funnel foot (m), area per level under 1 km (cells), pieces under 1.5 km not joined to the cloud above"""
    from scipy import ndimage as nd
    dz = g['ztop'] / g['nz']; c = q > cut
    b = g['box']; ix = int((12 * case['t'] - b[0]) / (b[2] - b[0]) * g['nx']); iy = int((7 * case['t'] - b[1]) / (b[3] - b[1]) * g['ny'])
    r = int(700 / g['dx']) + 1
    near = c[:, max(0, iy - r):iy + r, max(0, ix - r):ix + r]
    any_ = near.any(axis=(1, 2)); foot = (np.argmax(any_) + .5) * dz if any_.any() else None
    lab, n = nd.label(c[:int(4000 / dz)]); low = set(np.unique(lab[:int(1500 / dz)])) - {0}
    joined = set(np.unique(lab[int(3000 / dz):])); loose = [k for k in low if k not in joined]
    return foot, near[:int(1000 / dz)].sum(axis=(1, 2)), len(loose)


def main():
    if sys.argv[1] == '--dump': return dump(*sys.argv[2:4])
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        d = []
        for i, root in enumerate(sys.argv[1:3]):
            f = f'{tmp}/{i}.npz'
            subprocess.run([sys.executable, '-m', 'tests.check_volume', '--dump', root, f], check=True)
            with np.load(f) as z: d.append({k: z[k] for k in z.files})
    dec = lambda c: np.where(c == 0, 0, 10.0 ** ((c.astype(float) - 1) / 40 - 3))
    bad = 0
    for i, case in enumerate(CASES):
        (h0, g0, w0), (h1, g1, w1) = (parts(x[str(i)]) for x in d)
        same = h0 == h1 and w0 == w1 and all((a[1][..., 1] == b[1][..., 1]).all() for a, b in zip(g0, g1))
        added = sum(int((b[1][..., 0] > a[1][..., 0]).sum()) for a, b in zip(g0, g1))
        bad += (not same) + (added > 0)
        print(f'case {case}: header, rain, wind identical {same}; points with more cloud {added}; extract ms {np.median(d[0]["ms"][i]):.1f} -> {np.median(d[1]["ms"][i]):.1f}')
        for (g, a), (_, b) in zip(g0, g1):
            if g.get('dx', 1e9) > 400: continue
            q = [dec(a[..., 0]), dec(b[..., 0]), *([] if case.get('terrain') else [truth(g, case)])]
            s = [shape(v, g, case) for v in q]
            op = [1 - np.exp(-25 * v[:int(2500 / (g['ztop'] / g['nz']))].astype(float) * g['dx'] / 1000) for v in q]
            print(f'  dx {g["dx"]:.0f}: foot m', ' / '.join('-' if v[0] is None else f'{v[0]:.0f}' for v in s), '| cells under 1 km', ' / '.join(str(int(v[1].sum())) for v in s),
                  '| empty levels inside', ' / '.join(str(int((v[1][np.argmax(v[1] > 0):] == 0).sum()) if v[1].any() else 0) for v in s), '| loose pieces', ' / '.join(str(v[2]) for v in s),
                  *( ['| opacity error %', ' -> '.join(f'{100 * np.abs(o - op[2]).mean():.3f}' for o in op[:2])] if len(op) > 2 else []))
            if s[0][0] is not None and (s[1][0] is None or s[1][0] > s[0][0] + 1): print('  ^ FUNNEL SHORTENED'); bad += 1
            if s[1][2] > s[0][2]: print('  ^ MORE LOOSE PIECES'); bad += 1
    print('columns: old / new / truth.', 'FAIL' if bad else 'PASS', bad); sys.exit(bool(bad))


if __name__ == '__main__':
    main()
