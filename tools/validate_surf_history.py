"""Check archive tracks, density integrity, and interpolation against withheld frames."""

import gzip
import json
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[1] / "data"


def verify_archive():
    root = ROOT / "surf-continuous"
    prefix = "wide" if (root / "wide.json").exists() else "fine"
    m = json.loads((root / f"{prefix}.json").read_text())
    events = json.loads(gzip.decompress((root / f"{prefix}-events.json.gz").read_bytes()))
    assert len(events) == m["catalogEntries"] == m["tracked"]
    assert m["r"][-1] >= m["targetAU"] >= m["maxNeptuneAU"]*1.1
    assert m["first"].startswith("2000-01-01") and m["launchEnd"].startswith("2027-01-01")
    assert m["last"].startswith("2027-")
    total = cursor = 0
    nr, nl = len(m["r"]), len(m["lon"])
    ntl = len(m["trackLon"])
    assert nl == 48 and ntl == (288 if prefix == "wide" else 192)
    packed = prefix == "wide"
    assert m["format"] == ("delta-log-u8-density-tracks-v3" if packed else "delta-log-u8-density-tracks-v2")
    max_dist = np.zeros(len(events))
    visible = np.zeros(len(events),dtype=int)
    max_simultaneous = 0
    for part in m["chunks"]:
        data = (root / part["file"]).read_bytes()
        decoded = gzip.decompress(data)
        assert cursor == part["start"]
        stride = part["count"]*nr*nl
        speed = np.frombuffer(decoded[:stride], np.uint8).reshape(-1,nr,nl)
        speed = 10**(m["speedLogZero"]+m["speedLogStep"]*np.cumsum(speed,axis=1,dtype=np.uint8))
        assert np.isfinite(speed).all() and speed.min() > 0 and speed.max() < 5000
        codes = np.frombuffer(decoded[stride:2*stride],np.uint8).reshape(-1,nr,nl)
        density = 10**(m["densityLogZero"]+m["densityLogStep"]*np.cumsum(codes,axis=1,dtype=np.uint8))
        assert np.isfinite(density).all() and np.all(density > 0)
        assert np.mean(density[:,0,:]) > 1000*np.mean(density[:,-1,:])
        data_start = 2*stride
        tracks = np.frombuffer(decoded[data_start:],"<u2")
        p = 0
        if packed:
            sizes = tracks[:part["count"]]
            n = int(sizes.sum())
            raw = np.frombuffer(decoded[data_start+2*len(sizes):],np.uint8)
            rows_all = np.ascontiguousarray(raw.reshape(8,n).T).view("<u2").reshape(-1,4)
            last = np.zeros((len(events),ntl,2),dtype=np.uint16)
        for i in range(part["count"]):
            if packed:
                n = int(sizes[i])
                rows = rows_all[p:p+n].copy()
                ids, rays = rows[:,:2].T
                rows[:,2:] += last[ids,rays]
                last[ids,rays] = rows[:,2:]
                p += n
            else:
                n = int(tracks[p])
                rows = tracks[p+1:p+1+n*4].reshape(-1,4)
                p += 1+n*4
            ids, rays, front, rear = rows.T
            assert np.all(ids < len(events)) and np.all(rays < len(m["trackLon"]))
            assert np.all((front >= rear) | (rear == 65535))
            np.maximum.at(max_dist,ids,front*m["trackStepAU"])
            ids = np.unique(ids)
            visible[ids] += 1
            max_simultaneous = max(max_simultaneous,len(ids))
        assert p == (len(rows_all) if packed else len(tracks))
        cursor += part["count"]
        total += len(data)
    assert cursor == m["count"]
    assert np.all(visible > 0) and np.all(max_dist >= m["targetAU"]-m["trackStepAU"]), (
        int(np.count_nonzero(visible == 0)),int(np.count_nonzero(max_dist < m["targetAU"]-m["trackStepAU"])))
    assert all(0 <= e["crossingFrame"] < cursor for e in events)
    return f"{cursor} frames, {len(events)} outer crossings, {max_simultaneous} simultaneous tracks, {total/1e6:.2f} MB"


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
