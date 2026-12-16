"""Convert a NASA SVS celestial star map to the viewer's J2000 sky."""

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
    parser.add_argument("source", type=Path, help="NASA SVS starmap_2020_8k.exr (or 4k)")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    source = cv2.imread(str(args.source), cv2.IMREAD_COLOR | cv2.IMREAD_ANYDEPTH)
    if source is None:
        parser.error(f"Cannot read {args.source}")
    matrix = np.array(json.loads((ROOT / "data/catalog.json").read_text())["matrix"])
    height, width = source.shape[:2]
    lon = ((np.arange(width) + .5) / width - .5) * (2 * np.pi)
    lat = (.5 - (np.arange(height) + .5) / height) * np.pi
    cos_lon, sin_lon = np.cos(lon), np.sin(lon)
    pixels = np.empty((height, width, 3), dtype="uint8")
    for start in range(0, height, 128):
        strip = lat[start:start + 128, None]
        cos_lat = np.cos(strip)
        # World longitude grows from +X toward +Z. Convert to ecliptic
        # (+X, -Z, +Y), then rotate into equatorial coordinates.
        eq = np.stack(
            (cos_lat * cos_lon, -cos_lat * sin_lon,
             np.broadcast_to(np.sin(strip), (len(strip), width))),
            axis=-1,
        ) @ matrix
        ra = np.arctan2(eq[..., 1], eq[..., 0])
        dec = np.arcsin(np.clip(eq[..., 2], -1, 1))
        # Right ascension increases to the left in the NASA map.
        u = ((.5 - ra / (2 * np.pi)) * width - .5).astype("float32")
        v = np.clip((.5 - dec / np.pi) * height - .5, 0, height - 1).astype("float32")
        sky = cv2.remap(source, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
        linear = np.clip(sky * .62, 0, 1)
        srgb = np.where(linear <= .0031308, linear * 12.92, 1.055 * linear**(1 / 2.4) - .055)
        pixels[start:start + len(strip)] = np.rint(srgb[..., ::-1] * 250 + 5)
    Image.fromarray(pixels).save(args.output, quality=88, method=6)


if __name__ == "__main__":
    main()
