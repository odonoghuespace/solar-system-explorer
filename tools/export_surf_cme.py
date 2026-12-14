"""Run SURF-hydro for the observed 11 April 2013 CME in two domains."""

import argparse
from importlib.metadata import version
import json
from pathlib import Path
import os
from time import perf_counter
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("SUNPY_CONFIGDIR", str(ROOT / ".cache" / "sunpy"))
import astropy.units as u
from astropy.constants import m_p
from astropy.time import Time
import numpy as np
from sunpy.coordinates.sun import carrington_rotation_number
from surf.surf import ConeCME, SURF


EVENT = dict(
    id="20130411", firstObservedUtc="2013-04-11T07:24:00Z",
    innerBoundaryUtc="2013-04-11T11:54:00Z", observedEarthShockUtc="2013-04-13T22:15:00Z",
    source="https://ccmc.gsfc.nasa.gov/static/files/CCMC_SWPC_annex_final_report.pdf#page=4",
)
EPOCH = Time(EVENT["firstObservedUtc"].removesuffix("Z"), scale="utc")
INJECTION = Time(EVENT["innerBoundaryUtc"].removesuffix("Z"), scale="utc")
# NOAA/CCMC cone fit. Pulse length, density and temperature are model assumptions.
CMESPEC = dict(longitudeDeg=-17, latitudeDeg=-6, widthDeg=96, speedKmS=743,
               durationHours=12, densityCm3=600, temperatureK=1e6)
DOMAINS = {
    "inner": dict(outer_au=2, duration=12, dr=1.5, stride=10),
    "outer": dict(outer_au=32, duration=210, dr=8, stride=18),
}
LON_COUNT = 96
MAX_SPEED = 1600
QUANTUM_LOG_N = 0.001
LOG_ZERO = -4


def first_crossing(days, radius, threshold):
    idx = np.flatnonzero(radius >= threshold)
    if not len(idx):
        return None
    i = idx[0]
    return float(np.interp(threshold, radius[i-1:i+1], days[i-1:i+1])) if i else float(days[i])


def run_domain(name):
    config = DOMAINS[name]
    az = (np.arange(LON_COUNT) + .5) * 2*np.pi / LON_COUNT
    speed = 370 + 205*np.exp((np.cos(az-.35)-1)/.18) + 85*np.exp((np.cos(az-3.8)-1)/.2)
    cr = float(carrington_rotation_number(EPOCH))
    cr_number = int(cr)
    cr_lon_init = (1 - (cr-cr_number))*360*u.deg
    # The two runs share the same boundary conditions and launch. The finer run
    # resolves the near-Sun phase; it is not stitched into the outer solver.
    begin = perf_counter()
    with patch("surf.surf.user_data_dir", return_value=str(ROOT / ".cache" / "surf")):
        model = SURF(
            v_boundary=speed*u.km/u.s, nlon=LON_COUNT, cr_num=cr_number, cr_lon_init=cr_lon_init,
            frame="sidereal", latitude=0*u.deg, r_min=21.5*u.solRad,
            r_max=(config["outer_au"]*u.AU).to(u.solRad), dr=config["dr"]*u.solRad,
            simtime=config["duration"]*u.day, dt_scale=config["stride"],
            v_max=MAX_SPEED*u.km/u.s, solver="hydro-pui", parallel=True,
        )
        assert abs((model.time_init - EPOCH).to_value(u.s)) < 1
        launch = INJECTION - model.time_init
        cme = ConeCME(
            t_launch=launch.to(u.s), longitude=CMESPEC["longitudeDeg"]%360*u.deg,
            latitude=CMESPEC["latitudeDeg"]*u.deg, width=CMESPEC["widthDeg"]*u.deg,
            v=CMESPEC["speedKmS"]*u.km/u.s, initial_height=model.r[0],
            cme_fixed_duration=True, fixed_duration=CMESPEC["durationHours"]*u.h,
            cme_density=CMESPEC["densityCm3"]*m_p/u.cm**3,
            cme_temperature=CMESPEC["temperatureK"]*u.K,
        )
        print(f"{name}: {model.nr} radial cells x {model.nlon} longitudes; "
              f"spin-up {model.buffertime.to_value(u.day):.1f} days; "
              f"{model.nt_out} output frames", flush=True)
        model.solve([cme])
    radius = model.r.to_value(u.AU)
    lon = model.lon.to_value(u.rad)
    days = model.time_out.to_value(u.day) - launch.to_value(u.day)
    speed = model.v_grid.to_value(u.km/u.s)
    density = (model.rho_grid/m_p).to_value(u.cm**-3)
    tracer = (model.cme_particles_r[0].value*u.km).to_value(u.AU)
    assert speed.shape == density.shape == (len(days), len(radius), len(lon))
    assert tracer.shape == (len(days), 2, len(lon))
    assert np.isfinite(speed).all() and np.isfinite(density).all()
    assert np.min(speed) > 0 and np.min(density) > 0
    assert np.isfinite(tracer[days >= 0]).any()
    assert not np.isfinite(tracer[days < -model.dt_out.to_value(u.day)]).any()
    grid_lon = model.cmes[0].longitude_surf.to_value(u.deg)
    assert abs((grid_lon-CMESPEC["longitudeDeg"]+180)%360-180) < 1
    peaks = np.max(np.where(np.isfinite(tracer[:, 0, :]), tracer[:, 0, :], -1), axis=1)
    crossings = {str(distance): first_crossing(days, peaks, distance)
                 for distance in (1, 2, 5.2, 9.6, 19.2, 30, 31) if distance < radius[-1]}
    if name == "outer":
        assert radius[-1] >= 32 and crossings["30"] is not None, crossings
    else:
        assert crossings["1"] is not None, crossings
    n = np.round((np.log10(density) - LOG_ZERO)/QUANTUM_LOG_N)
    assert np.min(n) >= 0 and np.max(n) <= 65535
    # Frame records: speed UInt16, logarithmic density UInt16, front/back
    # tracer radii Float32 (AU) with NaNs for rays not intersecting the CME.
    path = ROOT / "data" / f"surf-cme-{EVENT['id']}-{name}"
    with path.with_suffix(".bin").open("wb") as out:
        for i in range(len(days)):
            out.write(np.round(speed[i]).astype("<u2").tobytes())
            out.write(n[i].astype("<u2").tobytes())
            out.write(tracer[i].astype("<f4").tobytes())
    report = dict(
        model="SURF hydro-pui", version=version("surfs-up"),
        r=radius.tolist(), lon=lon.tolist(), days=days.tolist(),
        domain=name, spinupDays=model.buffertime.to_value(u.day), event=EVENT,
        cme={**CMESPEC, "gridLongitudeDeg": grid_lon},
        resolutionSolarRadii=config["dr"], speedRange=[float(speed.min()), float(speed.max())],
        densityRange=[float(density.min()), float(density.max())],
        densityLogZero=LOG_ZERO, densityLogStep=QUANTUM_LOG_N,
        frame="sidereal", latitudeDeg=0, radialCrossingsDays=crossings,
        ambientWind="analytic, not reconstructed from observations",
    )
    path.with_suffix(".json").write_text(json.dumps(report,indent=2)+"\n",encoding="ascii")
    print(f"{name}: {perf_counter()-begin:.1f} s; r={radius[-1]:.3f} AU; "
          f"tracer crossings in days after launch: {crossings}", flush=True)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("domains", nargs="*", choices=tuple(DOMAINS))
    args = parser.parse_args()
    for domain in args.domains or DOMAINS:
        run_domain(domain)
