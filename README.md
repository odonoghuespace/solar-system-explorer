# Solar System Explorer

[Open the viewer](https://odonoghuespace.github.io/solar-system-explorer/).

An interactive Three.js orrery with all eight planets, Pluto, and 21 major moons, including
Phobos, Deimos, the four Galilean moons, eight of Saturn's major moons, the five
classical Uranian moons, Triton and Earth's Moon. This is not an exhaustive
catalog of planetary satellites.

- Click a name or globe to follow it. Use mouse drag or arrows to orbit, Shift +
  arrows to pan, scroll/pinch or +/- to zoom, and Home to recenter.
- Scrub 1950–2050, type a UTC date/time, or play at a selectable rate.
- Toggle constellation lines and names over the Milky Way. Earth uses fixed
  cloud and city-light maps with a date-dependent day/night terminator.
- Turn on orbit traces and pole arrows independently. The arrow indicates the
  IAU body-frame north pole (not angular momentum for retrograde bodies).
- **Shadows** shows ring shadows, planetary shadows on the rings, and
  eclipses by the moons. Close views of the Moon, Mars, Phobos, Deimos,
  Mimas, Enceladus and Hyperion also get terrain shadows from measured relief.
  Terrain data loads on demand. The Sun has an animated procedural surface,
  corona and prominences.
- **Magnetic field** shows the internal field of Earth, Jupiter, Saturn,
  Uranus or Neptune when following the planet or one of its moons.
- **Lock orbital view** follows a planet or moon in its rotating orbital frame.
  The camera starts with the Sun or parent planet behind it; drag, pan and zoom to
  reframe. Turning it off goes back to an inertial viewing direction.
- **Overview** enlarges unfocused bodies for visibility. In a focused planet
  system, the planet, its rings, moons and moon orbits enlarge together.
  **True scale** uses physical radii and distances. It is normal for unfocused
  moons and planets to be tiny at wide zoom.
- **Parker spiral** shows a rotating guide and radially moving wind tracers in
  the solar equatorial plane. Play or scrub the timeline; faster wind travels
  farther in the same simulated time and produces a looser spiral.
- **SURF CME · 32 AU** models the observed **11 April 2013 CME**. Both playback
  and the main timeline use the same UTC date. The overlay is hidden outside
  the archive. Switch to **2 AU** for a finer run covering the first 12 days.
  Speed, density and the gold plasma outline are model output, not images of
  the CME. Click inside the traced plasma to follow it. Play loops the
  selected CME window at the main timeline speed (7 days/s by default).
  The ambient solar wind is idealised.
- **2000–2026 continuous** is the default SURF CME run. Scrub across the
  entire date range without changing runs. The simulation reaches 33.5 AU, at
  least 1.1 times Neptune's heliocentric distance throughout this span. The
  2027 propagation tail lets the last recorded launches reach that distance.
  All represented CME tracks can overlap; click one to follow that event.
  The outlines use 432 longitude rays (0.83 degrees apart); the speed and
  density maps use 48. SURF starts with the CME boundaries alone. Turn on
  **Solar wind** to show the flow, and use **Density × r²** to see distant compressions.
- **2024 · 3D CME shells** connects resolved CME tracers on a 576-longitude
  by 31-latitude grid. The default shows the latest six visible shells;
  select **All in view** to see older shells still passing through the
  outer solar system. The model extends to 33.5 AU, past Neptune's orbit.
  The separate wind display is available in the 2D runs. The 2025 tail
  propagates 2024 launches only.

No backend or third-party requests at runtime. Major moon ephemerides are loaded
on demand in five-year packs. Serve the checkout with:

```sh
python -m http.server 8769
```

Then open [localhost:8769](http://localhost:8769). A WebGL-capable browser is
required. See [SOURCES.md](SOURCES.md) for data, caveats and reproduction.
