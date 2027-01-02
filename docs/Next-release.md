<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Clear graphics messages, and fixes for lightning and Mac resolution

### Chase mode's start

- **Progress bar:** the start panel shows how far the shaders are, and **Drive** reads "Preparing graphics…" until they are ready. Before the last large ones, it warns that the page may freeze for a bit.
- **When the graphics can't start:** a red box says what happened and what to try, with buttons to reload, to try with temporal clouds off and to save a bug report. The browser's own error is under Details.
- **During a drive:** a message over the view says when the graphics driver was reset, with a Reload button, and when temporal clouds don't work on your graphics card.
- **Shorter freeze on Windows:** the largest temporal clouds shader can now be built in the background with the others. Direct3D used to build it at its first use, one thread, with the page frozen. Not measured on Windows yet.

### Chase mode on a Mac

- **No more 720p after one hitch:** on Automatic resolution, a short slowdown could leave a fast Mac at its lowest detail and then switch it to 720p for good. It now comes back to full detail. A Mac that really is too slow still goes to 720p.

### Lightning at night

- **No more line through the clouds at the horizon:** with temporal clouds on, a flash showed the horizon as a thin straight line through the whole storm, most of all as its glow faded. The cloud's edges kept a thin lit rim for a moment too. Both are gone, and the glow now ends when the flash does.
