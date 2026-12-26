# SUSWRF 3.4.7 | Chase performance test report

December 20, 2026 Â· NVIDIA RTX 4070 Ti, 12 GB Â· Windows

## What changed

Choose Local simulation priority in Chase settings. Automatic is the default. Simulation Priority starts at a maximum of 30 FPS and 75% scale. Balanced retains the host frame cap and 75% scale. Graphics Priority uses the player's own display settings. Remote clients retain network-based weather quality.

| Measured speed | Automatic FPS ceiling | Scale ceiling | Minimum sky interval |
|---|---:|---:|---:|
| Above 1.2Ã— | 60 | 100% | 1 s |
| 0.9â€“1.2Ã— | 45 | 85% | 1.5 s |
| 0.6 to below 0.9Ã— | 30 | 75% | 2 s |
| 0.3 to below 0.6Ã— | 30 | 65% | 3 s |
| Below 0.3Ã— | 24 | 60% | 4 s |

The playerâ€™s lower caps still apply. A new nest temporarily limits rendering. Hosting, three or more active nests, or a tornado zoom at 60 m or finer limits Automatic to 45 FPS and 85% scale or lower. At level 1 the sky still uses the full weather packet. Recovery takes two healthy polls per level. A deliberate speed cap below real time or a filled buffer suppresses speed-based reductions. Lower tiers send fewer and smaller visual insets. The atmospheric grid and physics settings stay unchanged.

## Weather benchmark

Five measured requests per case after warmup. Synthetic CuPy fields, 112 Ã— 112 Ã— 18 per grid, one 1 km grid plus four nested grids down to 25 m. A 100 km square sky request includes wind. The four-client test uses simultaneous matching localhost requests. Lock time sums all builds in a batch. Response time uses the slowest response per batch. Each column reports the median in milliseconds.

| Full quality | 3.4.6 lock | 3.4.7 lock | 3.4.6 response | 3.4.7 response |
|---|---:|---:|---:|---:|
| Single grid, one request | 18.69 | 1.38 | 100.04 | 93.32 |
| Single grid, four requests | 79.82 | 2.02 | 127.56 | 68.99 |
| Nested, one request | 415.07 | 1.07 | 774.28 | 407.47 |
| Nested, four requests | 1722.86 | 2.12 | 2085.69 | 426.81 |

Full-quality payload sizes and CRCs matched in all four cases. Four identical requests shared one build. Reduced nested weather took 195.18 ms and the lowest tier took 69.66 ms. Raw samples are in baseline.json and optimized.json. These timings cover the live endpoint with the buffer disabled. Run-ahead changes were tested separately with controlled clocks.

## Live model and WebGL comparison

Each row represents a single short pair on the RTX 4070 Ti. A 64 km fixed domain with an 8 km Ultra tornado zoom had three active model nests. The benchmark ran the same seven steps (42 seconds of model time) with the renderer off and on after separate warmup. Edge rendered a fixed view at a nominal 1280 × 720 via Direct3D 11. The percentage divides the rendering-on speed by the corresponding rendering-off speed.

| Local setting | Rendering off | Rendering on | Speed retained | Median FPS | Visual insets at finish |
|---|---:|---:|---:|---:|---:|
| Original Automatic | 3.29× | 2.29× | 69.7% | 60 | 3 |
| Revised Automatic | 3.28× | 2.65× | 80.8% | 45 | 3 |
| Simulation Priority | 3.25× | 2.99× | 92.2% | 30 | 2 |

The revised Automatic setting cleared the 75% nested throughput target in this short case. Simulation Priority kept the most model speed by drawing fewer visual insets. The model continued to compute all three nests in each case. Raw measurements are in ultra-auto.json (original), ultra-adaptive.json (revised) and ultra-priority.json. These runs used the project's gpuwm package with the available Python and CuPy environment.

The model ran uncapped without the full viewer loop, real-time buffer, detailed world, driving, multiplayer or radar output. The test did not reproduce the reported 0.1× case. Edge exited early during longer attempts, which were excluded along with a preliminary two-nest run with missing frame reports. Sustained speed, minimum FPS and hour-long stability remain unverified.

## Verification and limits

- A GPU test changed wind and cloud fields while the detached snapshot was sampled. The returned bytes matched the earlier model step. The cache, rollback, pending work, ERA5 and stop tests passed.
- Three simulated clients passed the GPU multiplayer test. The separate WebSocket test continued sending while replies were delayed. Simulated latency tests covered 20, 50, 100, 200, 500 and 1200 ms, then recovery.
- Vehicle physics, priority levels, dynamic scale, weather decoding and loading checks passed.
- The server keeps a serialized fallback on CPU, active dynamic drylines, missing patch state or insufficient GPU headroom. Copies above 384 MiB also fall back. These situations may retain longer lock times. GPU memory in the HUD reports dedicated usage for the card. Shared system memory was not measured.

## Repeatable checks

From this patch folder using the configured runtime, run `python tests/chase_benchmark.py --base ../3.4.6` and `python tests/chase_benchmark.py` for the paired weather tests. Run `python -m tests.chase_gpu --nested --detail ultra --seconds 12` for the isolated live engine and WebGL renderer harness on Windows with Edge. Add `--mode sim` for Simulation Priority. It excludes roads, buildings, multiplayer and radar exports. Run `python -m tests.testperf`, `python -m tests.live`, `python -m unittest discover tests` and `node tests/render_budget.cjs` for the component checks.

Before release, compare three matched five-minute runs with Chase closed and open, with and without zoom, then with two and four players. Record model time divided by elapsed wall time. Target 85% retention solo and 75% with nesting or multiplayer, with at least 24 FPS. Run separate one-hour closed and open checks for memory growth and stalls. Use the existing 60-second profiler separately because GPU synchronization changes timings.
