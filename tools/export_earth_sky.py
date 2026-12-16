"""Package Earth and constellation assets from the sources in SOURCES.md."""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Directory containing the four source files")
    args = parser.parse_args()
    maps = ROOT / "assets/maps"
    night = np.asarray(Image.open(args.source / "earth-night.jpg").convert("RGB"), dtype="float32")
    # Extract the warm city lights rather than making the blue base map emissive.
    lights = np.clip((night[..., 0] - .52*night[..., 2] - 7) / 195, 0, 1)
    Image.fromarray(np.rint(255*lights**1.45).astype("uint8")).save(
        maps / "earth-lights.webp", quality=91, method=6)
    Image.open(args.source / "earth-clouds.jpg").convert("L").save(
        maps / "earth-clouds.webp", quality=87, method=6)

    def features(name):
        return json.loads((args.source / name).read_text(encoding="utf-8"))["features"]

    names = [[f["properties"]["name"], *f["geometry"]["coordinates"]]
             for f in features("constellations.json")]
    lines = [line for f in features("constellations.lines.json")
             for line in f["geometry"]["coordinates"]]
    (ROOT / "data/constellations.json").write_text(
        json.dumps(dict(names=names, lines=lines), separators=(",", ":")) + "\n",
        encoding="ascii")


if __name__ == "__main__":
    main()
