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
- The **Run** menu under **SURF CME** also has annual **2000–2026** speed replays.
  These use published eruption inputs where available, and interpolate between
  compressed snapshots at playback time. The label and source link identify
  the highlighted event; the gold outline only follows one at a time.

No backend or third-party requests at runtime. Major moon ephemerides are loaded
on demand in five-year packs. Serve the checkout with:

```sh
python -m http.server 8769
```

Then open [localhost:8769](http://localhost:8769). A WebGL-capable browser is
required. See [SOURCES.md](SOURCES.md) for data, caveats and reproduction.
