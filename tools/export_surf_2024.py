"""Solve independent SURF/HUXt latitude slices using 2024 HelioMAS boundaries."""

import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import timedelta
from pathlib import Path
import gzip
import json
import os

from export_surf_history import ROOT, model_time, run, write_json
import numpy as np
from netCDF4 import Dataset


START = model_time("2023-10-10")
DISPLAY_START = model_time("2024-01-01")
LAUNCH_END = model_time("2025-01-01")
TAIL_DAYS = 240
LATITUDES = np.linspace(-80,80,31).tolist()
LONGITUDES = 576


def slice_dir(base, latitude):
    return base/f"lat{latitude:.8g}"


def profiles(directory, latitude):
    table = {}
    for path in sorted(directory.glob("*.hdf")):
        with Dataset(path) as d:
            lon = np.asarray(d["fakeDim0"][:], dtype=float)
            lat = np.asarray(d["fakeDim1"][:], dtype=float)
            speed = np.asarray(d["Data-Set-2"][:], dtype=float)
        assert speed.shape == (len(lon), len(lat))
        assert np.isfinite(speed).all() and speed.min() > 0
        colat = np.deg2rad(90-latitude)
        j = np.searchsorted(lat,colat)
        f = (colat-lat[j-1])/(lat[j]-lat[j-1])
        table[int(path.stem)] = lon[:-1], 481*((1-f)*speed[:-1,j-1]+f*speed[:-1,j])

    def boundary(lon, absolute, _origin, cr):
        # The sidereal grid's zero longitude is the initial Sun-Earth line.
        # Blend consecutive Carrington maps around their midpoints.
        carr = (lon+2*np.pi*(1-cr%1)) % (2*np.pi)
        rotation = cr + absolute/(27.2753*86400) - .5
        floor = np.clip(np.floor(rotation).astype(int), min(table), max(table)-1)
        frac = np.clip(rotation-floor,0,1)
        result = np.empty_like(lon)
        for k in np.unique(floor):
            valid = floor==k
            a = np.interp(carr[valid],*table[k],period=2*np.pi)
            b = np.interp(carr[valid],*table[k+1],period=2*np.pi)
            result[valid] = a+(b-a)*frac[valid,None]
        return result
    if not table or len(table) != max(table)-min(table)+1 or not {2276,2301} <= table.keys():
        raise ValueError("HelioMAS maps must include consecutive rotations 2276–2301")
    return boundary


def generate_slice(args):
    base, mas, events, latitude, tail, nlon, parallel = args
    path = slice_dir(base,latitude)
    if (path/"detail.json").exists():
        meta = json.loads((path/"detail.json").read_text())
        if (meta.get("format") == "delta-tracks-v3" and len(meta["trackLon"]) == nlon
                and model_time(meta["last"]) == LAUNCH_END+timedelta(days=tail)):
            return
    path.mkdir(parents=True, exist_ok=True)
    run(events,path,LAUNCH_END-timedelta(seconds=1),tail,start=START,
        launch_end=LAUNCH_END,latitude=latitude,nlon=nlon,
        wind_at_boundary=profiles(mas,latitude),require_crossings=True,
        tracks_only=True,parallel=parallel)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mas", type=Path, default=ROOT/".cache/mas2024")
    parser.add_argument("--out", type=Path, default=ROOT/".cache/surf-2024-fine-slices")
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--latitudes", type=float, nargs="+", default=LATITUDES)
    parser.add_argument("--tail-days", type=int, default=TAIL_DAYS)
    args = parser.parse_args()
    catalog = ROOT/"data/surf-continuous/catalog-inputs.json.gz"
    with gzip.open(catalog,"rt") as f:
        events = [e for e in json.load(f) if START <= model_time(e["injection"]) < LAUNCH_END]
    print(f"{len(events)} catalogued cones including 2023 spin-up; {len(args.latitudes)} latitude slices",flush=True)
    os.environ.setdefault("LOKY_MAX_CPU_COUNT","4")
    tasks = [(args.out,args.mas,events,lat,args.tail_days,LONGITUDES,args.workers==1)
             for lat in args.latitudes]
    if args.workers == 1:
        for task in tasks:
            generate_slice(task)
    else:
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            list(pool.map(generate_slice,tasks))
    latitudes = sorted(args.latitudes)
    first_slice = slice_dir(args.out,latitudes[0])
    meta = json.loads((first_slice/"detail.json").read_text())
    with gzip.open(first_slice/"detail-events.json.gz","rt") as f:
        shared = json.load(f)
    for e in shared:
        for key in ("crossingFrame","rays","status"):
            e.pop(key,None)
    payload = json.dumps(shared,separators=(",",":")).encode()
    (args.out/"events.json.gz").write_bytes(gzip.compress(payload,mtime=0))
    write_json(args.out/"volume.json",{
        **meta,"domain":"volume2024","first":DISPLAY_START.isoformat(),"latitudes":latitudes,
        "boundary":"Predictive Science HelioMAS HMI MAST standard 0201",
    })
    size = sum(p.stat().st_size for p in args.out.rglob("*.bin.gz"))
    print(f"Complete: {size/1e6:.2f} MB compressed",flush=True)


if __name__ == "__main__":
    main()
