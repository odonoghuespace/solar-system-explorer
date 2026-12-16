"""Pack measured terrain into little-endian 16-bit radial grids for the viewer.

Source files and their credits are listed in SOURCES.md. Requires NumPy,
SciPy, tifffile and SpiceyPy. The output grid uses east longitude.
"""

import argparse
import gzip
import json
from pathlib import Path
import struct

import numpy as np
from scipy.ndimage import map_coordinates
from scipy.spatial import ConvexHull, cKDTree
import spiceypy as spice
import tifffile


ROOT = Path(__file__).resolve().parents[1]
# id, input type, output width, credit and source filename
SOURCES = {
    301: ("moon", 4096, "LRO LOLA", "moon.tif"),
    499: ("mars", 4096, "MGS MOLA", "mars-radius.img"),
    401: ("dsk", 1024, "Mars Express HRSC / Viking", "phobos.bds"),
    402: ("cmod", 512, "Ernst et al. (2023) SPC", "deimos.cmod"),
    601: ("cmod", 512, "Gaskell Cassini / Voyager", "mimas.cmod"),
    602: ("enceladus", 2048, "Cassini DEM (Schenk & McKinnon)", "enceladus.tif"),
    607: ("cmod", 512, "Thomas et al. Cassini", "hyperion.cmod"),
}


def direction_grid(width):
    lon, lat = np.meshgrid((np.arange(width) + .5) * (2*np.pi/width) - np.pi,
                           np.pi/2 - (np.arange(width//2) + .5) * (2*np.pi/width))
    return np.stack((np.cos(lat)*np.cos(lon), np.cos(lat)*np.sin(lon), np.sin(lat)), axis=-1)


def resize(data, width, x0=-180., y0=90., dx=None, dy=None):
    # Resample pixel centres, with cyclic longitude and clipped pole rows.
    ny, nx = data.shape
    dx = dx or 360./nx
    dy = dy or 180./ny
    lon = (np.arange(width)+.5)*360/width-180
    lat = 90-(np.arange(width//2)+.5)*360/width
    yy, xx = np.meshgrid(np.clip((y0-lat)/dy-.5,0,ny-1),
                         ((lon-x0) % 360)/dx-.5, indexing="ij")
    wrap = round(360/dx)
    padded = np.pad(data[:,:wrap], ((0,0),(1,1)), mode="wrap")
    return map_coordinates(padded, [yy,xx+1], order=1, mode="nearest")


def cmod_table(path, width):
    blob = path.read_bytes()
    # Checked against the position/normal/UV declarations of these three models.
    if blob[:16] != b"#celmodel_binary" or blob[38:54] != bytes.fromhex(
            "f303000002000300020005000100f403"):
        raise ValueError(f"Unexpected Celestia vertex layout in {path}")
    count, = struct.unpack_from("<I", blob, 56)
    xyz = np.unique(np.frombuffer(blob,"<f4",count=count*8,offset=60)
                    .reshape(count,8)[:,:3], axis=0)
    # Celestia's local axes are -prime, north, east.
    xyz = xyz[:,[0,2,1]] * [-1,1,1]
    radii = np.linalg.norm(xyz,axis=1)
    unit = xyz / radii[:,None]
    hull = ConvexHull(unit)
    # The unit-sphere hull triangulates directions, not the topography.
    # Interpolate the actual radial samples within each angular triangle.
    directions = direction_grid(width).reshape(-1,3)
    faces = hull.simplices
    adjacent = [[] for _ in xyz]
    for i, face in enumerate(faces):
        for j in face:
            adjacent[j].append(i)
    count = max(map(len,adjacent))
    lookup = np.array([a + [a[0]]*(count-len(a)) for a in adjacent])
    closest = cKDTree(unit).query(directions)[1]
    inverses = np.linalg.inv(unit[faces].transpose(0,2,1))
    result = radii[closest].copy()
    remaining = np.arange(len(closest))
    for i in range(count):
        f = lookup[closest[remaining],i]
        weights = np.einsum("nij,nj->ni",inverses[f],directions[remaining])
        inside = (weights >= -1e-7).all(axis=1)
        if inside.any():
            weights, v = weights[inside], faces[f[inside]]
            result[remaining[inside]] = np.sum(weights*radii[v], axis=1)/weights.sum(axis=1)
        remaining = remaining[~inside]
        if not len(remaining):
            break
    if len(remaining) > .001*len(closest):
        raise ValueError(f"Too many uncovered directions in {path}: {len(remaining)}")
    return result.reshape(width//2,width)


def read_terrain(kind, path, width):
    if kind == "moon":
        return resize(tifffile.imread(path).astype(np.float32),width)*.0005+1727.4
    if kind == "mars":
        radius = np.fromfile(path,dtype=">i2").reshape(2880,5760).astype(np.float32)
        return resize(radius,width,x0=0)*.001+3396.
    if kind == "enceladus":
        height = tifffile.imread(path)
        height[height < -1000] = 0
        ppd = 200 / (256200*np.pi/180)
        depth = resize(height,width,x0=180-805000/(256200*np.pi/180),
                       y0=402600/(256200*np.pi/180),dx=ppd,dy=ppd)
        unit = direction_grid(width)
        return 1/np.linalg.norm(unit/[256.2,251.4,248.6],axis=-1)+depth
    if kind == "cmod":
        return cmod_table(path,width)
    unit = direction_grid(width).reshape(-1,3)
    spice.furnsh(str(path))
    try:
        xyz, found = spice.dskxv(False,"PHOBOS",[],0.,"IAU_PHOBOS",40*unit,-unit)
        if not found.all():
            raise ValueError("Phobos DSK did not cover the radial grid")
        return np.linalg.norm(xyz,axis=1).reshape(width//2,width)
    finally:
        spice.unload(str(path))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source",type=Path,help="Directory containing the named source files")
    args = p.parse_args()
    out = ROOT/"assets"/"terrain"
    out.mkdir(parents=True,exist_ok=True)
    for id,(kind,width,credit,name) in SOURCES.items():
        radius = read_terrain(kind,args.source/name,width)
        if not np.isfinite(radius).all() or np.min(radius) <= 0:
            raise ValueError(f"Invalid radius data for {id}")
        low, high = float(radius.min()),float(radius.max())
        quantized = np.rint((radius-low)*65535/(high-low)).astype("<u2")
        meta = json.dumps({"width":width,"height":width//2,"min":low,"max":high,
                           "source":credit}, separators=(",",":")).encode()
        delta = np.diff(quantized,axis=1,prepend=np.zeros_like(quantized[:,:1]))
        binary = (struct.pack("<I",4+len(meta))+meta+
                  delta.astype("u1").tobytes()+(delta >> 8).astype("u1").tobytes())
        path = out/f"{id}.bin.gz"
        path.write_bytes(gzip.compress(binary,compresslevel=7,mtime=0))
        print(id,radius.shape,f"{low:g}..{high:g} km",f"{path.stat().st_size/1e6:.3f} MB",flush=True)


if __name__ == "__main__":
    main()
