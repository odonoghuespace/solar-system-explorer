"""Package aligned 2024 SURF latitude outputs into one fetch per time block."""

import argparse
import gzip
import json
from pathlib import Path
import struct


def inspect_plane(payload, part, meta):
    cells = len(meta["r"])*len(meta["lon"])
    head = 2*part["count"]*cells
    rows = struct.unpack_from(f"<{part['count']}H",payload,head)
    total = sum(rows)
    body = memoryview(payload)[head+2*len(rows):]
    if len(body) != 8*total:
        raise ValueError(f"{part['file']}: invalid tracer block")
    rays = len(meta["trackLon"])
    events = set()
    previous = {}
    for i in range(total):
        id,ray,front,back = (body[k*total+i] | body[(k+1)*total+i] << 8 for k in (0,2,4,6))
        if id >= meta["catalogEntries"] or ray >= rays:
            raise ValueError(f"{part['file']}: invalid event/ray")
        last_front,last_back = previous.get((id,ray),(0,0))
        front,back = (front+last_front)%65536,(back+last_back)%65536
        if front*meta["trackStepAU"] > meta["r"][-1]+.002 or (back != 65535 and back > front):
            raise ValueError(f"{part['file']}: invalid tracer radii")
        previous[id,ray] = front,back
        events.add(id)
    return events


def pack(source, output):
    meta = json.loads((source/"volume.json").read_text())
    lats = meta["latitudes"]
    if len(lats) < 2 or sorted(set(lats)) != lats:
        raise ValueError("Expected distinct south-to-north latitude slices")
    for lat in lats:
        m = json.loads((source/f"lat{lat}"/"detail.json").read_text())
        for key in ("format","r","lon","trackLon","sampleSeconds","firstSample",
                    "count","chunks","catalogEntries","orientationUtc"):
            if m[key] != meta[key]:
                raise ValueError(f"Latitude {lat}: mismatched {key}")
    destination = output/"blocks"
    destination.mkdir(parents=True,exist_ok=True)
    tracked = set()
    different_wind = False
    cells = len(meta["r"])*len(meta["lon"])
    for part in meta["chunks"]:
        payloads = [gzip.decompress((source/f"lat{lat}"/part["file"]).read_bytes()) for lat in lats]
        for payload in payloads:
            tracked.update(inspect_plane(payload,part,meta))
        different_wind |= payloads[0][:cells] != payloads[-1][:cells]
        header = struct.pack(f"<{len(lats)}I",*(len(p) for p in payloads))
        (destination/part["file"]).write_bytes(gzip.compress(header+b"".join(payloads),compresslevel=6,mtime=0))
    (output/"events.json.gz").write_bytes((source/"events.json.gz").read_bytes())
    meta["planeFormat"] = meta["format"]
    meta["format"] = "surf-latitude-volume-v1"
    if not different_wind or not tracked:
        raise ValueError("Expected wind variations by latitude and resolved CME traces")
    meta["tracked"] = len(tracked)
    (output/"volume.json").write_text(json.dumps(meta,separators=(",",":"))+"\n",encoding="ascii")
    size = sum(path.stat().st_size for path in destination.glob("*.bin.gz"))
    print(f"{len(lats)} latitudes; {len(tracked)} traced cones; "
          f"{len(meta['chunks'])} timeline blocks; {size/1e6:.2f} MB compressed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    pack(args.source,args.output)
