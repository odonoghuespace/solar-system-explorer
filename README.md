# Solar System Explorer

[Open the viewer](https://odonoghuespace.github.io/solar-system-explorer/).

An interactive Three.js orrery with all eight planets and 21 major moons, including
Phobos, Deimos, the four Galilean moons, eight of Saturn's major moons, the five
classical Uranian moons, Triton and Earth's Moon. This is not an exhaustive
catalog of planetary satellites.

- Click a name or globe to follow it. Use mouse drag or arrows to orbit, Shift +
  arrows to pan, scroll/pinch or +/- to zoom, and Home to recenter.
- Scrub 1900–2100, type a UTC date/time, or play at a selectable rate.
- Turn on orbit traces and pole arrows independently. The arrow indicates the
  IAU body-frame north pole (not angular momentum for retrograde bodies).
- **Overview** exaggerates sizes and spreads out local moon orbits when focused.
  **True scale** uses physical radii and distances. It is normal for unfocused
  moons and planets to be tiny at wide zoom.
- **Parker spiral** displays a constant radial-wind field guide in the solar
  equatorial plane. **SURF example** displays the actual result of a run with a
  synthetic boundary. Its separate clock is elapsed model time.
- **SURF CME · 32 AU** shows a locally computed `hydro-pui` run with one
  synthetic cone CME. Inspect speed, proton density, or density × r² (to
  reveal compressions far from the Sun). The gold outline traces the injected
  CME plasma. Switch to **2 AU** for a finer independent run of the same launch.

No backend or third-party requests at runtime. Major moon ephemerides are loaded
on demand in five-year packs. Serve the checkout with:

```sh
python -m http.server 8769
```

Then open [localhost:8769](http://localhost:8769). A WebGL-capable browser is
required. See [SOURCES.md](SOURCES.md) for data, caveats and reproduction.
