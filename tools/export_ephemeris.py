"""Export compact date-addressable position tables and IAU rotation models."""

import argparse
from pathlib import Path
import json

import numpy as np
from scipy.fft import dct
import spiceypy as spice
from spiceypy.utils.exceptions import SpiceyError

ROOT = Path(__file__).resolve().parents[1]
DAY = 86400
AU_KM = 149597870.7
DEGREE = 15
# id, name, parent, approximate orbital period (days), map name, display color
CATALOG = (
    (10, "Sun", None, 0, "sun", "#ffd177"),
    (199, "Mercury", 10, 87.969, "mercury", "#b4a79e"),
    (299, "Venus", 10, 224.701, "venus", "#fbc475"),
    (399, "Earth", 10, 365.256, "earth", "#5ccbed"),
    (499, "Mars", 10, 686.980, "mars", "#ef8a68"),
    (599, "Jupiter", 10, 4332.589, "jupiter", "#e4ac84"),
    (699, "Saturn", 10, 10759.22, "saturn", "#ead399"),
    (799, "Uranus", 10, 30685.4, "uranus", "#8bdddc"),
    (899, "Neptune", 10, 60189, "neptune", "#829fff"),
    (999, "Pluto", 10, 90560, "pluto", "#ccb39a"),
    (301, "Moon", 399, 27.32166, "moon", "#d8dae4"),
    (401, "Phobos", 499, .31891, "phobos", "#ae9586"),
    (402, "Deimos", 499, 1.26244, "deimos", "#b0a393"),
    (501, "Io", 599, 1.76914, "io", "#e4d581"),
    (502, "Europa", 599, 3.55118, "europa", "#daceb2"),
    (503, "Ganymede", 599, 7.15455, "ganymede", "#aea59c"),
    (504, "Callisto", 599, 16.689, "callisto", "#a99b89"),
    (601, "Mimas", 699, .94242, "mimas", "#c6ccd2"),
    (602, "Enceladus", 699, 1.37022, "enceladus", "#dce7ed"),
    (603, "Tethys", 699, 1.88780, "tethys", "#d4cfc3"),
    (604, "Dione", 699, 2.73692, "dione", "#d2cab7"),
    (605, "Rhea", 699, 4.51821, "rhea", "#d9d2ce"),
    (606, "Titan", 699, 15.9454, "titan", "#ecb66f"),
    (607, "Hyperion", 699, 21.2766, "hyperion", "#aa9685"),
    (608, "Iapetus", 699, 79.3215, "iapetus", "#ac9d8d"),
    (701, "Ariel", 799, 2.52038, "ariel", "#c0c3c8"),
    (702, "Umbriel", 799, 4.14418, "umbriel", "#9b9fa6"),
    (703, "Titania", 799, 8.70587, "titania", "#b9bbb9"),
    (704, "Oberon", 799, 13.4632, "oberon", "#a7a3a1"),
    (705, "Miranda", 799, 1.41348, "miranda", "#bbc4ca"),
    (801, "Triton", 899, 5.87685, "triton", "#c9c8e5"),
)
SOURCES = {399: "DE440s", 499: "MAR099", 599: "JUP365",
           699: "SAT441", 799: "URA182", 899: "NEP097"}
# Maximum segment duration for heliocentric barycentre trajectories.
PLANET_STEP = {199: 18, 299: 40, 399: 32, 499: 55, 599: 95,
               699: 125, 799: 125, 899: 125, 999: 12}
# Max durations for center vs. barycentre; below the fastest important motion.
CENTER_STEP = {499: 3, 599: .9, 699: 1, 799: 2, 899: 3}


def pool(name, default=()):
    try:
        return spice.gdpool(name, 0, 1024).tolist()
    except SpiceyError:
        return list(default)


def orientation(body):
    prefix = f"BODY{body}"
    coefficients = {key: pool(f"{prefix}_{name}") for key, name in
                    (("ra", "POLE_RA"), ("dec", "POLE_DEC"), ("pm", "PM"),
                     ("raTerms", "NUT_PREC_RA"), ("decTerms", "NUT_PREC_DEC"),
                     ("pmTerms", "NUT_PREC_PM"))}
    if coefficients["pm"]:
        system = f"BODY{body // 100}"
        coefficients["phase"] = pool(f"{system}_NUT_PREC_ANGLES")
        coefficients["phaseDegree"] = int(pool(f"{system}_MAX_PHASE_DEGREE", [1])[0])
        return coefficients
    return None


def fit_positions(target, observer, start, end, step_days, dtype):
    # Fit in kilometres before storing Float32. Positions and validation use
    # geometric (aberration-free) vectors in the same ECLIPJ2000 frame.
    count = int(np.ceil((end - start) / (step_days * DAY)))
    step = (end - start) / count
    nodes = np.cos(np.pi * (np.arange(DEGREE + 1) + .5) / (DEGREE + 1))
    rows = []
    for first in range(0, count, 2048):
        mids = start + (np.arange(first, min(first + 2048, count)) + .5) * step
        epochs = mids[:, None] + step / 2 * nodes[None, :]
        positions = np.asarray(spice.spkpos(
            str(target), epochs.ravel(), "ECLIPJ2000", "NONE", str(observer))[0])
        coefficients = dct(positions.reshape(-1, DEGREE+1, 3), type=2, axis=1) / (DEGREE+1)
        coefficients[:, 0, :] *= .5
        rows.append(coefficients)
    coefficients = np.concatenate(rows).astype(dtype)
    # Use independent, off-node times to check the archived coefficients.
    rng = np.random.default_rng(123 + target)
    samples = np.linspace(0, count - 1, min(count, 401), dtype=int)
    z = rng.uniform(-1, 1, samples.size)
    truth, _ = spice.spkpos(str(target), start + (samples + (1+z)/2) * step,
                           "ECLIPJ2000", "NONE", str(observer))
    approx = np.array([np.polynomial.chebyshev.chebval(z1, coefficients[i])
                       for i, z1 in zip(samples, z)])
    error = np.max(np.linalg.norm(approx - truth, axis=1))
    return coefficients, step, float(error)


def add_series(file, index, key, target, observer, start, end, step, tolerance, dtype="<f4"):
    values, span, error = fit_positions(target, observer, start, end, step, dtype)
    for _ in range(4):
        if error <= tolerance:
            break
        step /= 2
        values, span, error = fit_positions(target, observer, start, end, step, dtype)
    if error > tolerance:
        raise ValueError(f"{key}: position error {error:.4g} km exceeds {tolerance:g} km")
    index[str(key)] = dict(offset=file.tell() // values.dtype.itemsize, start=start, step=span,
                           count=len(values), degree=DEGREE, checkMaxErrorKm=round(error, 6))
    file.write(values.tobytes())
    return error


def save_index(path, data):
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="ascii")


def body_record(body, name, parent, period, image, color):
    radii = pool(f"BODY{body}_RADII")
    rotation = orientation(body)
    if not radii or (rotation is None and body != 607):
        raise ValueError(f"PCK radii or orientation missing for {name}")
    maps = ROOT / "assets/maps"
    return dict(id=body, name=name, parent=parent, period=period, radii=radii,
                texture=f"{image}.jpg" if body != 10 and (maps / f"{image}.jpg").is_file() else None,
                color=color, orientation=rotation,
                source="PLU060 / DE440s" if body == 999 else SOURCES.get(parent, SOURCES.get(body, "DE440s")))


def export_pluto(data):
    catalog = json.loads((data/"catalog.json").read_text())
    catalog["bodies"] = [b for b in catalog["bodies"] if b["id"] != 999]
    index = json.loads((data/"planets.json").read_text())
    binary = data/"planets.bin"
    start, end = spice.str2et("1850 JAN 2 TDB"), spice.str2et("2149 DEC 29 TDB")
    if "999" in index:
        # The Pluto-only export always appends the series to the existing pack.
        assert max(index.values(),key=lambda s:s["offset"]) is index["999"]
        cut = index["999"]["offset"]*8
    else:
        cut = binary.stat().st_size
    values, step, error = fit_positions(999,10,start,end,PLANET_STEP[999],"<f8")
    if error > 30:
        raise ValueError(f"Pluto ephemeris check failed ({error:.3f} km)")
    with binary.open("r+b") as f:
        f.seek(cut)
        f.write(values.tobytes())
        f.truncate()
    index["999"] = dict(offset=cut//8,start=start,step=step,count=len(values),degree=DEGREE,
                        checkMaxErrorKm=round(error,6))
    pluto = body_record(*next(row for row in CATALOG if row[0]==999))
    catalog["bodies"].insert(next(i for i,b in enumerate(catalog["bodies"]) if b["id"]==899)+1,pluto)
    save_index(data/"planets.json",index)
    save_index(data/"catalog.json",catalog)
    print(f"Pluto: validated centre positions, max {error:.3g} km error")


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--kernels", type=Path, required=True, help="Directory with DE440s, PCK and LSK")
    ap.add_argument("--satellites", type=Path, default=ROOT / ".cache")
    ap.add_argument("--system", type=int, action="append", help="Export only these moon systems")
    ap.add_argument("--catalog-only", action="store_true")
    ap.add_argument("--planets-only", action="store_true")
    ap.add_argument("--pluto-only", action="store_true")
    args = ap.parse_args()
    paths = [*sorted(args.kernels.rglob("*.tls")), *sorted(args.kernels.rglob("*.tpc")),
             *([] if args.pluto_only else [args.satellites / file for file in
               ("mar099.bsp", "jup365.bsp", "sat441.bsp", "ura182.bsp", "nep097.bsp")]),
             *sorted(args.kernels.rglob("de440s.bsp")), args.satellites/"plu060.bsp"]
    for path in paths:
        spice.furnsh(str(path))
    if args.pluto_only:
        export_pluto(ROOT/"data")
        return
    start = spice.str2et("1900 JAN 1 TDB") - 180
    end = spice.str2et("2101 JAN 1 TDB") + 180
    # Ecliptic-of-J2000 basis for the renderer's orientation model.
    eq_to_ecl = spice.pxform("J2000", "ECLIPJ2000", 0).tolist()
    data = ROOT / "data"
    catalog = [body_record(*row) for row in CATALOG]
    save_index(data / "catalog.json", dict(
        first=start, last=end, matrix=eq_to_ecl, bodies=catalog, auKm=AU_KM,
        leap=[pool("DELTET/DELTA_AT")[i:i+2] for i in range(0, len(pool("DELTET/DELTA_AT")), 2)]))
    if args.catalog_only:
        return
    if not args.system:
        index = {}
        with (data / "planets.bin").open("wb") as file:
            for body, period in PLANET_STEP.items():
                target = body // 100 if 499 <= body <= 899 else body
                error = add_series(file, index, body, target, 10,
                                   spice.str2et("1850 JAN 2 TDB"), spice.str2et("2149 DEC 29 TDB"),
                                   period, 30, "<f8")
                print(f"{body}: planet check max {error:.3g} km", flush=True)
        save_index(data / "planets.json", index)
    if args.planets_only:
        return
    # Five-year slices keep moon downloads small. An extra period at each side
    # makes the current (past-centred) orbital path available at slice edges.
    for parent, source in SOURCES.items():
        if args.system and parent not in args.system:
            continue
        moons = [entry for entry in catalog if entry["parent"] == parent]
        pad = max(body["period"] for body in moons) * DAY
        worst = {}
        for year in range(1900, 2101, 5):
            a = max(start, spice.str2et(f"{year} JAN 1 TDB") - pad)
            b = min(end, spice.str2et(f"{year+5} JAN 1 TDB") + pad)
            index = {}
            name = f"{parent}-{year}"
            with (data / f"{name}.bin").open("wb") as file:
                for body in moons:
                    code, p = body["id"], body["period"]
                    step = p * (.4 if code in (504, 607) else .2 if code == 608 else .8)
                    error = add_series(file, index, code, code, parent, a, b,
                                       step, min(8, max(.08, max(body["radii"])*.002)))
                    worst[code] = max(worst.get(code, 0.), error)
                step = CENTER_STEP.get(parent)
                if step:
                    add_series(file, index, "center", parent, parent//100, a, b, step, .03)
            save_index(data / f"{name}.json", index)
        print(f"{source}: largest checked km errors by ID: {worst}", flush=True)


if __name__ == "__main__":
    main()
