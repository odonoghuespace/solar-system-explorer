"""Check annual chunk integrity and compare interpolation with withheld frames."""

import gzip
import json
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[1] / "data"


def verify_archive():
    root = ROOT / "surf-history"
    index = json.loads((root / "index.json").read_text())
    assert index["years"] == list(range(2000, 2027))
    inputs = json.loads(gzip.decompress((root / "catalog-inputs.json.gz").read_bytes()))
    assert len(inputs) == index["catalogEntries"]
    total = frames = 0
    for year in index["years"]:
        m = json.loads((root / f"history-{year}.json").read_text())
        n = len(m["days"])
        nr, nl = len(m["r"]), len(m["lon"])
        assert m["format"] == "delta-log-u8-speed" and m["r"][-1] >= 32
        assert all(b > a for a, b in zip(m["days"], m["days"][1:]))
        assert len(m["frameEvents"]) == n and all(-1 <= i < len(m["events"]) for i in m["frameEvents"])
        cursor = 0
        for part in m["chunks"]:
            data = (root / part["file"]).read_bytes()
            decoded = gzip.decompress(data)
            assert cursor == part["start"] and len(decoded) == part["count"]*(nr*nl+8*nl)
            stride = part["count"]*nr*nl
            speed = np.frombuffer(decoded[:stride], np.uint8).reshape(-1, nr, nl)
            speed = 10**(m["speedLogZero"] + m["speedLogStep"]*np.cumsum(speed, axis=1, dtype=np.uint8))
            assert np.isfinite(speed).all() and speed.min() > 0 and speed.max() < 5000
            tracer = np.frombuffer(decoded[stride:], "<f4")
            assert not np.isinf(tracer).any() and np.all(tracer[np.isfinite(tracer)] > 0)
            cursor += part["count"]
            total += len(data)
        assert cursor == n
        frames += n
    return f"{frames} checked frames, {total/1e6:.2f} MB of gzip chunks"


def held_out():
    m = json.loads((ROOT / "surf-cme-20130411-outer.json").read_text())
    r, lon = np.array(m["r"]), m["lon"]
    nr, nl = len(r), len(lon)
    kind = np.dtype([("speed", "<u2", (nr, nl)), ("density", "<u2", (nr, nl)), ("tracer", "<f4", (2, nl))])
    archive = np.concatenate([np.frombuffer(gzip.decompress((ROOT / p["file"]).read_bytes()), kind) for p in m["chunks"]])
    scores = []
    for i in range(1, len(archive)-1, 2):
        for j in range(nl):
            a, ref, b = archive["speed"][i-1:i+2, :, j].astype(float)
            a = 10**(1+.012*np.rint((np.log10(a)-1)/.012))
            b = 10**(1+.012*np.rint((np.log10(b)-1)/.012))
            f0, f1, f2 = archive["tracer"][i-1:i+2, 0, j]
            if not np.isfinite(f0+f1+f2) or not f0 <= f2 < r[-1]:
                continue
            dr = f2-f0
            df = dr*np.maximum(0, 1-np.abs(r-(f0+f2)/2)/max(.5, 2*dr))
            advanced = np.sqrt(np.interp(r-df/2,r,a)*np.interp(r+df/2,r,b))
            local = np.abs(r-f1) < max(.5, 2*dr)
            scores.append([np.abs(x[local]-ref[local]).mean() for x in (a,np.sqrt(a*b),advanced)])
    return dict(zip(("hold", "blend", "front-aware"), np.mean(scores, axis=0).round(2).tolist()))


if __name__ == "__main__":
    print(verify_archive())
    print(f"Held-out 2013 near-front mean speed error (km/s): {held_out()}")
