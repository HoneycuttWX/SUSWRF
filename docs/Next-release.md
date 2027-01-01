<!-- Goes to the top of CHANGELOG.md with the version number. Its first line must stay a version: update.py reads it. -->

# Not released yet | Chase mode fixes, and touch

### Map

- **Layers > Tornado zoom tracks** shows or hides the orange line behind each tornado zoom on the map. The zooms keep their boxes.
- **Updraft swaths** (Max updraft > Swaths) show the strongest updraft each place has had, at any height. **Pressure swaths** (Pressure > Swaths) show the lowest surface pressure perturbation, so tornadoes and mesocyclones leave a track. Nests and tornado zooms leave theirs at their own spacing. Both are in chase mode's map and for GR2Analyst too (Radar tab).

### Chase mode

- On a bridge, the trees, poles and fences on the ground below no longer stop your car. The bridge's own railings still do. Poles and street lamps no longer stick up through a bridge deck.
- In a tunnel, the trees and buildings on the hill above no longer stop you, in the car or on foot.
- Tunnels longer than one piece of the map no longer have a step in the road where two pieces meet.
- Grass, soil and gravel on the detailed map no longer sparkle as you drive, and the dashes between lanes no longer break up far away.
- The Milky Way no longer depends on a calculation that some graphics cards get wrong.
- A tornado's damage path has no gaps. At some grid spacings about half of it was missing. Adding up the damage is also faster.
- Trees show the damage from a run without a tornado zoom too.
- If the detailed map's server does not answer, chase mode tells you and keeps trying. Before, one failed request left you on the basic map.
- A gas station that was built before its road had loaded moves to the road once it is there.
- With the run-ahead buffer on, the storm stays still while the run is paused. It used to keep moving until it caught up with the model.
- The start panel says on phones and tablets that chase mode needs a keyboard and mouse, or a game controller.

### Touch screens

- The map, the 3-D view and the sounding editor work with a finger. On the map and in the 3-D view, two fingers zoom.
