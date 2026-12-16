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

- Mercury, Venus, Earth, Moon, Mars, Jupiter, Saturn, Saturn ring, Uranus,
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
  specified by the supplying archive.
- Pluto: the [USGS New Horizons LORRI/MVIC global mosaic](https://www.usgs.gov/media/images/pluto-global-mosaic-new-horizons-july-2017)
  (public domain, NASA/JHUAPL/SwRI), resampled to 2K. Unobserved terrain
  remains unmapped. Centre positions use [JPL PLU060](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/spk/satellites/plu060.cmt)
  with DE440s, and rotation uses IAU Pluto coefficients from PCK00011.
- Milky Way and stars: [NASA SVS Deep Star Maps 2020](https://svs.gsfc.nasa.gov/4851/),
  NASA Goddard Space Flight Center Scientific Visualization Studio / Ernie Wright.
  The native 8K celestial map (4K on devices with smaller texture limits) is
  reprojected from equatorial to J2000 ecliptic coordinates with
  `tools/export_sky.py`. Its brightness is scaled for display; it is not a
  photometric reference.
- Earth city lights: [NASA Earth Observatory Black Marble, 2016](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/),
  derived from the 0.1-degree colour composite (Suomi NPP VIIRS). The warm
  lights are extracted and faded in on the night side. The cloud opacity
  map is [Solar System Scope's Earth Clouds](https://commons.wikimedia.org/wiki/File:Solarsystemscope_texture_2k_earth_clouds.jpg)
  (INOVE, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), converted
  to grayscale WebP. Cloud patterns and lights are fixed composites, not
  observations for the date on the timeline.
- Constellation names and figures: [D3-Celestial](https://github.com/ofrohn/d3-celestial)
  by Olaf Frohn ([BSD 3-Clause license](./vendor/d3-celestial-LICENSE.txt)).
  The compact data and Earth textures are prepared by `tools/export_earth_sky.py`.
- Three.js r160 and OrbitControls, and Lucide, are bundled with their licenses.

## Solar wind

- The analytic Parker guides use a 25.38-day sidereal rotation period and
  adjustable constant radial speed. They are magnetic field guides, not wind
  streamlines or magnetic polarity predictions.
- **11 April 2013 CME:** The [NOAA cone fit compiled by NASA CCMC](https://ccmc.gsfc.nasa.gov/assessment/topics/SEP/campaign2020/20130411.php)
  gives the first LASCO C2 sighting at 07:24 UTC, modeled passage of 21.5 solar
  radii at 11:54 UTC, speed 743 km/s, direction 6° south and 17° east of the
  Sun–Earth line, and a 48° half-width. The [CCMC validation report](https://ccmc.gsfc.nasa.gov/static/files/CCMC_SWPC_annex_final_report.pdf#page=4)
  records the observed near-Earth shock at 22:15 UTC on 13 April; this is not a
  timing constraint imposed on the SURF solver.
- [SURF](https://github.com/University-of-Reading-Space-Science/SURF) (MIT,
  University of Reading Space Science) v1.1.0 `hydro-pui` uses 96 longitude
  bins in the solar equatorial plane.
  The launch parameters above are observation-based. The background is an
  idealised rotating fast/slow wind, not the measured wind on that date; 12 h,
  600 protons/cm³, and 1 MK are assumed injection parameters. The 32.02 AU run
  uses 8 solar-radius cells and 215 days of spin-up before the displayed UTC
  window; the 2 AU run uses 1.5 solar-radius cells. They are not stitched.
- Gold lines follow SURF's front and rear tracers. They are not shock contours:
  compression can propagate ahead of them. The earliest front tracer crosses
  30 AU about 103 days after injection; this is not an observed feature at
  Neptune or a forecast. Density
  is logarithmic; density × (r/AU)² removes the leading geometric dilution
  to show relative structure more clearly. Magnetic flux-rope structure and a
  3D magnetic field are not modeled. See the [SURF paper](https://doi.org/10.1007/s11207-026-02738-7).
- **Continuous 2000–2026 archive**: daily-scale equatorial speed and proton
  density maps. The SURF/HUXt solver and CME tracers use 432 longitude rays
  (0.833 degrees apart); the speed and density exports use 48. The wind and
  tracers carry their state between chunks on an inertial grid.
  The 33.5 AU target exceeds 1.1 times Neptune's maximum sampled distance
  (30.121 AU) from the viewer's JPL ephemeris over the run. The included catalogue
  ends on 14 December 2026; the 2027 tail only propagates known eruptions.
  Inputs combine [NASA DONKI cone fits](https://ccmc.gsfc.nasa.gov/tools/DONKI/)
  and [SOHO/LASCO halo observations](https://cdaw.gsfc.nasa.gov/CME_list/HALO/halo.html).
  For halo entries without a matching usable cone fit, source coordinates are
  a direction proxy, the half-width is assumed to be 45 degrees, and the time
  to 21.5 solar radii is estimated from the reported space speed. Both sources
  are filtered for usable parameters and equatorial coverage. No catalogued
  input does not mean there were no eruptions. The ambient wind is idealised,
  not a historical validation data product. Cones missed by the equatorial
  grid are marked as passive tracers advected in the model wind,
  not independent speed disturbances. Crossings are radial distances, not
  predicted Neptune impacts. Interpolation is for display.
  `data/surf-continuous/catalog-inputs.json.gz` records the normalized inputs;
  `detail-events.json.gz` includes the track method and crossing frame. The
  track coordinates use lossless per-ray delta coding within each block.
- Archive density solves radial proton-number continuity with the prescribed
  HUXt speeds. An upwind finite-volume update transports `n*(r/AU)^2` across
  shells, assuming a uniform inner particle flux equivalent to 5 protons/cm³
  at 1 AU and 400 km/s. There are no measured CME-specific densities, pressure
  feedback, or pickup-ion sources in this layer. The speed between stored
  samples is linearly interpolated for density transport. The separate April
  2013 detailed replay still uses the original pressure-coupled hydro model.
- **2024 latitude run:** [Predictive Science HelioMAS](https://www.predsci.com/mhdweb/overview.php)
  HMI MAST 0201 wind maps at 30 solar radii (Carrington rotations 2276–2301)
  are blended in time and used at SURF's 21.5 solar-radius inner boundary.
  Independent SURF/HUXt radial solves use 31 latitude slices from 80° S to
  80° N and 576 longitude rays per slice. The run spins up from October
  2023, displays from January 2024, and
  carries the 2024 launches through August 2025 to the 33.5 AU domain edge.
  Eruptions use the existing catalog and its observing biases; a fitted cone
  can miss every grid cell, or overlap and be superseded near the source.
  Shells connect resolved front/rear tracers only, not the shock. Wind speed
  is solved independently on each ray, but only the CME tracers are shipped
  for this run. There is no cross-latitude flow or magnetic deflection.
  The model is a historical reconstruction, not measured wind.

## Shadows and Sun

Ring and moon shadows use direct ray tests on physical ephemeris positions,
independent of the displayed scale. Moons are spherical blockers with a
finite solar disk; the projected oblate primary shadows its rings. Thin
ring bands have illustrative opacities, with the Cassini Division left open.
The Sun's animated surface, corona and prominences are procedural.

### Measured terrain

- Moon: [NASA SVS CGI Moon Kit / LRO LOLA](https://svs.gsfc.nasa.gov/4720/),
  `ldem_16_uint.tif` as `moon.tif`, resampled to 4096 x 2048.
- Mars: Mars Global Surveyor MOLA
  [MEGDR mean radius](https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg016/),
  `megr90n000eb.img` as `mars-radius.img`, resampled to 4096 x 2048.
- Enceladus: [USGS Cassini DEM, Schenk & McKinnon (2024)](https://astrogeology.usgs.gov/search/map/enceladus-cassini-global-dem-200m-schenk)
  as `enceladus.tif`, added to its triaxial reference and resampled to 2048 x 1024.
- Phobos: [Willner et al., Mars Express HRSC/Viking](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/dsk/satellites/),
  `phobos_2014_09_22.bds` as `phobos.bds`, traced onto 1024 x 512.
- Deimos: [Ernst et al. (2023) SPC](https://doi.org/10.1186/s40623-023-01814-7),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  Mimas: [Gaskell Cassini/Voyager shape](https://doi.org/10.26033/22n9-v553).
  Hyperion: [Thomas, Joseph & Ansty, Saturn Small Moon Shape Models](https://doi.org/10.26033/ewy3-jy61),
  [CC0](https://creativecommons.org/publicdomain/zero/1.0/).
  Their respective `deimos.cmod`, `mimas.cmod` and `hyperion.cmod` from
  [CelestiaContent](https://github.com/CelestiaProject/CelestiaContent/tree/master/models)
  were converted to 512 x 256 radial grids.

Regenerate with `python tools/export_terrain.py /path/to/source/files`.
The viewer samples the measured heights along short rays toward the simulated
Sun, with an approximate soft edge, and uses local terrain slopes for lighting.
Phobos, Deimos and Hyperion also use the radial shape for their silhouettes after
the terrain loads. Hyperion has no reliable date-dependent rotation in this
viewer, so its displayed orientation and shadow timing are illustrative.
This is a visualization, not a terrain-illumination product: small features
below the grid resolution and some distant horizon shadows are not resolved.

## Magnetic fields

The body-fixed traces are reused from the
[Russell-McPherron viewer](https://github.com/odonoghuespace/russell-mcpherron/tree/8786d58).
Earth uses IGRF-14 (2025); Jupiter Juno JRM33; Saturn Cassini 11;
Uranus Voyager Q3; and Neptune Voyager O8. Arrows follow the field from
the original model traces. The same model rotates with each planet on all
dates; the lines do not include solar-wind distortion or secular variation.

## Reproduce

```sh
python tools/export_ephemeris.py --kernels /path/to/naif/kernels --satellites /path/to/satellite/kernels
python tools/export_surf_cme.py inner outer
python tools/pack_surf_cme.py
python tools/estimate_surf_storage.py
python tools/fetch_cme_catalog.py --end 2026-12-14
python tools/export_surf_history.py --through 2026-12-14T23:59:59Z
python tools/validate_surf_history.py
python tools/export_surf_2024.py --mas .cache/mas2024
python tools/pack_surf_volume.py .cache/surf-2024-fine-slices data/surf-2024-shells
python tools/test_viewer.py http://localhost:8769
```

The ephemeris exporter needs NumPy, SciPy and SpiceyPy; supply pck00011.tpc,
naif0012.tls, de440s.bsp, mar099.bsp, jup365.bsp, sat441.bsp, ura182.bsp and
nep097.bsp and plu060.bsp. Use a separate environment with `surfs-up==1.1.0` for the SURF run.
Browser testing uses Playwright and Chrome or Chromium.
