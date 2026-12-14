"""Generate the interactive example with SURF's HUXt solver, not the renderer."""

from importlib.metadata import version
from pathlib import Path
import json
import os
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("SUNPY_CONFIGDIR", str(ROOT / ".cache" / "sunpy"))
import astropy.units as u
import numpy as np
from surf.surf import SURF


def main():
    # Deliberately synthetic rotating boundary; a dated solar-wind reconstruction
    # would need a dated magnetogram and coronal boundary model instead.
    nlon = 96
    longitude = (np.arange(nlon) + .5) * 2 * np.pi / nlon
    speed = 390 + 220*np.exp((np.cos(longitude-.45)-1)/.16)
    speed += 95*np.exp((np.cos(longitude-3.3)-1)/.18)
    polarity = np.sign(np.cos(longitude-.9))
    with patch("surf.surf.user_data_dir", return_value=str(ROOT / ".cache" / "surf")):
        run = SURF(
            v_boundary=speed*u.km/u.s, b_boundary=polarity, nlon=nlon,
            cr_num=2290, cr_lon_init=360*u.deg, frame="sidereal",
            latitude=0*u.deg, r_min=21.5*u.solRad, r_max=430*u.solRad,
            simtime=8*u.day, dr=3*u.solRad, dt_scale=10, solver="huxt",
        )
        run.solve([])
    radii = run.r.to_value(u.AU)
    phis = run.lon.to_value(u.rad)
    days = run.time_out.to_value(u.day)
    v = run.v_grid.to_value(u.km/u.s)
    frames = np.unique(np.linspace(0, len(days)-1, 65).round().astype(int))
    assert v.shape == (len(days), len(radii), len(phis)), v.shape
    assert np.isfinite(v[frames]).all()
    root = ROOT / "data"
    (root / "surf.bin").write_bytes(np.round(v[frames]).astype("<u2").tobytes())
    (root / "surf.json").write_text(json.dumps({
        "model": "SURF HUXt", "version": version("surfs-up"),
        "r": radii.tolist(), "lon": phis.tolist(), "days": days[frames].tolist(),
        "boundary": "Synthetic fast and slow wind; not a reconstruction.",
        "speedUnits": "km/s", "frame": "sidereal", "latitudeDeg": 0,
    }, indent=2) + "\n", encoding="ascii")
    print("SURF radial/longitude cells:", v.shape[1:], "frames:", len(frames),
          "speed range:", float(v.min()), float(v.max()))


if __name__ == "__main__":
    main()
