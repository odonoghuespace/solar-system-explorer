"""Convert the NASA SVS 4K celestial star map to the viewer's J2000 sky."""

import argparse
import json
import os
from pathlib import Path

os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")

import cv2
import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="NASA SVS starmap_2020_4k.exr")
    parser.add_argument("--output", type=Path, default=ROOT / "assets/milky-way.webp")
    args = parser.parse_args()
    source = cv2.imread(str(args.source), cv2.IMREAD_COLOR | cv2.IMREAD_ANYDEPTH)
    if source is None:
        parser.error(f"Cannot read {args.source}")
    source = cv2.cvtColor(source, cv2.COLOR_BGR2RGB)
    matrix = np.array(json.loads((ROOT / "data/catalog.json").read_text())["matrix"])
    height, width = source.shape[:2]
    lon = ((np.arange(width) + .5) / width - .5) * (2 * np.pi)
    lat = (.5 - (np.arange(height) + .5) / height) * np.pi
    cos_lat = np.cos(lat)[:, None]

    # Three.js equirectangular longitude increases from +X toward +Z.
    # Convert world directions to ecliptic (+X, -Z, +Y) then equatorial.
    eq = np.stack(
        (cos_lat * np.cos(lon), -cos_lat * np.sin(lon),
         np.broadcast_to(np.sin(lat)[:, None], (height, width))),
        axis=-1,
    ) @ matrix
    ra = np.arctan2(eq[..., 1], eq[..., 0])
    dec = np.arcsin(np.clip(eq[..., 2], -1, 1))
    # In the NASA map, right ascension increases to the left.
    u = ((.5 - ra / (2 * np.pi)) * width - .5).astype("float32")
    v = np.clip((.5 - dec / np.pi) * height - .5, 0, height - 1).astype("float32")
    sky = cv2.remap(source, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    linear = np.clip(sky * .62, 0, 1)
    srgb = np.where(linear <= .0031308, linear * 12.92, 1.055 * linear**(1 / 2.4) - .055)
    image = Image.fromarray(np.rint(srgb * 250 + 5).astype("uint8"))
    image.save(args.output, quality=88, method=6)


if __name__ == "__main__":
    main()
