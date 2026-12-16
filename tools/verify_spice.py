"""Independently compare archived positions and orientations against CSPICE."""

import argparse
from pathlib import Path
import json

import numpy as np
import spiceypy as spice

from export_ephemeris import ROOT


def attitude(model, et, ecl):
    poly = np.polynomial.polynomial.polyval
    t = et / 86400 / 36525
    d = et / 86400
    degree = model["phaseDegree"]
    phase = np.deg2rad([poly(t, model["phase"][i:i+degree+1]) for i in
                        range(0, len(model["phase"]), degree+1)])
    angles = []
    for axis, term, fn, epoch in (("ra", "raTerms", np.sin, t),
                                  ("dec", "decTerms", np.cos, t),
                                  ("pm", "pmTerms", np.sin, d)):
        weights = model[term]
        angles.append(np.deg2rad(poly(epoch, model[axis])+np.dot(weights, fn(phase[:len(weights)]))))
    ra, dec, pm = angles
    z = np.array([np.cos(dec)*np.cos(ra),np.cos(dec)*np.sin(ra),np.sin(dec)])
    n = np.array([-np.sin(ra),np.cos(ra),0])
    y = np.cross(z,n)
    return ecl @ np.array([n*np.cos(pm)+y*np.sin(pm), -n*np.sin(pm)+y*np.cos(pm),z]).T


def sample(data, series, et):
    t = (et-series["start"])/series["step"]
    ix = min(int(t),series["count"]-1)
    assert ix >= 0 and t <= series["count"], (series, et)
    first = series["offset"] + ix*(series["degree"]+1)*3
    count = 3*(series["degree"]+1)
    return np.polynomial.chebyshev.chebval(2*(t-ix)-1,data[first:first+count].reshape(-1,3))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kernels", type=Path, required=True)
    parser.add_argument("--satellites", type=Path, default=ROOT/".cache")
    args = parser.parse_args()
    for f in sorted(args.kernels.rglob("*.tls")) + sorted(args.kernels.rglob("*.tpc")):
        spice.furnsh(str(f))
    for name in ("mar099.bsp","jup365.bsp","sat441.bsp","ura182.bsp","nep097.bsp"):
        spice.furnsh(str(args.satellites/name))
    spice.furnsh(str(next(args.kernels.rglob("de440s.bsp"))))
    spice.furnsh(str(args.satellites/"plu060.bsp"))
    data_dir = ROOT/"data"
    catalog = json.loads((data_dir/"catalog.json").read_text())
    matrix = np.asarray(catalog["matrix"])
    max_moon = max_planet = max_rotation = 0
    epochs = ("1900 JAN 1 00:00:00 UTC", "1929 FEB 2 00:05:10 UTC",
              "2000 JAN 1 12:00:00 UTC", "2026 DEC 14 12:00:00 UTC",
              "2067 OCT 22 18:58:00 UTC", "2100 DEC 31 23:59:59 UTC")
    for body in catalog["bodies"]:
        id, parent = body["id"], body["parent"]
        for s in epochs:
            et = spice.str2et(s)
            if body["orientation"]:
                frame = spice.cidfrm(id)[1]
                real = spice.pxform(frame, "ECLIPJ2000",et)
                found = attitude(body["orientation"],et,matrix)
                max_rotation = max(max_rotation,float(np.max(np.abs(found-real))))
            if not parent:
                continue
            moon = parent != 10
            pack = f"{parent}-{int(s[:4])//5*5}" if moon else "planets"
            index = json.loads((data_dir/f"{pack}.json").read_text())
            data = np.fromfile(data_dir/f"{pack}.bin",dtype="<f4" if moon else "<f8")
            code = id//100 if not moon and 499 <= id <= 899 else id
            actual = spice.spkpos(str(code),et,"ECLIPJ2000","NONE",str(parent))[0]
            estimate = sample(data,index[str(id)],et)
            error = np.linalg.norm(actual-estimate)
            if moon:
                max_moon = max(max_moon, error)
            else:
                max_planet = max(max_planet, error)
    assert max_rotation < 2e-7, max_rotation
    assert max_moon < 4, max_moon
    assert max_planet < 40, max_planet
    print(f"All catalog dates covered; largest checked error: moon {max_moon:.3f} km, "
          f"planet {max_planet:.3f} km, body-fixed rotation matrix {max_rotation:.3g}.")


if __name__ == "__main__":
    main()
