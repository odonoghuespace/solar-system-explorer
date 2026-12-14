# Sources and conventions

## Positions and orientation

- [JPL DE440s](https://ssd.jpl.nasa.gov/planets/eph_export.html) for heliocentric
  planetary positions. Satellite paths are planetocentric [JPL SPICE](https://ssd.jpl.nasa.gov/sats/ephem/files.html)
  vectors from MAR099, JUP365, SAT441, URA182 and NEP097, plus DE440s for the Moon.
  No apparent light-time or observer projection is applied.
- For Mars and the outer planets, the wide view uses the system barycentre.
  The local view adds the center-of-body correction. Past/future curves show
  roughly one orbital period sampled around the selected date (with the window
  shifted at coverage limits). The paths need not close exactly.
- Body orientation, including rotation sense, epoch, prime meridian, pole
  precession and periodic terms, uses [NAIF PCK00011](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc).
  Gas giant cloud patterns are static textures carried by the reference
  rotation; real bands drift at different rates. Hyperion has no predictive spin
  model and is shown with a fixed placeholder orientation. Displayed spin
  inclination is relative to the J2000 ecliptic, not to each body's orbit.
- The time conversion uses the [NAIF leap-second kernel](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/lsk/naif0012.tls)
  and SPICE's approximate TDB correction. Before 1972 and after the last known
  leap second, the UTC labels use SPICE's extrapolated convention.
- Coefficients use an independent SPICE validation grid. The largest checked
  heliocentric planet error was under 1 km. Planet-relative moon
  positions were within 1.34 km on the tested dates. These are interpolation
  checks against the kernels, not estimates of the kernels' physical uncertainty.
- Ring opacity is illustrative. Saturn displays the main ring system from the C
  ring to the outer A ring. The other giant planets show selected rings only.

## Texture credits

- Sun, Mercury, Venus, Earth, Moon, Mars, Jupiter, Saturn, Saturn ring, Uranus,
  and Neptune: [Solar System Scope (INOVE)](https://www.solarsystemscope.com/textures/),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Planet maps and the
  Moon were mirrored from [Sanghel/solar-system-3d](https://github.com/Sanghel/solar-system-3d/tree/develop/public/textures).
  These are processed global maps or composites, not images from the scrubbed date.
- Io, Europa, Ganymede, Callisto, Titan, Triton: Voyager, Galileo and Cassini
  mosaics, NASA/JPL/USGS Astrogeology and participating instrument teams, as
  listed in [the six source mosaic credits](https://github.com/Sanghel/solar-system-3d/blob/develop/public/textures/README.md).
- Phobos: Phil Stooke (NASA PDS, Small Bodies Maps V3.0) and Askaniy Anpilogov,
  [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Deimos: Phil Stooke,
  NASA PDS Small Bodies Maps V3.0, [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
  Ariel and Miranda: ItzImcool, Paul Schenk, NASA/JPL and Ted Stryk,
  [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  These maps were reduced from 4K to 2K; remapped texture copies retain the same licenses.
- Mimas, Enceladus, Tethys, Dione, Rhea, and Iapetus: enhanced Cassini mosaics
  by Paul Schenk via [CelestiaContent](https://github.com/CelestiaProject/CelestiaContent),
  reduced to 2K. Rhea also uses Björn Jónsson's albedo map. Hyperion: ItzImcool,
  from spacecraft imagery, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Umbriel, Titania, and Oberon: ItzImcool using maps by Paul Schenk, with
  processing by Ted Stryk and, for Umbriel, a mosaic by Phil Stooke. See
  [CelestiaContent's original credits](https://github.com/CelestiaProject/CelestiaContent).
- Some maps are lower than 2K or include areas with incomplete observation
  coverage. Their prime-meridian registration is illustrative where not
  specified by the supplying archive. Stars are decorative, not a catalog.
- Three.js r160 and OrbitControls, and Lucide, are bundled with their licenses.

## Solar wind

- The analytic Parker guides use a 25.38-day sidereal rotation period and
  adjustable constant radial speed. They are magnetic field guides, not wind
  streamlines or magnetic polarity predictions.
- [SURF](https://github.com/University-of-Reading-Space-Science/SURF), MIT,
  University of Reading Space Science, v1.1.0, HUXt solver, 0° latitude,
  21.5–430 solar radii. This independently scrubbed example has a synthetic
  corotating fast/slow boundary and contains no observed event. The canvas
  shows modeled radial speed in km/s on a solar-equatorial slice.
- **CME:** SURF v1.1.0 `hydro-pui` (compressible radial solver with approximate
  pickup-ion deceleration), 96 longitude bins, 0° latitude, synthetic rotating
  fast/slow wind. One 850 km/s, 60°-wide cone injects plasma at 0.1 AU for
  12 hours, with 600 protons/cm³ and 1 MK at the boundary. The 32.02 AU run
  uses 8 solar-radius cells, 215 days of spin-up, and about 209 days after
  launch. A separate 2 AU run with the same launch uses 1.5 solar-radius cells
  to show the early phase. They are not stitched into a single trajectory.
- Gold lines follow SURF's front and rear tracers. They are not shock contours:
  compression can propagate ahead of them. The earliest front tracer crosses
  30 AU around day 101; this is not a Neptune encounter or a forecast. Density
  is logarithmic; density × (r/AU)² removes the leading geometric dilution
  to show relative structure more clearly. Magnetic flux-rope structure and a
  3D magnetic field are not modeled. See the [SURF paper](https://doi.org/10.1007/s11207-026-02738-7).

## Reproduce

```sh
python tools/export_ephemeris.py --kernels /path/to/naif/kernels --satellites /path/to/satellite/kernels
python tools/export_surf.py
python tools/export_surf_cme.py inner outer
python tools/pack_surf_cme.py
python tools/test_viewer.py http://localhost:8769
```

The ephemeris exporter needs NumPy, SciPy and SpiceyPy; supply pck00011.tpc,
naif0012.tls, de440s.bsp, mar099.bsp, jup365.bsp, sat441.bsp, ura182.bsp and
nep097.bsp. Use a separate environment with `surfs-up==1.1.0` for the SURF run.
Browser testing uses Playwright and Chrome or Chromium.
