"""Compare web archive sizes using the existing 32 AU SURF frames."""

import gzip
import json
from pathlib import Path

import numpy as np


def compressed(data):
    return len(gzip.compress(data, compresslevel=6, mtime=0))


def delta(values, axis):
    return np.diff(values, axis=axis, prepend=np.zeros_like(values.take([0], axis=axis)))


def split_bytes(values):
    return np.ascontiguousarray(values).view(np.uint8).reshape(-1, values.itemsize).T.tobytes()


def benchmark(data):
    meta = json.loads((data / "surf-cme-20130411-outer.json").read_text())
    nr, nl = len(meta["r"]), len(meta["lon"])
    fields = np.dtype([("speed", "<u2", (nr, nl)), ("density", "<u2", (nr, nl)),
                       ("tracer", "<f4", (2, nl))])
    parts = [data / chunk["file"] for chunk in meta["chunks"]]
    frames = np.concatenate([np.frombuffer(gzip.decompress(path.read_bytes()), fields) for path in parts])
    speed = frames["speed"].astype(np.int32)
    density = frames["density"].astype(np.int32)
    # Round to 4 km/s and .035 dex without clipping this demonstration run.
    speed8 = np.rint((speed-200)/4).astype(np.int32)
    density8 = np.rint(density*meta["densityLogStep"]/.035).astype(np.int32)
    for field in (speed8, density8):
        assert field.min() >= 0 and field.max() <= 255
    span = meta["days"][-1] - meta["days"][0]
    sizes = {"Current gzip blocks": sum(path.stat().st_size for path in parts)}
    for name, row_step, time_step, packed8 in (
        ("Lossless radial delta + byte shuffle", 1, 1, False),
        ("8-bit display fields, same grid and cadence", 1, 1, True),
        ("8-bit fields, half radial samples", 2, 1, True),
        ("8-bit fields, half radial samples and cadence", 2, 2, True),
    ):
        a, b = (speed8, density8) if packed8 else (speed, density)
        raw_a, raw_b = a[::time_step, ::row_step], b[::time_step, ::row_step]
        tracer = frames["tracer"][::time_step]
        dtype = np.uint8 if packed8 else np.dtype("<u2")
        sizes[name] = 0
        for i in range(0, len(tracer), 16):
            block = slice(i, i+16)
            sizes[name] += compressed(b"".join(
                [split_bytes(delta(raw_a[block], 1).astype(dtype)),
                 split_bytes(delta(raw_b[block], 1).astype(dtype)), tracer[block].tobytes()]))
    for name, size in sizes.items():
        print(f"{name}: {size/1e6:.1f} MB measured; {size*365/span/1e6:.1f} MB/year estimated")


if __name__ == "__main__":
    benchmark(Path(__file__).resolve().parents[1] / "data")
