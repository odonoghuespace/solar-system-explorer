"""Package aligned 2024 SURF latitude outputs into one fetch per time block."""

import argparse
import gzip
import json
from pathlib import Path
import struct
import numpy as np


def read_plane(payload, part, meta, crossings):
    sizes = np.frombuffer(payload,dtype="<u2",count=part["count"])
    total = int(np.sum(sizes))
    body = memoryview(payload)[sizes.nbytes:]
    if len(body) != 8*total:
        raise ValueError(f"{part['file']}: invalid tracer block")
    rays, n = len(meta["trackLon"]), meta["catalogEntries"]
    events = set()
    previous = np.zeros((n,rays,2),dtype=np.uint16)
    raw = np.frombuffer(body,dtype=np.uint8).reshape(8,total).T.copy().view("<u2")
    if np.any(raw[:,0] >= n) or np.any(raw[:,1] >= rays):
        raise ValueError(f"{part['file']}: invalid event/ray")
    at = 0
    for size in sizes.tolist():
        i,j,front,back = raw[at:at+size].T
        at += size
        front = front + previous[i,j,0]
        back = back + previous[i,j,1]
        if np.any(front*meta["trackStepAU"] > meta["r"][-1]+.002) or np.any((back != 65535) & (back > front)):
            raise ValueError(f"{part['file']}: invalid tracer radii")
        previous[i,j,0],previous[i,j,1] = front,back
        raw[at-size:at,2] = front
        raw[at-size:at,3] = back
        events.update(np.unique(i))
        crossings.update(np.unique(i[front*meta["trackStepAU"] >= meta["targetAU"]]))
    return np.split(raw,np.cumsum(sizes)[:-1]),events


def encode_tracks(frames, meta):
    prev = np.zeros((meta["catalogEntries"],len(meta["trackLon"]),2),dtype=np.uint16)
    lengths = np.array([len(frame) for frame in frames],dtype="<u2")
    for frame in frames:
        i,j = frame[:,:2].T
        distances = frame[:,2:].copy()
        frame[:,2:] = distances-prev[i,j]
        prev[i,j] = distances
    body = np.concatenate(frames).astype("<u2",copy=False).view(np.uint8).reshape(-1,8).T
    return lengths.tobytes()+body.tobytes()


def pack(source, output, *, preview=False):
    if preview:
        # Local integration checks can render completed slices while the
        # full sweep is running. This output must not be published.
        paths = list(source.glob("lat*/detail.json"))
        if len(paths) < 2:
            raise ValueError("At least two completed latitude slices are needed")
        lats = sorted(float(path.parent.name[3:]) for path in paths)
        first = source/f"lat{lats[0]:.8g}"
        meta = json.loads((first/"detail.json").read_text())
        meta.update(domain="volume2024",latitudes=lats,first="2024-01-01T00:00:00Z")
        catalog = first/"detail-events.json.gz"
    else:
        meta = json.loads((source/"volume.json").read_text())
        catalog = source/"events.json.gz"
        if len(meta["latitudes"]) != 31 or len(meta["trackLon"]) != 576:
            raise ValueError("Production replay requires 31 latitudes and 576 longitude rays")
    lats = meta["latitudes"]
    if len(lats) < 2 or sorted(set(lats)) != lats:
        raise ValueError("Expected distinct south-to-north latitude slices")
    for lat in lats:
        m = json.loads((source/f"lat{lat:.8g}"/"detail.json").read_text())
        for key in ("format","r","lon","trackLon","sampleSeconds","firstSample",
                    "count","chunks","catalogEntries","orientationUtc"):
            if m[key] != meta[key]:
                raise ValueError(f"Latitude {lat}: mismatched {key}")
    destination = output/"blocks"
    destination.mkdir(parents=True,exist_ok=True)
    tracked,crossings = set(),set()
    frames_per_file = meta["framesPerFile"]//2
    chunks = []
    for part in meta["chunks"]:
        slices = []
        for lat in lats:
            payload = gzip.decompress((source/f"lat{lat:.8g}"/part["file"]).read_bytes())
            frames,events = read_plane(payload,part,meta,crossings)
            tracked.update(events)
            slices.append(frames)
        # Reset the delta predictor twice as often to keep seek downloads
        # and decoded memory small even with the higher angular resolution.
        for i in range(0,part["count"],frames_per_file):
            count = min(part["count"]-i,frames_per_file)
            payloads = [encode_tracks(frames[i:i+count],meta) for frames in slices]
            header = struct.pack(f"<{len(lats)}I",*(len(p) for p in payloads))
            file = f"detail-{len(chunks):03}.bin.gz"
            (destination/file).write_bytes(gzip.compress(header+b"".join(payloads),compresslevel=6,mtime=0))
            chunks.append(dict(file=file,start=part["start"]+i,count=count))
    (output/"events.json.gz").write_bytes(catalog.read_bytes())
    meta["planeFormat"] = meta["format"]
    meta["format"] = "surf-latitude-shells-v2"
    if not tracked or tracked != crossings:
        raise ValueError(f"{len(tracked-crossings)} traced CMEs did not reach the model target")
    for key in ("speedLogZero","speedLogStep","densityLogZero","densityLogStep"):
        meta.pop(key,None)
    meta["tracked"] = len(tracked)
    meta["targetCrossings"] = len(crossings)
    meta["preview"] = preview
    meta["framesPerFile"],meta["chunks"] = frames_per_file,chunks
    (output/"volume.json").write_text(json.dumps(meta,separators=(",",":"))+"\n",encoding="ascii")
    sizes = [(destination/part["file"]).stat().st_size for part in chunks]
    print(f"{len(lats)} latitudes; {len(crossings)} traced cones reached {meta['targetAU']} AU; "
          f"{len(chunks)} timeline blocks; {sum(sizes)/1e6:.2f} MB compressed "
          f"(largest block {max(sizes)/1e6:.2f} MB)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--preview",action="store_true",help="Local preview of only completed slices")
    args = parser.parse_args()
    pack(args.source,args.output,preview=args.preview)
