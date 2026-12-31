<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Aerosols, zooms and other fixes

### Microphysics

- Air that blows in through a domain's edges now carries aerosols. Before, it carried none, and a long run slowly lost them. NSSL's and WDM6's cloud nuclei no longer fade at the edges either.
- Storm and tornado zooms now pass on everything NSSL, P3, Jensen ISHMAEL and Thompson Hail/Graupel/Aerosol keep about their particles: numbers, volumes and shapes. Before, only part of it was passed on, and rain, graupel or hail in a zoom could get an impossible size or density.

### Physics suites and fire

- Two physics suites that couldn't start now do: the slab-soil one, and Grell-Devenyi on grids finer than 3 km.
- With crown fire off, the fire model no longer reads past the end of an array.

### Chase graphics

- Smoke, flames, sparks and the fire's glow no longer show through a tornado, its dust, rain or cloud in front of them.
- With Temporal clouds off, storms no longer show stray white specks at cloud edges.

### Radar

- With the model on the processor, the radar now uses the reflectivity of Thompson, NSSL, Milbrandt-Yau, Purdue Lin, WSM5 and WDM6 themselves. It used a rough estimate before, which made Thompson's hail cores about 13 dBZ too weak and gave NSSL's a flat 70 dBZ. P3, Morrison, Kessler, WSM3 and WSM6 weren't affected, nor were NVIDIA cards. Jensen ISHMAEL, Ferrier and WSM7 still use the estimate everywhere, because ArWen has no reflectivity for them.

### Soundings

- Loading a table with other columns than the viewer reads, such as SounderPy's CSV, now shows a warning. Its winds were wrong without a message. SounderPy's SHARPpy and CM1 files load correctly.

### Starting and stopping, on every system

- With `--lan`, GR2Analyst and the phone remote on another computer work again. Since 3.4.11 the app refused them, because it took every request from the network for one from the internet link.
- Ctrl+C in the window now gives the app up to 35 seconds to save the run. Before, it was cut off at once and could lose the last two minutes.
- A computer that wakes from sleep no longer risks having its run stopped as "not advancing".

### Known limits

- These changes were tested on a Mac, not on Windows or Linux.
