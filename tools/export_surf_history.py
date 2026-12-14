"""Reconstruct annual equatorial SURF/HUXt speed slices from catalogued eruptions."""

import argparse
from datetime import datetime, timezone, timedelta
import gzip
import json
from pathlib import Path
import os
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("SUNPY_CONFIGDIR", str(ROOT / ".cache" / "sunpy"))
import astropy.units as u
from astropy.constants import m_p
from astropy.time import Time
import numpy as np
from sunpy.coordinates.sun import carrington_rotation_number
from surf.surf import ConeCME, SURF

LON = 48
FRAMES_PER_FILE = 16
SPEED_LOG_ZERO = 1
SPEED_LOG_STEP = .012
WARMUP = 250


def model_time(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def encode(values, zero, step):
    raw = np.rint((np.log10(values)-zero)/step)
    assert raw.min() >= 0 and raw.max() <= 255, (raw.min(), raw.max(), zero)
    rows = raw.astype(np.uint8)
    delta = np.diff(rows, axis=1, prepend=np.zeros_like(rows[:, :1]))
    assert np.array_equal(np.cumsum(delta, axis=1, dtype=np.uint8), rows)
    return delta.tobytes()


def annual(year, events, final, out):
    start = datetime(year, 1, 1, tzinfo=timezone.utc)
    end = min(final, start.replace(year=year+1))
    spin_start = start - timedelta(days=WARMUP) if year > 2000 else start
    launch_time = lambda e: model_time(e["injection"])
    candidates = [e for e in events if spin_start <= launch_time(e) < end]
    cr = float(carrington_rotation_number(Time(spin_start)))
    az = (np.arange(LON)+.5)*2*np.pi/LON
    speed = 370+205*np.exp((np.cos(az-.35)-1)/.18)+85*np.exp((np.cos(az-3.8)-1)/.2)
    span = (end-spin_start).total_seconds()/86400
    with patch("surf.surf.user_data_dir", return_value=str(ROOT / ".cache" / "surf")):
        model = SURF(v_boundary=speed*u.km/u.s, nlon=LON, cr_num=int(cr),
                     cr_lon_init=(1-cr%1)*360*u.deg, frame="sidereal", latitude=0*u.deg,
                     r_min=21.5*u.solRad, r_max=(32*u.AU).to(u.solRad), dr=16*u.solRad,
                     simtime=(span+2)*u.day, dt_scale=42, v_max=4000*u.km/u.s,
                     solver="huxt", parallel=True)
        origin = model.time_init.to_datetime(timezone=timezone.utc)
        candidates = [e for e in candidates if launch_time(e) >= origin]
        candidates.sort(key=launch_time)
        # One tracer slot per cone, but the archive stores just the highlighted
        # one per frame. Applicable cones feed the same radial solver.
        cmes = [ConeCME(t_launch=(launch_time(e)-origin).total_seconds()*u.s,
                         longitude=e["lon"]%360*u.deg, latitude=e["lat"]*u.deg,
                         width=2*e["half"]*u.deg, v=e["speed"]*u.km/u.s,
                         initial_height=model.r[0], cme_fixed_duration=True, fixed_duration=12*u.h,
                         cme_density=600*m_p/u.cm**3, cme_temperature=1e6*u.K)
                for e in candidates]
        model.solve(cmes)
    radius = model.r.to_value(u.AU)
    frame_time = (origin-start).total_seconds() + model.time_out.to_value(u.s)
    # Keep the adjacent endpoint samples to cover the entire requested year.
    lo = max(0, int(np.searchsorted(frame_time, 0, side="right"))-1)
    hi = min(len(frame_time), int(np.searchsorted(frame_time, (end-start).total_seconds()))+1)
    records = slice(lo, hi)
    speed = model.v_grid[records].to_value(u.km/u.s)
    tracers = (model.cme_particles_r[:, records].value*u.km).to_value(u.AU)
    assert np.isfinite(speed).all() and speed.min() > 0 and radius[-1] >= 32, (year,speed.min())
    picked = np.full(hi-lo, -1, dtype=int)
    picked_tracer = np.full((hi-lo, 2, LON), np.nan, dtype="<f4")
    strength = np.array([e["speed"] for e in candidates], dtype=float)
    for i, offset in enumerate(frame_time[records]):
        slab = tracers[:, i]
        if not len(slab):
            break
        lag = np.array([(start+timedelta(seconds=float(offset))-launch_time(e)).total_seconds()/86400
                        for e in candidates])
        had_plasma = np.any((slab[:, 0] > radius[0]) & (slab[:, 0] < radius[-1]), axis=1)
        score = np.where(had_plasma, strength*np.exp(-np.maximum(lag, 0)/24), -1)
        winner = int(np.argmax(score))
        if score[winner] > 0:
            picked[i] = winner
            picked_tracer[i] = slab[winner]
    chunks = []
    for i in range(0, hi-lo, FRAMES_PER_FILE):
        count = min(FRAMES_PER_FILE, hi-lo-i)
        ix = slice(i, i+count)
        fields = (encode(speed[ix], SPEED_LOG_ZERO, SPEED_LOG_STEP), picked_tracer[ix].tobytes())
        data = b"".join(fields)
        filename = f"history-{year}-{i//FRAMES_PER_FILE:02}.bin.gz"
        (out / filename).write_bytes(gzip.compress(data, compresslevel=6, mtime=0))
        chunks.append(dict(file=filename, start=i, count=count))
    details = []
    keep = {}
    for key in sorted(set(picked) - {-1}):
        keep[key] = len(details)
        details.append({**candidates[key], "gridLongitudeDeg": model.cmes[key].longitude_surf.to_value(u.deg)})
    report = dict(domain=f"history-{year}", r=radius.tolist(), lon=model.lon.to_value(u.rad).tolist(),
                  days=(frame_time[records]/86400).tolist(), first=start.isoformat(), last=end.isoformat(),
                  orientationUtc=origin.isoformat(), format="delta-log-u8-speed", framesPerFile=FRAMES_PER_FILE,
                  speedLogZero=SPEED_LOG_ZERO, speedLogStep=SPEED_LOG_STEP,
                  events=details, frameEvents=[keep.get(k, -1) for k in picked],
                  count=sum(start <= model_time(e["first"]) < end for e in events), chunks=chunks)
    (out / f"history-{year}.json").write_text(json.dumps(report, separators=(",", ":")), encoding="ascii")
    size = sum((out / part["file"]).stat().st_size for part in chunks)/1e6
    print(f"{year}: {hi-lo} frames, {report['count']} eruptions (+ lead-in), {size:.2f} MB", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--first", type=int, default=2000)
    parser.add_argument("--end", type=model_time, required=True)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    end = args.end.replace(tzinfo=timezone.utc)
    events = json.loads((ROOT / ".cache" / "cme-catalog" / "events.json").read_text(encoding="utf-8"))
    out = ROOT / "data" / "surf-history"
    out.mkdir(exist_ok=True)
    for year in range(args.first, end.year+1):
        if not args.resume or not (out / f"history-{year}.json").exists():
            annual(year, events, end, out)
    years = sorted(int(path.stem.split("-")[-1]) for path in out.glob("history-*.json"))
    catalog = [e for e in events if years[0] <= model_time(e["first"]).year <= years[-1]]
    index = dict(years=years, through=end.isoformat(), catalogEntries=len(catalog),
                 coneFits=sum(e["method"] == "DONKI cone fit" for e in catalog))
    stored_inputs = json.dumps(catalog, separators=(",", ":")).encode("utf-8")
    (out / "catalog-inputs.json.gz").write_bytes(gzip.compress(stored_inputs, compresslevel=6, mtime=0))
    (out / "index.json").write_text(json.dumps(index, indent=2)+"\n", encoding="ascii")


if __name__ == "__main__":
    main()
