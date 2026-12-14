"""Download source catalogs and build a dated, reproducible SURF input list."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
HALO = "https://cdaw.gsfc.nasa.gov/CME_list/HALO/halo.html"
DONKI = "https://ccmc.gsfc.nasa.gov/DONKI-API/get/CMEAnalysis"


class HaloTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        if tag == "td" and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data.strip())

    def handle_endtag(self, tag):
        if tag == "td" and self.cell is not None:
            self.row.append(" ".join(filter(None, self.cell)))
            self.cell = None
        if tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = self.cell = None


def fetch(url, cache):
    if not cache.exists():
        for attempt in range(3):
            try:
                with urlopen(url, timeout=45) as handle:
                    data = handle.read()
                cache.write_bytes(data)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2**attempt)
    return cache.read_bytes()


def utc(text):
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return dt.replace(tzinfo=dt.tzinfo or timezone.utc).astimezone(timezone.utc)


def iso(dt):
    return dt.isoformat(timespec="seconds").replace("+00:00", "Z")


def halo_catalog(cache):
    table = HaloTable()
    table.feed(fetch(HALO, cache / "halo.html").decode("utf-8", errors="replace"))
    for row in table.rows:
        if len(row) < 7 or not re.fullmatch(r"\d{4}/\d{2}/\d{2}", row[0]):
            continue
        location = re.fullmatch(r"([NS])(\d{1,2})([EW])(\d{1,3})b?", row[6], re.I)
        speed = re.match(r"^\d+", row[3])
        if not location or not speed:
            continue
        lat_sign, lat, lon_sign, lon = location.groups()
        lat = int(lat) * (1 if lat_sign.upper() == "N" else -1)
        lon = int(lon) * (1 if lon_sign.upper() == "W" else -1)
        speed = int(speed[0])
        if not (400 <= speed <= 3500 and abs(lat) < 45 and abs(lon) <= 180):
            continue
        first = utc(row[0].replace("/", "-") + "T" + row[1])
        # The catalog lists the first C2 sighting, not the 21.5 Rs crossing.
        boundary = first + timedelta(seconds=19*695700/speed)
        yield dict(first=iso(first), injection=iso(boundary), speed=speed, lat=lat, lon=lon,
                   half=45, source=HALO, method="LASCO halo estimate")


def donki_window(args):
    start, stop, cache = args
    query = urlencode(dict(startDate=start, endDate=stop, mostAccurateOnly="true", catalog="ALL"))
    raw = json.loads(fetch(f"{DONKI}?{query}", cache / f"donki-{start}-{stop}.json"))
    best = {}
    for row in raw:
        try:
            key = row["associatedCMEID"]
            first = utc(key.split("-CME-")[0])
            boundary = utc(row["time21_5"])
            lat, lon, half, speed = (float(row[k]) for k in ("latitude", "longitude", "halfAngle", "speed"))
        except (TypeError, KeyError, ValueError):
            continue
        if not (0 <= (boundary-first).total_seconds() <= 2*86400 and 350 <= speed <= 3500
                and 8 <= half <= 85 and abs(lat) < half and abs(lon) <= 180):
            continue
        chosen = dict(first=iso(first), injection=iso(boundary), speed=speed, lat=lat, lon=lon,
                      half=half, source=row.get("link") or DONKI, method="DONKI cone fit")
        rank = (row.get("type") == "LE", row.get("catalog") == "M2M_CATALOG")
        if key not in best or rank > best[key][0]:
            best[key] = rank, chosen
    return [record for _, record in best.values()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--end", type=date.fromisoformat, required=True)
    args = parser.parse_args()
    cache = ROOT / ".cache" / "cme-catalog"
    cache.mkdir(parents=True, exist_ok=True)
    windows = []
    first = date(2010, 1, 1)
    while first <= args.end:
        last = min(args.end, first + timedelta(days=58))
        windows.append((first, last, cache))
        first = last + timedelta(days=1)
    halo = list(halo_catalog(cache))
    with ThreadPoolExecutor(max_workers=6) as pool:
        windows_results = pool.map(donki_window, windows)
        cone = [record for window in windows_results for record in window]
    # Prefer cone fits to a coincident halo identified by time and direction.
    matched = {(r["first"], r["lon"], r["lat"]) for r in cone}
    cone = [next(r for r in cone if (r["first"], r["lon"], r["lat"]) == key) for key in sorted(matched)]
    cone_by_date = {}
    for row in cone:
        cone_by_date.setdefault(row["first"][:10], []).append(row)
    estimates = [r for r in halo if not any(abs((utc(c["first"])-utc(r["first"])).total_seconds()) < 3600
                 and abs((c["lon"]-r["lon"]+180)%360-180) < 40 and abs(c["lat"]-r["lat"]) < 30
                 for c in cone_by_date.get(r["first"][:10], []))]
    events = sorted((r for r in estimates+cone if "2000-01-01" <= r["first"][:10] <= args.end.isoformat()),
                    key=lambda r: r["first"])
    assert events and events[0]["first"].startswith("2000-")
    (cache / "events.json").write_text(json.dumps(events, separators=(",", ":")), encoding="utf-8")
    print(f"{len(events)} usable eruptions; {events[0]['first']} to {events[-1]['first']}", flush=True)
    print(f"Usable cone fits: {sum(e['method'] == 'DONKI cone fit' for e in events)}", flush=True)


if __name__ == "__main__":
    main()
