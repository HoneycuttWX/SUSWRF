<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Nests, tornado zooms, aerosols and other fixes

### Microphysics

- Air that blows in through a domain's edges now carries aerosols. Before, it carried none, and a long run slowly lost them. NSSL's and WDM6's cloud nuclei no longer fade at the edges either.
- Storm and tornado zooms now pass on everything NSSL, P3, Jensen ISHMAEL and Thompson Hail/Graupel/Aerosol keep about their particles: numbers, volumes and shapes. Before, only part of it was passed on, and rain, graupel or hail in a zoom could get an impossible size or density.

### Physics suites and fire

- Two physics suites that couldn't start now do: the slab-soil one, and Grell-Devenyi on grids finer than 3 km.
- With crown fire off, the fire model no longer reads past the end of an array.

### Nests and tornado zooms

- When a tornado zoom covers at least half of a storm's nest, it takes that nest over instead of running a second one beside it. The nest keeps the detail it has built up, and goes back to the storm when the zoom is removed or jumps to another storm's nests.
- Overlapping nests with the same grid spacing now exchange the air they share. Before, each simulated it on its own and they drifted apart, which left a straight seam in the storm, for example between two tornado zooms. Storms in overlapping nests come out different from before.
- Tornado zooms near each other share an outer nest when both fit in it. This needs storm nests to be on.
- Two tornado zooms that stay almost on top of each other for a minute of model time merge into one.
- The auto zoom no longer puts a second zoom on a vortex that already has one. A storm gets at most one extra zoom for a second mesocyclone (tornadoes still get their own), and one you remove stays off for a while. Two zooms following the very same spin merge after 10 seconds of model time instead of a minute.
- A tornado zoom no longer sends out waves when it is placed or jumps. The air it took in, and its edges at every step, had pressures up to 10 hPa off. Runs with a tornado zoom come out different from before.
- The auto zoom leaves a very weak spin for its storm's own rotation. It takes five minutes of model time with light winds, almost no pressure drop, no tornado and no strengthening, and a clearly stronger rotation more than 3 km away.
- Fronts no longer stall at the edge of a nest. They pass through nests and tornado zooms at their set speed, so runs with fronts and nests come out different from before.
- A nest can be added by hand in a run started without nests, and while a tornado zoom is running. If one can't be added or moved, the map says why.
- **Nests at once** now starts at 1. It was 2. Saved setups keep their own number.
- The tornado zoom's and auto zoom's settings are in the Domain panel too, not only beside the map's zoom tool.
- The Domain panel also sets the size of the vortex core, the finest grid that goes onto the tornado itself. A change during a run now also applies to the zooms the auto zoom puts on later.

### Moving domains

- A fixed domain with storm-sized patches now moves at the grid motion you chose from the start. Before, it only moved once a storm neared its edge.
- A fixed domain without storm-sized patches, or a patch at its size limit, no longer moves about twice as fast as asked.
- The domain keeps its nests away from its edges.
- A new grid motion picked during a run applies at once. The "Use for this run" button is gone.

### Map

- Swaths show at the resolution of the nest or tornado zoom that had the highest value at each place, not always the coarsest grid's. Finer grids give stronger values, so tracks through nests read higher than before. GR2Analyst's placefiles do the same.
- New vorticity swaths show the strongest cyclonic vorticity near the ground. They are under Vorticity, on the chase map, and in GR2Analyst (`/poll/vorttrack.txt`).
- On past frames, the outlines of patches, nests and tornado zooms are where they were then. A zoom's track stops at that time too.
- Coarse blocks no longer show through nests where a run's patches overlap, and overlapping patches and nests are drawn once.
- **Shade air masses** is off by default. Tick it in the fronts and drylines panel to tint the air behind them.

### Setting up runs

- Satellite towers and updraft mergers only happen with Auto outbreak on. Before, storms from fronts, drylines and initiation areas got them with it off too, so those runs come out different.
- **Restart on it now** keeps the setup on the page. The run itself still ends.

### Chase graphics

- Smoke, flames, sparks and the fire's glow no longer show through a tornado, its dust, rain or cloud in front of them.
- With Temporal clouds off, storms no longer show stray white specks at cloud edges.
- With Temporal clouds on, thin cloud such as wisps and weak funnels no longer fades out or goes missing.

### GR2Analyst

- **Share with other computers and Parallels**, in the Radar tab, lets GR2Analyst on another computer or in a virtual machine poll the run. Starting with `--lan` is no longer needed. They get the feeds, not the controls of your runs.
- The Radar tab's GR2Analyst section can add, switch and remove the simulated radars while a run is going.
- The station plots (`metars.txt`) now follow the radar loop with a new reading for every radar volume (they used to change every 10 minutes), show only stations inside the model's domain at that time, and are larger on high-DPI screens.
- Airport radars (TDWRs) now send dealiased velocities by default, as the WSR-88Ds do. Untick **Dealias velocity** when adding one for the raw, folded data.
- In runs faster than real time, warnings and station plots no longer jump back and forth along GR2Analyst's loop.
- Wind barbs for strong winds no longer run past the station.
- 1,749 state mesonet sites join the airports, among them the Oklahoma, West Texas and Kansas mesonets. On the map, zoom in to see them.

### Radar

- With the model on the processor, the radar now uses the reflectivity of Thompson, NSSL, Milbrandt-Yau, Purdue Lin, WSM5 and WDM6 themselves. It used a rough estimate before, which made Thompson's hail cores about 13 dBZ too weak and gave NSSL's a flat 70 dBZ. P3, Morrison, Kessler, WSM3 and WSM6 weren't affected, nor were NVIDIA cards. Jensen ISHMAEL, Ferrier and WSM7 still use the estimate everywhere, because ArWen has no reflectivity for them.
- Where nests or patches overlap, the radar no longer counts their echo more than once. Two grids over the same ground read 3 dB too high, and four 6 dB. This changes GR2Analyst's feed too.

- In a fast run, GR2Analyst could sit on an old volume for half an hour of model time. It now gets the newest finished volume every 20 seconds.

### Sample soundings

- The default sounding, "OUN 1999-05-03 2350Z classic Plains outbreak", is **not** the real balloon from Norman on May 3, 1999. It is a made-up sounding for a day like that, and its label now says "(not real)".
- That sounding and "ARHT violent long-track tornado day" (also made up) had 1000 hPa at a ground 357 m above sea level, where the pressure is about 960 hPa. Their heights are lowered to fit and the levels below the ground are left out. The default storm is weaker than before, and the sea-level pressure warning is gone.

### Soundings

- Loading a table with other columns than the viewer reads, such as SounderPy's CSV, now shows a warning. Its winds were wrong without a message. SounderPy's SHARPpy and CM1 files load correctly.

### Starting and stopping, on every system

- With `--lan`, GR2Analyst and the phone remote on another computer work again. Since 3.4.11 the app refused them, because it took every request from the network for one from the internet link.
- Ctrl+C in the window now gives the app up to 35 seconds to save the run. Before, it was cut off at once and could lose the last two minutes.
- A computer that wakes from sleep no longer risks having its run stopped as "not advancing".

### Known limits

- These changes were tested on a Mac, not on Windows or Linux.
