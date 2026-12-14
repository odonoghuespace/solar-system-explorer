"""Split the exported SURF frames into small gzip files for lazy browser loading."""

import gzip
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "data"
FRAMES_PER_FILE = 16


def pack(domain):
    stem = f"surf-cme-20130411-{domain}"
    json_path = ROOT / f"{stem}.json"
    run = json.loads(json_path.read_text(encoding="ascii"))
    record = 4 * len(run["r"]) * len(run["lon"]) + 8 * len(run["lon"])
    binary = ROOT / f"{stem}.bin"
    assert binary.stat().st_size == record * len(run["days"])
    files = []
    with binary.open("rb") as stream:
        for start in range(0, len(run["days"]), FRAMES_PER_FILE):
            count = min(FRAMES_PER_FILE, len(run["days"])-start)
            data = stream.read(record * count)
            name = f"{stem}-{start//FRAMES_PER_FILE:02}.bin.gz"
            compressed = gzip.compress(data, compresslevel=6, mtime=0)
            assert gzip.decompress(compressed) == data
            (ROOT / name).write_bytes(compressed)
            files.append(dict(file=name, start=start, count=count))
    run["chunks"] = files
    run["framesPerFile"] = FRAMES_PER_FILE
    json_path.write_text(json.dumps(run, indent=2)+"\n", encoding="ascii")
    mb = sum((ROOT/part["file"]).stat().st_size for part in files)/1e6
    print(f"{domain}: {len(files)} blocks, {mb:.1f} MB total")


if __name__ == "__main__":
    for name in ("inner", "outer"):
        pack(name)
