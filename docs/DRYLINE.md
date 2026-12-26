# Dynamic drylines

A dynamic dryline (Fronts tab: **Dynamic (from the sounding)**, on for every new dryline and for the Dryline day
button) works its day out from the run's sounding instead of a clock. The code is in `arhtmodelviewer/dryline.py`;
`boundaries.py`, `sim.py`, `volume.py`, `server.py` and chase mode read it.

## The line

- **Heating.** Both sides are heated from sunrise to sunset (`SUNRISE`, `SUNSET`, local solar time). The dry, bare
  ground gets `FLUX_DRY` (430 W/m²) at midday; the green moist side gets `FLUX_MOIST` (240 W/m²), because most of its
  sun goes into evaporation.
- **Mixed layers.** Each side's mixed layer grows into its own morning profile by encroachment. The moist side's
  profile is the sounding with a nocturnal inversion at the ground. The dry side's profile is the sounding's
  elevated mixed layer reaching down to the ground, cooled there overnight.
- **Mix-out.** The moist layer deepens east of the line (`MOIST_SLOPE`, about 1.2 km per 100 km). The line sits where
  the moist side's heat has just brought the whole moist layer up to the cap's temperature (the air just above the
  moist layer), so the moisture mixes into the dry air above it.
  - A strong cap or deep moisture holds the line back; a weak cap lets it surge east.
  - On the bundled OUN 3 May 1999 sounding the line mixes out about 50 km between noon and sunset, at 2–3 m/s.
  - The heat put in varies ±15 % along the line (`HEAT_VARIATION`), so it bulges where it mixes out faster.
- **The dry air.**
  - **Warmth:** its mixed layer's temperature, capped at `DTV_MAX` (2.5 K) warmer than the moist side in virtual
    temperature. Observed drylines are 1–3 K, and the flat model has no High Plains under the dry air, so a larger
    contrast would turn the line into a density current.
  - **Moisture:** the elevated mixed layer's.
  - **Wind:** the sounding's own wind, mixed down over the dry mixed layer (`DRY_WIND` × the layer mean).
  - **Depth:** the dry mixed layer's depth.
- **Evening.** After sunset the mixing stops. The dry side's winds and the line's convergence drop to `MIX_FLOOR`,
  the dry side cools until it is slightly colder than the moist side before dawn, and the line retreats west at up to
  `RETREAT_BASE` plus `RETREAT_FLOW` × the 0–1.5 km wind toward the dry side, fastest around 22:30.

## Storms: the initiating round

The physics trigger still tests the line's warm side every 2 minutes. The mixed-layer depth that gives its lift is now
the moist side's own. For a dynamic dryline:

- **Readiness.** Each test records how close every point is to breaking the cap: 0 at a CIN of 120 J/kg, 1 at
  25 J/kg. Chase mode builds towering cumulus where readiness is high.
- **The round.** From 12:30 local solar time, the first time the cap breaks somewhere (CIN under 25 J/kg, CAPE over
  300), a round of towers goes up along the line (`ROUND_*` in `sim.py`):
  - **Which spots:** the best ones and the nearly-there ones (CIN under 60 J/kg), at most 6 towers, at least 30 km
    apart (or 35 % of the line's storm spacing).
  - **When:** spread over about 40 minutes, best spots first.
  - **How strong:** each push is 5.5–11 m/s, set by how far through the cap the spot is, with some randomness.
- **The model decides.** Weak towers on the edge of the cap usually die; you choose from the storms that survive.
- **Limits.** At most 2 rounds a day, at least 2.5 h apart.

The run's events list says when a round starts and logs each tower's push, CIN and CAPE.

## What you see

- **Cumulus** (`dryline.sky_cloud`), drawn in the 3-D view and chase mode, before any storm exists:
  - a cumulus field where the mixed layer reaches its condensation level;
  - an agitated band of taller cumulus within a few km of the line, where its convergence lifts the moist plume;
  - high-based cumulus over the dry side, only when that air is moist enough;
  - towers building over about 25 minutes where storms are about to be started.
- **Dust and haze.** On the dry side, where the dew point depression is over about 12 °C and the wind is gusty,
  dust blows off the ground and the haze and the low sky turn brown, and visibility drops. The moist side's humid haze
  is a little thicker.
- **Minimap.** The dryline is drawn as a tan line with open scallops toward the moist air.
- **HUD.** One line: which side of the dryline you are on and how far, its motion, the cloud bases, whether the cap
  is holding, weakening or breaking, and how many rounds of towers it has fired.

## Compatibility

- Drylines saved before this version (no `dynamic` key) keep the old clockwork day. Tick the box to make one dynamic.
- Synoptic, HRRR and ERA5 runs are unchanged: their weather makes its own drylines.

# Chase day from one sounding

**Atmosphere tab → Storm environment → Chase day from this sounding** turns a single sounding into a whole evolving
day (`arhtmodelviewer/chaseday.py`). It runs on the HRRR's machinery, so you get the maps, a sounding anywhere,
storm patches that take the air where they are hour by hour, and storms starting where CAPE, CIN and lift allow. The
hourly fields aren't downloaded: they're made from your sounding.

- **The start.** Your sounding is the warm sector's air when the run starts, and the run starts on exactly that air.
  The dryline drawn in the Fronts tab is where the day's dryline starts, and it ends where you drew it. With none
  drawn, a north–south one is used: 600 km long, 60 km west of the map centre (the length and position are settings
  in the chase-day box). Beyond its ends, everything the line does fades out over 120 km into the open warm sector: the
  dry air, the moist layer's thinning, the backed converging inflow and the line's lift. So storms start along the
  line, not along the whole map.
- **The afternoon.**
  - The dryline mixes out (the dynamic dryline above), and the moist side's mixed layer warms by what the sun has
    added since the start.
  - The moist layer thins toward the line, with the elevated mixed layer's air above it, and is deepened again at
    the line's foot, where its convergence lifts a moist plume (`LINE_DEEPEN`).
  - Inflow near the line is backed and converges on it (`LINE_BACK`, `CONV`).
  - The cap erodes along the line first; the open warm sector stays capped unless a trough cools it.
- **After dark.**
  - A nocturnal inversion forms, and the surface wind decouples to about 40 % of the wind aloft.
  - The low-level jet grows: the day's ageostrophic wind turns clockwise about the geostrophic one (Blackadar's
    inertial oscillation). It's damped by `LLJ_DAMP` (0.5), capped at 1.25× the geostrophic wind, and strongest at
    300–900 m some 6–9 h after sunset. Low-level helicity climbs with it.
  - Moisture returns under the jet.
  - The dry side cools more than the moist side, and the line retreats west.
  - The line's lift drops to a quarter of the afternoon's, so dryline storms mostly stop unless a trough is coming in.
- **Upper trough** (none, weak or strong, arriving at a local hour, ramped in over the 6 h before):
  - cooling at 500 hPa (−1.5 / −3 K) and in the cap (−0.8 / −1.6 K);
  - +7 / +14 m/s of wind aloft (deep-layer shear);
  - the 0–1.5 km wind backed 12 / 25° and 2.5 / 5 m/s stronger (low-level shear and helicity);
  - 2.5 / 5 hPa of surface pressure falls and 500 hPa height falls;
  - broad ascent, which keeps storms going into the evening.
- **Warm-sector texture.** Mesoscale variations of about ±0.35 K and ±4 % moisture, so no two storms feed on the same
  air.

**On the bundled OUN 3 May 1999 sounding (12:30 local start, weak trough):**
- **The line:** mixes out about 48 km by 18:30, then retreats west about 40 km by 2:30 am.
- **Near the line:** CIN erodes from about −130 to −65 J/kg by late afternoon, CAPE about 4,300–5,100 J/kg.
- **The open warm sector:** stays capped near −60 J/kg, so storms start along the line.
- **The evening jet:** the 600 m wind grows from about 14 to 30 m/s, and 0–1 km SRH from about 300 to 550.

**Limits:** the world is flat (the High Plains' height is in the dry side's warmer θ). The day is made for a single
afternoon and night: past the next sunrise the boundary layer starts over from the morning profile. The moist side's
winds are your sounding's own by day.
