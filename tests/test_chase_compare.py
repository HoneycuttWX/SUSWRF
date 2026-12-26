"""The picture metrics of tests/chase_compare.py see the defect each is for, and only that one (no GPU)."""
import unittest
import numpy as np
from scipy import ndimage as nd
from tests.chase_compare import flicker, metrics, speed

Y, X = np.mgrid[0:300, 0:500].astype(float)
SKY = 90 + 30 * np.sin(X / 90) * np.cos(Y / 70)
D = np.hypot(X - 250, Y - 150)


class Metrics(unittest.TestCase):
    def test_each_defect(self):
        clean = metrics(SKY)
        noise = metrics(SKY + np.random.default_rng(0).normal(0, 2, X.shape))
        self.assertLess(clean['grain'], .05); self.assertAlmostEqual(noise['grain'], 2, delta=.1)
        self.assertLess(noise['ripple'], .2)
        rows, cols, rings = (metrics(SKY + 1.5 * np.sin(v * 2 * np.pi / 9)) for v in (Y, X, D))
        for m in (rows, cols, rings): self.assertGreater(m['ripple'], 10 * max(clean['ripple'], .05))
        self.assertGreater(rows['rows'], 10 * rows['cols'] + .5); self.assertGreater(cols['cols'], 10 * cols['rows'] + .5)

    def test_small_ringed_patch(self):
        patch = SKY + 1.5 * np.sin(D * 2 * np.pi / 9) * (D < 45)
        m = metrics(patch)
        self.assertGreater(m['worst'], 2 * m['ripple'])

    def test_terraces(self):
        blob = lambda d: 40 + 60 / (1 + np.exp((d - 100) / 3))
        q = lambda v: np.round(v / 40) * 40
        self.assertAlmostEqual(metrics(blob(D))['boxy'], 1, delta=.25)
        self.assertGreater(metrics(blob(np.hypot(q(X - 250), q(Y - 150))))['boxy'], 3)

    def test_blur_is_not_an_improvement(self):
        t = SKY + 4 * nd.gaussian_filter(np.random.default_rng(1).normal(0, 4, X.shape), 2)
        self.assertGreater(metrics(t)['detail'], 3 * metrics(nd.gaussian_filter(t, 4))['detail'])

    def test_flicker(self):
        self.assertEqual(flicker(SKY, SKY), (0.0, 0.0)); self.assertAlmostEqual(flicker(SKY, SKY + 3)[0], 3)

    def test_speed_says_when_it_cannot_judge(self):
        def run(sm, **scenes):
            return dict(avg_fps=60, low1_fps=50, nvidia_smi=dict(samples=[dict(util=90, sm=sm, mem=10251, pstate='P2')]),
                        scene_gpu_ms={k: dict(n=n, p50=ms) for k, (n, ms) in scenes.items()})
        good = speed(dict(A=[run(2700, a=(30, 4.0))] * 2, B=[run(2700, a=(30, 5.0))] * 2))
        self.assertNotIn('NOT COMPARABLE', good); self.assertNotIn('TOO FEW', good)
        self.assertIn('B dust: TOO FEW', speed(dict(A=[run(2700, a=(30, 4.0))], B=[run(2700, a=(30, 4.0)), run(2700, dust=(30, 4.0))])))
        self.assertIn('A a: TOO FEW', speed(dict(A=[run(2700, a=(3, 4.0))])))
        self.assertIn('NOT COMPARABLE', speed(dict(A=[run(2700, a=(30, 4.0))], B=[run(1200, a=(30, 9.0))])))


if __name__ == '__main__':
    unittest.main()
