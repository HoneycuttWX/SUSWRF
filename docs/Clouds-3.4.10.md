# SUSWRF 3.4.10 | Cloud rendering

December 23, 2026 · Chase mode, WebGL2 · compared with 3.4.9 on an RTX 4070 Ti, Windows 11, Edge (ANGLE, Direct3D 11)

The model, its grids and its microphysics are untouched. Every change is in the Chase web code. [Before and after pictures](Clouds-3.4.10-gallery.html).

## Techniques

### Shape

- **Detail that keeps the mean.** 3.4.9 took a threshold off the cloud. Below 0.3 g/kg it removed on average 73 % or more of the water. The new detail multiplies the water by a noise whose mean is one, by the spread expected within a cell. It uses three octaves, billowing for growing cloud and smoother for the rest. In a check on model data 97.7 to 98.8 % of the water was kept.
- **No detail beyond the model's own.** It fades out on cells between 250 and 100 m, and at the thin outer end of a cloud it may not gather water.
- **Air density.** Extinction follows the air's density with height, by one function in the view, the light volume and the far cloud. The constant is 44.4 per km for 1 g/kg at sea level, which stands for 45 micrometre particles. The size is a typical value, chosen inside the physical range by looking at pictures.
- **Detail from model time.** Each noise layer's offset is worked out in double precision from model time and wrapped, so pages agree and long runs lose no precision.

### Light

- **Near shadow.** The light volume's cells are about 500 m wide. One extra read half a cell toward the sun adds the shadow it misses.
- **Sky light.** The light volume's fourth channel, unused before, holds the light from a set of directions over the whole sky.
- **Night.** Moonlight enters the scattering, contrast is applied to the light as shown, and a flash is compressed by the night exposure.

### Ray march

- **Steps by what they add.** Steps stay short while a sample still shows and grow once most of the light is gone. Samples that add almost nothing reuse the last light.
- **Edge search.** A ray that enters cloud after a long clear step halves back to the edge.
- **Smooth end.** The last 1 % of the light goes to zero evenly. Cutting it off made grain and threads against a bright sky.
- **Off: one mean for each 2 x 2 block.** The four pixels of a block start at four different depths. Off now averages them inside the shader, without another pass or texture read. Blocks across the edge of an object or the ground are left alone.

### Time

- **Off** mixes in no old frame when a flash changes, and less and less in a fast turn.
- **Temporal modes** aim a ray at the horizon row when its share of the picture holds it. Tornado zooms glide with the vortex between weather updates, and the motion vectors follow.

### For developers

`view.cloudView` shows density, optical depth, steps, light, nests and skipped cloud in place of the picture, and `view.cloudOff` leaves out single parts. Nothing of it is compiled until used. `tests/cloud_suite.py` takes the pictures and timings (its scenes are saved runs that are not in the zip; `tests/cloud_scenes.py` says where to point it) and `tests/cloud_metrics.py` measures patterns, dots and flicker.

## Benchmarks

Old and new were drawn in turn in one browser, in two launches with the order changed. Another, older headless Edge used part of the GPU all the time, so compare the columns and do not read the times as absolute. 3.4.9 against itself differed by about 1 %, single scenes by up to 8 %.

Scenes: supercell, a whole storm; hp, a rain-wrapped one; anvil_under, below the anvil; wallcloud, a wall cloud from 5 km; base_up, looking up at a base; partial, a storm base with a strong vortex from 1.9 km; rain_core, inside the rain; night_flash, lightning at night; drive, a moving car; spin, a scripted tornado 1.1 km away while it turns.

These tables were taken just before the last change, the 2 x 2 mean in Off. That was timed separately against the same build: -0.6 % on average at 720p and +2.2 % at 1080p, both within the noise; steady scenes +0.1 to +1.5 %. The priority runs further down include it.

**1280 x 720** (median GPU ms a frame)

| Scene | 3.4.9 Off | 3.4.10 Off | Change | 3.4.9 Balanced | 3.4.10 Balanced | Change |
|---|---:|---:|---:|---:|---:|---:|
| supercell | 1.96 | 1.63 | -17 % | 1.40 | 1.40 | -0 % |
| hp | 1.95 | 1.61 | -17 % | 1.38 | 1.35 | -3 % |
| anvil_under | 3.58 | 2.48 | -31 % | 2.11 | 1.75 | -17 % |
| wallcloud | 1.80 | 1.43 | -21 % | 1.41 | 1.20 | -15 % |
| base_up | 1.44 | 1.50 | +4 % | 1.16 | 1.07 | -8 % |
| partial | 3.53 | 2.54 | -28 % | 2.13 | 1.67 | -22 % |
| rain_core | 1.01 | 0.83 | -18 % | 0.99 | 0.83 | -16 % |
| night_flash | 1.97 | 1.53 | -22 % | 1.41 | 1.10 | -22 % |
| drive | 1.93 | 1.72 | -11 % | 1.62 | 1.34 | -17 % |
| spin | 6.66 | 5.19 | -22 % | 4.32 | 3.68 | -15 % |
| Mean | 2.58 | 2.04 | -18 % | 1.79 | 1.54 | -13 % |

**1920 x 1080** (median GPU ms a frame)

| Scene | 3.4.9 Off | 3.4.10 Off | Change | 3.4.9 Balanced | 3.4.10 Balanced | Change |
|---|---:|---:|---:|---:|---:|---:|
| supercell | 4.20 | 3.40 | -19 % | 2.78 | 2.94 | +6 % |
| wallcloud | 3.49 | 2.89 | -17 % | 2.47 | 2.03 | -18 % |
| base_up | 2.54 | 2.55 | +1 % | 1.94 | 1.77 | -9 % |
| partial | 7.82 | 5.61 | -28 % | 4.47 | 3.41 | -24 % |
| spin | 13.73 | 9.64 | -30 % | 7.61 | 6.00 | -21 % |
| Mean | 6.36 | 4.82 | -19 % | 3.85 | 3.23 | -13 % |

**2560 x 1440** (median GPU ms a frame)

| Scene | 3.4.9 Off | 3.4.10 Off | Change | 3.4.9 Balanced | 3.4.10 Balanced | Change |
|---|---:|---:|---:|---:|---:|---:|
| supercell | 7.54 | 6.00 | -20 % | 4.93 | 4.61 | -6 % |
| wallcloud | 5.96 | 4.75 | -20 % | 4.61 | 3.70 | -20 % |
| base_up | 4.45 | 4.48 | +1 % | 3.31 | 3.11 | -6 % |
| partial | 14.07 | 9.98 | -29 % | 8.76 | 6.05 | -31 % |
| spin | 23.28 | 16.45 | -29 % | 13.50 | 9.80 | -27 % |
| Mean | 11.06 | 8.33 | -20 % | 7.02 | 5.46 | -18 % |

The change in the last row is the mean of the scenes' changes, not the change of the mean.

**Other temporal modes, 1280 x 720** (mean of five scenes: supercell, wallcloud, base_up, partial, spin)

| Mode | 3.4.9 ms | 3.4.10 ms | Change | Dearest scene |
|---|---:|---:|---:|---|
| Performance | 1.65 | 1.46 | -9 % | supercell +15 % |
| Quality | 2.35 | 2.01 | -14 % | base_up -6 % |
| Ultra Quality | 2.77 | 2.32 | -14 % | supercell -5 % |
| Automatic | 2.71 | 2.25 | -15 % | supercell -5 % |

**Frame rate without a cap, 1280 x 720** (every frame waited for, so these are lower than a free-running game; compare only within the table)

| Scene | Build | Average fps | 1 % low fps | Median frame ms | 99th pct. frame ms | Median GPU ms | 95th pct. GPU ms | 99th pct. GPU ms | Median CPU ms | 99th pct. CPU ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| supercell | 3.4.9 Off | 244 | 154 | 3.9 | 6.3 | 2.67 | 2.93 | 3.76 | 0.1 | 0.3 |
| supercell | 3.4.10 Off | 264 | 156 | 3.5 | 6.1 | 2.55 | 2.76 | 2.94 | 0.1 | 0.2 |
| supercell | 3.4.9 Balanced | 337 | 155 | 2.7 | 5.2 | 1.87 | 3.46 | 4.13 | 0.2 | 0.3 |
| supercell | 3.4.10 Balanced | 323 | 153 | 2.8 | 5.8 | 1.96 | 3.54 | 4.89 | 0.2 | 0.3 |
| wallcloud | 3.4.9 Off | 242 | 147 | 4.0 | 6.5 | 2.90 | 3.05 | 3.43 | 0.1 | 0.2 |
| wallcloud | 3.4.10 Off | 310 | 160 | 3.0 | 5.8 | 2.08 | 2.29 | 2.36 | 0.1 | 0.2 |
| wallcloud | 3.4.9 Balanced | 307 | 160 | 3.0 | 5.8 | 2.16 | 3.73 | 4.45 | 0.2 | 0.3 |
| wallcloud | 3.4.10 Balanced | 374 | 167 | 2.3 | 5.1 | 1.76 | 3.43 | 4.29 | 0.2 | 0.3 |
| base_up | 3.4.9 Off | 343 | 163 | 2.5 | 5.3 | 1.69 | 1.96 | 2.31 | 0.1 | 0.2 |
| base_up | 3.4.10 Off | 311 | 154 | 2.8 | 6.0 | 1.88 | 2.16 | 2.69 | 0.1 | 0.2 |
| base_up | 3.4.9 Balanced | 417 | 172 | 2.0 | 4.8 | 1.19 | 2.94 | 3.54 | 0.1 | 0.3 |
| base_up | 3.4.10 Balanced | 380 | 175 | 2.4 | 5.2 | 1.36 | 3.05 | 3.88 | 0.2 | 0.4 |
| partial | 3.4.9 Off | 132 | 100 | 7.7 | 9.6 | 5.77 | 5.90 | 6.10 | 0.1 | 0.2 |
| partial | 3.4.10 Off | 183 | 127 | 5.4 | 7.7 | 3.93 | 4.16 | 4.22 | 0.1 | 0.3 |
| partial | 3.4.9 Balanced | 206 | 136 | 4.7 | 7.0 | 3.69 | 5.56 | 6.06 | 0.2 | 0.3 |
| partial | 3.4.10 Balanced | 273 | 152 | 3.4 | 6.3 | 2.53 | 4.57 | 5.13 | 0.2 | 0.3 |
| spin | 3.4.9 Off | 111 | 53 | 9.0 | 17.0 | 6.75 | 8.97 | 9.81 | 0.2 | 0.6 |
| spin | 3.4.10 Off | 138 | 56 | 7.0 | 16.8 | 4.82 | 7.74 | 8.99 | 0.2 | 0.6 |
| spin | 3.4.9 Balanced | 144 | 56 | 6.5 | 16.8 | 5.11 | 7.24 | 8.93 | 0.2 | 0.6 |
| spin | 3.4.10 Balanced | 169 | 59 | 5.5 | 15.1 | 4.12 | 6.96 | 8.14 | 0.2 | 0.6 |

**Live model, full tornado zooms, 1280 x 720** (speed: model seconds per second)

| Priority and clouds | Build | Runs | Speed, view closed | Speed, view open | Kept | Average fps | Median fps | 1 % low fps | Render scale | Mean GPU ms | Video memory, whole card (MB) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Automatic, Balanced, 45 fps cap | 3.4.9 | 7 | 2.96 | 2.55 | 86.3 % | 45.0 | 45 | 29.8 | 0.85 | 2.34 | 7854 |
| Automatic, Balanced, 45 fps cap | 3.4.10 | 7 | 2.95 | 2.58 | 87.5 % | 45.0 | 45 | 29.9 | 0.85 | 2.36 | 7801 |
| Automatic, Off, 45 fps cap | 3.4.9 | 2 | 3.01 | 2.58 | 85.8 % | 45.0 | 45 | 29.8 | 0.85 | 2.02 | 7940 |
| Automatic, Off, 45 fps cap | 3.4.10 | 2 | 2.99 | 2.58 | 86.2 % | 45.0 | 45 | 29.9 | 0.85 | 2.10 | 7764 |
| Simulation Priority, Balanced | 3.4.9 | 2 | 2.99 | 2.76 | 92.3 % | 30.0 | 30 | 29.8 | 0.75 | 1.64 | 7602 |
| Simulation Priority, Balanced | 3.4.10 | 2 | 3.02 | 2.76 | 91.5 % | 30.0 | 30 | 29.8 | 0.75 | 1.65 | 7590 |
| Graphics Priority, Balanced | 3.4.9 | 2 | 2.99 | 2.53 | 84.5 % | 60.0 | 60 | 59.3 | 1.00 | 7.41 | 7778 |
| Graphics Priority, Balanced | 3.4.10 | 2 | 3.00 | 2.51 | 83.5 % | 60.0 | 60 | 59.3 | 1.00 | 7.28 | 7860 |

**Balanced, split** (live model, temporal diagnostics on)

| Build | Runs | Low-resolution cloud march ms | Resolve ms |
|---|---:|---:|---:|
| 3.4.9 | 2 | 0.48 | 0.20 |
| 3.4.10 | 2 | 0.38 | 0.31 |


In these live runs the storm is young and small on the screen, and 3.4.10 costs the same there as 3.4.9: the savings above come from views full of cloud. The other three rows have two runs each, too few to see a difference in model speed under about 5 %. In the split, the march got cheaper and the resolve dearer; with loads this small the card's changing clock moves such times, so read them as rough.

The two priority modes use their own frame caps and render scales. An unchanged capped frame rate does not mean an unchanged cost; the GPU columns show that. Card memory includes the model.

### Graphics resources

| | 3.4.9 | 3.4.10 |
|---|---:|---:|
| Off, 720p / 1080p / 1440p (MB, estimate) | 189.7 / 210.2 / 238.9 | 190.2 / 210.7 / 239.4 |
| Balanced, 720p / 1080p / 1440p (MB, estimate) | 224.1 / 287.7 / 376.6 | 224.6 / 288.2 / 377.1 |
| Texture units in the cloud pass, Off | 16 of 16 | 16 of 16 |
| Shader start, empty cache: Off / Balanced | 20.8 / 43.1 s | 20.6 / 38.2 s |
| Second start: Off / Balanced | 0.86 / 1.54 s | 1.04 / 1.00 s |

A frame that rebuilds the light volume costs 1.42 ms extra instead of 1.26 ms.

### Picture measurements, 43 scenes, clouds Off

| | 3.4.9 | 3.4.10 |
|---|---:|---:|
| Dots at edges | 0.61 | 0.22 |
| Grain | 0.29 | 0.19 |
| Grid pattern | 2.2 | 2.0 |
| Contour lines | 6.1 | 4.3 |
| Flicker | 2.4 | 2.2 |

Lower is better. The units are the test's own.

## Tried and left out

| Idea | Why not |
|---|---|
| God rays | 17 to 19 % more GPU time, and nobody could point to them in the pictures |
| Cubic filtering in tornado zooms | 28 to 43 % more GPU time, no visible gain |
| Finer detail near the eye | 9 % more on average, 57 % when looking up at a base |
| Search loop for relief light | 30 % more GPU time |
| Rebuilding the empty-space map over several frames | Worse slowest frames and 12 MB more memory |
| 35 micrometre crystals | Bases went nearly black |
| Extra sky light on funnels | No visible difference |
| Curved wind paths between updates | No visible gain; real weather data showed none |
| A softer limit in the 2 x 2 mean | Left most of the dots in dark scenes |
| Thinning the overcast behind a tower | It would hide cloud the model has |

## Suggested settings for an RTX 4070 Ti

- Temporal clouds: **Balanced**. It has the cleanest edges and the lowest cost of the good-looking modes. Off for screenshots, or when the first start should be short.
- Cloud resolution: Match mode.
- Local simulation priority: Automatic. Simulation Priority if the model falls behind with an Ultra tornado zoom.
- Relief 0.6 and cloud detail at their defaults.

## Known issues and gaps

See the changelog. In short: funnels and wall clouds are still smooth, bases are dark, some towers are lost against bright overcast, and finer zooms add no visible cloud detail yet.

Seen only in scripted scenes: rope, cone, wedge, twin and rain-wrapped tornadoes. Not seen at all: leaving a tornado zoom, clouds behind mountains or trees. Measured on one PC and one graphics card.

## Next

1. Light and texture on funnels and wall clouds: their own near shadow at the zoom's grid spacing, and detail tied to the rotation.
2. Particle sizes from the microphysics scheme instead of typical values.
3. Texture on storm bases, from the model's updraft and humidity below the cloud.
4. The change from ragged to smooth base when a zoom appears.
5. Timings on AMD, Intel and slower NVIDIA cards.
