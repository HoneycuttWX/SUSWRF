<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Anticyclonic tornadoes, several vortex cores, and swaths

### Chase mode's start

- **Buttons work while the shaders compile:** the menu, the settings, Drive / Spectate and the bug report no longer wait for them; only **Drive** does. They also work if the 3-D view cannot start, with the reason shown.
- **Windows PCs without an NVIDIA card:** the model runs on the processor there, on every core. It now gives way to the browser, so that shader compiling and the chase page are not held up by it. `ARHT_CPU_PRIORITY=normal` turns this off.
- **You on the big map (G):** a larger, pulsing marker shows where you are and which way you face, also while a jump is still loading and when you spectate. Drag the map away and an arrow at its edge points back to you.
- **The chase page rests:** with no storm running (stopped, paused, or SUS-WRF closed) and nothing pressed or moved for 20 s, it draws 10 frames a second instead of taking the whole graphics card. Any key, mouse, touch or gamepad brings it back at once.

### Map

- **Layers > Tornado zoom tracks** shows or hides the orange line behind each tornado zoom on the map. The zooms keep their boxes.
- **Updraft swaths** (Max updraft > Swaths) show the strongest updraft each place has had, at any height. **Pressure swaths** (Pressure > Swaths) show the lowest surface pressure perturbation, so tornadoes and mesocyclones leave a track. Nests and tornado zooms leave theirs at their own spacing. Both are in chase mode's map and for GR2Analyst too (Radar tab).
- **Vortex core:** a 50 m choice, for zooms of 75 m or coarser. The core now goes onto small tornadoes at any zoom detail: the spin it looks for is blurred over 100 m, not over a number of grid cells. An EF2 on an 83 m zoom could go without a core.
- **Low camera over real terrain:** no more specks of ground and sky along the horizon when the camera is close to the ground in a dip.
- **Debris in thin cloud:** with temporal clouds, a piece of debris flying through thin cloud or dust no longer leaves small holes behind it where the sky shines through.
- **EF swath:** the white outlines of the EF bands are thin lines now, as thin on a 200 m grid as on a 10 m one.
- **Cores stay on their tornado:** a vortex core re-centres once its tornado is a tenth of the core's width off its middle. It waited for over a quarter, which left the tornado near the core's edge before the box jumped.
- **Core controls in the zoom bar:** each tornado zoom in the top bar now has its own vortex core settings: spacing or off, box size, and up to how many. They also show how many are on a tornado.
- **Several vortex cores in one zoom:** set **Vortex cores a zoom, at most** to 2 or 3, and each other tornado in the zoom that is EF0 or stronger gets a core too. Cores whose tornadoes merge become one.
- **Tornadoes during a storm start:** a tornado that forms while the start is still pushing the air now counts like any other: tornado list, track, EF rating and swath, survey, warnings. Untick **Count tornadoes while a start is still pushing** in the Storms panel for the old way.
- **Tornadoes on 250 m nests:** grids of 300 m or finer (it was 200 m) now find tornadoes by the vortex's own strength, without waiting for the storm to be 25 minutes old, and draw their EF swath.
- **Anticyclonic tornadoes:** on those grids, tornadoes that spin the other way are now found too. They get a track, an EF rating, an EF swath and a line in the tornado list and damage survey, marked anticyclonic. Tornado warnings still go by cyclonic tornadoes only, and so do tornado zooms unless you tick **Follow anticyclonic tornadoes too** in the tornado zoom settings. With it on, a click goes onto the nearest spin of either kind, and an auto zoom takes in a strong anticyclonic vortex beside its storm's tornado.

### Chase mode

- Over terrain, a tornado zoom that moves no longer leaves a square gap in the clouds and rain until the radar fields are next made.
