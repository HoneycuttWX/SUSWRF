"""The accumulated rain (rain.py): every place has the rain that fell on it, whichever grids came, moved and went."""
import json
import unittest
from types import SimpleNamespace as N

import numpy as np

from arhtmodelviewer import products, rain
from arhtmodelviewer.patch import Rect


def grid(pid, dx, x0, y0, n, mm=1.0, cu=None, i0=0, j0=0):
    """A patch whose last step let ``mm`` fall (a number, or f(x, y) in world m)."""
    import cupy as cp
    X, Y = np.meshgrid(x0 + (np.arange(n) + 0.5) * dx, y0 + (np.arange(n) + 0.5) * dx)
    f = lambda v: cp.asarray(np.broadcast_to(np.asarray(v(X, Y) if callable(v) else v, np.float32), (n, n)).copy())
    s = {"mp_rainncv": f(mm)}
    if cu is not None:
        s["cu_rainc"] = f(cu)
    return N(id=pid, state=N(w=cp.zeros((2, n, n), cp.float32), _scratch=s), env=N(grid=N(dx=dx)), rect=Rect(i0, j0, n, n),
             world_x0=lambda: x0, world_y0=lambda: y0)


def nest(pid, parent, i, j, n, r, mm=1.0, **k):
    """A nest over ``n`` x ``n`` cells of ``parent`` from its cell (i, j)."""
    d = parent.env.grid.dx
    p = grid(pid, d / r, parent.world_x0() + i * d, parent.world_y0() + j * d, n * r, mm, i0=(parent.rect.i0 + i) * r,
             j0=(parent.rect.j0 + j) * r, **k)
    return N(patch=p, ratio=r, id=pid, parent_rect=lambda: Rect(parent.rect.i0 + i, parent.rect.j0 + j, n, n))


def level(items, parents, inner=None):
    return N(items=items, inner=inner, _parents=lambda: parents)


def mm_at(layers, x, y):
    return rain.sample(layers, np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(y, float)))


def run_step(s, t, root, patches, cp=0.0, subs=1):
    """One model step: the nests' sub-steps, then the run's own grids."""
    from arhtmodelviewer.nest import iter_levels
    nests = [n.patch for lv in iter_levels(root) for n in lv.items]
    for p in nests:
        for _ in range(subs):
            s.sub_step(p, root, cp)
    s.step(t, patches, {p.id for p in patches + nests}, cp)


EVERY = (np.arange(40 * 32) + 0.5) * 31.25                                  # every 31.25 m of 40 km


class RainTotal(unittest.TestCase):
    def test_even_rain_stays_even_whatever_the_nests_do(self):
        """1 mm a step everywhere for 12 steps, under nests three deep that move, come and go: 12 mm at every place."""
        s = rain.RainTotal()
        for k in range(12):
            p = grid(1, 1000.0, 0.0, 0.0, 40)
            root = None
            if k >= 2:
                a = nest(10, p, 5 + k, 8 + k // 2, 16, 4)
                b = nest(20 + k // 4, a.patch, 10 + 3 * (k % 3), 12, 30, 3)        # (83 m: no whole number of metres)
                c = nest(30, b.patch, 20, 20 + k, 40, 2)
                root = level([a], [p], level([b], [a.patch], level([c], [b.patch]) if k % 5 else None))
            run_step(s, k + 1.0, root, [p])
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY, EVERY), 12.0, rtol=1e-5)

    def test_nests_over_the_same_ground(self):
        """Two zooms' chains that overlap: still once."""
        s = rain.RainTotal()
        p = grid(1, 1000.0, 0.0, 0.0, 40)
        a, b = nest(10, p, 5, 8, 16, 4), nest(11, p, 12, 12, 16, 4)
        c, d = nest(12, a.patch, 20, 16, 40, 2), nest(13, b.patch, 4, 8, 40, 2)
        root = level([a, b], [p], level([c, d], [a.patch, b.patch]))
        for k in range(3):
            run_step(s, k + 1.0, root, [p])
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY, EVERY), 3.0, rtol=1e-5)

    def test_the_finest_grids_own_rain(self):
        """Sub-steps add up, a place under the nest has the nest's rain and not the run's grid's."""
        s = rain.RainTotal()
        p = grid(1, 1000.0, 0.0, 0.0, 40, 5.0)
        a = nest(10, p, 10, 10, 16, 4, 0.5)
        run_step(s, 1.0, level([a], [p]), [p], subs=4)
        got = mm_at(s.snapshot(), [2500.0, 18000.0], [18000.0])
        np.testing.assert_allclose(got, [[5.0, 2.0]])

    def test_a_zoom_hides_nothing_and_a_domain_leaves_its_rain(self):
        """The bug: 30 mm, then a zoom placed on it with no rain yet; then the domain moves on."""
        s = rain.RainTotal()
        run_step(s, 1.0, None, [grid(1, 1000.0, 0.0, 0.0, 40, 30.0)])
        p = grid(1, 1000.0, 0.0, 0.0, 40, 0.0)
        run_step(s, 2.0, level([nest(10, p, 10, 10, 16, 4, 0.0)], [p]), [p])
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY, EVERY), 30.0)
        run_step(s, 3.0, None, [grid(1, 1000.0, 30000.0, 0.0, 40, 1.0, i0=30)])          # moved
        run_step(s, 4.0, None, [grid(2, 1000.0, 90000.0, 0.0, 40, 1.0, i0=90)])          # gone, another elsewhere
        np.testing.assert_allclose(mm_at(s.snapshot(), [5500.0, 35500.0, 60500.0, 95500.0], [5500.0]), [[30, 31, 1, 1]])

    def test_taken_back_to_the_checkpoint(self):
        """Steps a rollback discards leave nothing; the checkpoint is made before its step."""
        p = lambda mm: grid(1, 1000.0, 0.0, 0.0, 40, mm)
        for nested in (False, True):
            s = rain.RainTotal()
            def go(t, mm, cp):
                q = p(mm)
                run_step(s, t, level([nest(10, q, 10, 10, 16, 4, mm)], [q]) if nested else None, [q], cp)
            go(6.0, 1.0, 0.0)
            go(12.0, 1.0, 0.0)
            go(18.0, 100.0, 12.0)                                                # (checkpoint at 12 s)
            go(24.0, 100.0, 12.0)
            go(12.0, 100.0, 12.0)                                                # failed: back at 12 s
            np.testing.assert_allclose(mm_at(s.snapshot(), EVERY[::7], EVERY[::7]), 2.0, err_msg=str(nested))
            go(15.0, 1.0, 12.0)
            go(15.0, 100.0, 15.0)                                                # its own first step fails
            go(18.0, 1.0, 15.0)
            np.testing.assert_allclose(mm_at(s.snapshot(), EVERY[::7], EVERY[::7]), 4.0, err_msg=str(nested))

    def test_cumulus_rain(self):
        """The scheme's own total, as it grows; what a grid had when first seen is not counted again."""
        s = rain.RainTotal()
        for t, cu in ((1.0, 7.0), (2.0, 9.0), (3.0, 9.0), (4.0, 12.0)):
            s.step(t, [grid(1, 1000.0, 0.0, 0.0, 40, 0.25, cu=cu)], {1})
        np.testing.assert_allclose(mm_at(s.snapshot(), EVERY[::9], EVERY[::9]), 1.0 + 5.0)

    def test_the_runs_own_grids_overlap(self):
        import cupy as cp
        own = {1: cp.asarray(np.arange(40) < 30)[None] & cp.ones((40, 1), bool), 2: cp.asarray(np.arange(40) >= 10)[None] & cp.ones((40, 1), bool)}
        s = rain.RainTotal()
        a, b = grid(1, 1000.0, 0.0, 0.0, 40), grid(2, 1000.0, 20000.0, 0.0, 40, i0=20)
        s.step(1.0, [a, b], {1, 2}, owned=lambda p: own[p.id])
        np.testing.assert_allclose(mm_at(s.snapshot(), (np.arange(60) + 0.5) * 1000.0, [5500.0]), 1.0)

    def test_the_map(self):
        """The product: tiles side by side, log2(1 + mm), fine cells where a fine grid was, all of them in mm right."""
        f = lambda x, y: 20.0 + 10.0 * np.sin(x / 3000.0) * np.cos(y / 2000.0)
        for dx in (1000.0, 1500.0, 3000.0, 750.0, 1000.0 / 12, 20.0):
            s = rain.RainTotal()
            s.step(1.0, [grid(1, dx, -12 * dx, 24 * dx, 60, f)], {1})
            lay = s.snapshot()
            b = rain.pack(1.0, lay)
            n = int.from_bytes(b[:4], "little")
            h = json.loads(b[4:4 + n])
            self.assertEqual(h["codec"], list(products.CODECS["rain"][:3]))
            worst, cover = 0.0, []
            for m in h["patches"]:
                self.assertTrue(all(m["x0"] >= q["x1"] or m["x1"] <= q["x0"] or m["y0"] >= q["y1"] or m["y1"] <= q["y0"] for q in cover))
                cover.append(m)
                c = np.frombuffer(b, np.uint8, m["nx"] * m["ny"], 4 + n + m["offset"]).reshape(m["ny"], m["nx"])
                px = (m["x1"] - m["x0"]) / m["nx"]
                x = m["x0"] + (np.arange(m["nx"]) + 0.5) * px
                y = m["y0"] + (np.arange(m["ny"]) + 0.5) * px
                want = mm_at(lay, x, y)
                np.testing.assert_array_equal(c > 0, want > 0.05)
                got = np.where(c > 0, 2.0 ** ((c - 1.0) / 8.0) - 1.0, 0.0)
                worst = max(worst, float(np.abs((1 + got) / (1 + want) - 1).max()))
                self.assertLessEqual(px, max(dx, rain.MIN_PIXEL) * 1.001)
            self.assertLess(worst, 0.05, dx)
            area = sum((m["x1"] - m["x0"]) * (m["y1"] - m["y0"]) for m in h["patches"])
            self.assertGreaterEqual(area, (60 * dx) ** 2)

    def test_few_seams(self):
        """One grid's rain is one picture; a zoom's finer ground cuts it only round itself."""
        s = rain.RainTotal()
        p = grid(1, 1000.0, 0.0, 0.0, 160)
        s.step(1.0, [p], {1})
        self.assertEqual(len(rain.map_tiles(s.snapshot())), 1)
        run_step(s, 2.0, level([nest(10, p, 70, 70, 16, 4)], [p]), [p])
        t = rain.map_tiles(s.snapshot())
        self.assertLessEqual(len(t), 6)
        np.testing.assert_allclose(np.concatenate([a.ravel() for _, a in t]), 2.0)


if __name__ == "__main__":
    unittest.main()
