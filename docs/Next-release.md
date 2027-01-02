<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Clear graphics messages, and fixes for lightning and Mac resolution

### Chase mode's start

- **Progress bar:** the start panel shows how far the shaders are, and **Drive** reads "Preparing graphics…" until they are ready. Before the last large ones, it warns that the page may freeze for a bit.
- **When the graphics can't start:** a red box says what happened and what to try, with buttons to reload, to try with temporal clouds off and to save a bug report. The browser's own error is under Details.
- **During a drive:** a message over the view says when the graphics driver was reset, with a Reload button, and when temporal clouds don't work on your graphics card.
- **Shorter freeze on Windows:** the largest temporal clouds shader can now be built in the background with the others. Direct3D used to build it at its first use, one thread, with the page frozen. Not measured on Windows yet.

### Chase mode on a Mac

- **No more 720p after one hitch:** on Automatic resolution, a short slowdown could leave a fast Mac at its lowest detail and then switch it to 720p for good. It now comes back to full detail. A Mac that really is too slow still goes to 720p.

### The horizon over hills

- **No more bright dashes under a dark storm:** with temporal clouds on and real terrain, the last row of ground at the horizon could be drawn without the cloud, rain or tornado in front of it, as a thin dashed line of bright sky. It now has the same cloud as with temporal clouds off.

### Driving with the keyboard

- **Turning no longer means sliding:** **A** and **D** used to turn the wheels far past what the tyres hold, so every turn at speed was a skid. They now steer as far as the tyres grip, on any road and with every car. Cars corner as hard as before at the same speed, but a skid no longer slows them down, so brake before a tight turn. The handbrake still slides the car, parking keeps the full steering, and gamepads steer as before.

### The detailed map

- **Power lines no longer break into dashes:** far wires are much thinner than a pixel and showed only in some of them. They are now smooth, unbroken lines that get fainter with distance, with the sky or the storm showing through. Fence wire too.
- **Road and soil textures no longer swim:** far from where the page first loaded the map, such as after a host restarts hundreds of miles away, the grain of roads, dirt and grass moved about under the painted lines. It now stays put.

### Lightning at night

- **No more line through the clouds at the horizon:** with temporal clouds on, a flash showed the horizon as a thin straight line through the whole storm, most of all as its glow faded. The cloud's edges kept a thin lit rim for a moment too. Both are gone, and the glow now ends when the flash does.

### Model speed

- **Faster steps on NVIDIA cards:** the model uses ArWen's fused kernels for the same WRF equations, and air masses and tornado zooms cost less. On an RTX 4070 Ti a model step takes 20 to 40 % less time: one storm 32 to 25 ms, a 400 km domain 296 to 185 ms, a High tornado zoom 356 to 282 ms.
- **Storms differ slightly from earlier versions:** results move at rounding level, so the same seed no longer gives the same storm bit for bit. Setting `ARHTMODELVIEWER_FAST_STEP=0` before starting brings the old kernels back.

### Back from another tab

- **Clouds no longer fall behind:** after a while in another tab, the clouds could play far behind the storm and take many updates to catch up. They now show the storm as it is as soon as its next update comes in, and so does a tornado's marker. A paused storm or replay that goes on no longer slows them either.

### Storm starts over terrain

- **Nudgers share one domain:** with terrain on and a maximum patch size set, each long nudging start (the 80-minute tendency kind) got a domain of its own, nearly on top of the others. Starts side by side now share one, which follows them, so the run uses less graphics memory. At limits of about 80 km or less they can still need two.
- **Fixed-size domains take them too:** over terrain, a fixed-size domain could refuse all but the first of these starts as too far away.
- It is on by default. Storms whose path fits the size limit are placed as before.
