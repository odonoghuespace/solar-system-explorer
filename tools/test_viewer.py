"""Playwright checks against a local or deployed Solar System Explorer."""

import argparse
import base64
from datetime import datetime, timezone
import io
from pathlib import Path
from urllib.parse import urljoin

from PIL import Image, ImageChops, ImageStat
from playwright.sync_api import sync_playwright


def state(page):
    return page.evaluate("solarQA.state()")


def wait(page, expression):
    page.wait_for_function(expression, timeout=25000)


def body(s, id):
    return next(x for x in s["bodies"] if x["id"] == id)


def target(page, id):
    page.locator(f'#body-list [data-body="{id}"]').click()
    wait(page, f"solarQA.state().selected === {id} && " +
         f"solarQA.state().bodies.find(b => b.id === {id}).visible")


def canvas_pixels(page, minimum_colors=40):
    # Directly read the preserved QA framebuffer, not the HTML overlays.
    values = page.evaluate("""async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const canvas = document.querySelector('#scene canvas');
      const sample = document.createElement('canvas');
      sample.width=120; sample.height=90;
      const cx=sample.getContext('2d');
      cx.drawImage(canvas,0,0,120,90);
      return [...cx.getImageData(0,0,120,90).data];
    }""")
    colors = set(zip(values[0::4], values[1::4], values[2::4]))
    assert len(colors) >= minimum_colors, f"Blank or low-detail canvas: {len(colors)} RGB values"
    return bytes(values)


def capture(page, out, name):
    buffer = page.screenshot(path=str(out / (name+".png")))
    picture = Image.open(io.BytesIO(buffer))
    dev = ImageStat.Stat(picture.convert("RGB")).stddev
    assert max(dev) > 8, (name, dev)


def canvas_image(page):
    data = page.evaluate("""async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return document.querySelector('#scene canvas').toDataURL().split(',')[1];
    }""")
    return Image.open(io.BytesIO(base64.b64decode(data))).convert("L")


def check_sky_pixels(page):
    wait(page, "solarQA.state().skyReady")
    sky = state(page)
    assert sky["skyWidth"] == (8192 if sky["maxTextureSize"] >= 8192 else 4096)
    with_sky = canvas_image(page)
    page.evaluate("solarQA.setSky(false)")
    without_sky = canvas_image(page)
    page.evaluate("solarQA.setSky(true)")
    delta = ImageChops.difference(with_sky, without_sky)
    width, height = delta.size
    x, y = width // 2, height // 2
    assert not delta.crop((x-15, y-15, x+15, y+15)).getbbox(), "Sky painted over the body"
    changed = sum(delta.histogram()[8:])
    # The dimmer sky can be close to the blank background away from the galaxy.
    assert changed > width * height * .01, ("Milky Way not visible", changed)


def check_earth_and_constellations(page, out, prefix):
    wait(page, "solarQA.state().earthDetail && solarQA.state().skyReady")
    toggle = page.get_by_role("button", name="Constellations", exact=True)
    assert toggle.get_attribute("aria-pressed") == "false"
    utc = datetime.fromtimestamp(state(page)["time"]/1000,timezone.utc)
    for day in [True, False]:
        phase = "day" if day else "night"
        if not day:
            set_date(page,utc.date().isoformat(),"04:00")
        page.evaluate(f"solarQA.earthView({str(day).lower()})")
        detail = canvas_image(page)
        page.evaluate("solarQA.setEarthDetail(false)")
        plain = canvas_image(page)
        page.evaluate("solarQA.setEarthDetail(true)")
        x,y = (d//2 for d in detail.size)
        radius = int(min(detail.size)*.11)
        box = (x-radius,y-radius,x+radius,y+radius)
        brighter = ImageChops.subtract(detail.crop(box),plain.crop(box))
        assert sum(brighter.histogram()[7:]) > 20, (prefix,phase,"Missing Earth texture detail")
        capture(page,out,f"{prefix}-earth-{phase}")
    page.evaluate("solarQA.earthView(true)")
    before = canvas_image(page)
    toggle.click()
    wait(page,"solarQA.state().constellations")
    after = canvas_image(page)
    delta = ImageChops.difference(before,after)
    assert not delta.crop((x-15,y-15,x+15,y+15)).getbbox(), "Overlay painted over Earth"
    assert sum(delta.histogram()[6:]) > 50, "Missing constellation stars or labels"
    capture(page,out,f"{prefix}-constellations")
    toggle.click()
    wait(page,"!solarQA.state().constellations")
    restored = ImageChops.difference(before,canvas_image(page))
    assert sum(restored.histogram()[6:]) < sum(delta.histogram()[6:]) / 10
    set_date(page,utc.date().isoformat(),utc.strftime("%H:%M"))
    page.get_by_role("button",name="Recenter camera",exact=True).click()


def check_shadow_pixels(page, out, name, minimum):
    toggle = page.get_by_role("button", name="Shadows", exact=True)
    wait(page, "solarQA.state().shadowsOn")
    shaded = canvas_image(page)
    capture(page, out, name)
    toggle.click()
    wait(page, "!solarQA.state().shadowsOn")
    lit = canvas_image(page)
    darkened = sum(ImageChops.subtract(lit, shaded).histogram()[8:])
    assert darkened >= minimum, (name, darkened)
    toggle.click()
    wait(page, "solarQA.state().shadowsOn")


def check_terrain(page, url, out, name, id, minimum):
    requests = []
    page.on("request", lambda request: requests.append(request.url)
            if "/assets/terrain/" in request.url else None)
    page.goto(urljoin(url, "?qa&date=2026-12-14T12:00:00Z"), wait_until="domcontentloaded")
    wait(page, "window.solarQA && solarQA.state().renderer.calls>=20")
    assert not requests
    page.goto(urljoin(url, f"?qa&body={name}&date=2026-12-14T12:00:00Z"),
              wait_until="domcontentloaded")
    body_check = f"solarQA.state().bodies.find(b=>b.id==={id})"
    wait(page, f"window.solarQA && {body_check}.terrain.active && {body_check}.texture")
    assert len(requests) == 1 and requests[0].endswith(f"/{id}.bin.gz"), requests
    page.get_by_role("button", name="Orbit lines").click()
    page.locator("#scene").focus()
    for _ in range(12):
        page.keyboard.press("ArrowRight")
    check_shadow_pixels(page, out, f"terrain-{name}", minimum)
    assert body(state(page), id)["terrain"]["loaded"]
    assert len(requests) == 1
    canvas_pixels(page)


def set_date(page, date, hour="12:00"):
    page.locator("#day").fill(date)
    page.locator("#time").fill(hour)
    page.locator("#time").dispatch_event("change")
    page.locator("#scene").focus()
    ms = int(datetime.fromisoformat(f"{date}T{hour}").replace(tzinfo=timezone.utc).timestamp()*1000)
    wait(page, f"solarQA.state().renderedTime === {ms}")


def check_surf_volume(page,out,prefix,expected_latitudes):
    page.get_by_role("combobox",name="CME run").select_option("volume2024")
    wait(page,"solarQA.state().cme.domain==='volume2024' && solarQA.state().cme.visible")
    set_date(page,"2024-05-11")
    wait(page,"Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<116878000 && "
              "solarQA.state().cme.volume?.triangles>100 && solarQA.state().cme.volume.verticalSpan>.25")
    volume = state(page)["cme"]["volume"]
    assert (volume["latitudes"],volume["longitudes"]) == (expected_latitudes,576)
    assert volume["targetCrossings"] > 500
    assert page.get_by_role("checkbox",name="Solar wind",exact=True).is_hidden()
    assert page.get_by_role("combobox",name="CME map quantity").is_hidden()
    assert not state(page)["cme"]["flowVisible"] and not state(page)["cme"]["traceVertices"]
    before = canvas_pixels(page,95)
    capture(page,out,f"{prefix}-surf-2024")
    shells = page.get_by_role("combobox",name="CME shells",exact=True)
    shells.select_option("all")
    wait(page,f"solarQA.state().cme.volume.triangles>{volume['triangles']}")
    wait(page,"solarQA.state().cme.volume.maxRadius>30")
    shells.select_option("recent")
    capture(page,out,f"{prefix}-surf-shell")
    page.get_by_role("button",name="Follow CME",exact=True).click()
    wait(page,"solarQA.state().selected==='cme' && solarQA.state().cme.centre")
    page.get_by_role("button",name="Follow CME",exact=True).click()
    page.get_by_role("checkbox",name="CME shell",exact=True).uncheck()
    wait(page,"!solarQA.state().cme.volume.triangles")
    assert canvas_pixels(page,95) != before
    page.get_by_role("checkbox",name="CME shell",exact=True).check()
    shells.select_option("all")
    set_date(page,"2025-03-01")
    wait(page,"Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<116878000 && "
              "solarQA.state().cme.volume?.maxRadius>30")
    assert "propagation" in page.locator("#run-note").inner_text()
    page.get_by_role("combobox",name="CME run").select_option("history")
    wait(page,"solarQA.state().cme.domain==='history' && solarQA.state().cme.visible")


def check_fields_and_lock(page, out):
    requests = []
    page.on("request", lambda request: requests.append(request.url)
            if request.url.endswith("/magnetic-fields.json") else None)
    field = page.get_by_role("button", name="Magnetic field", exact=True)
    lock = page.get_by_role("button", name="Lock orbital view", exact=True)
    assert lock.is_disabled()
    target(page, 699)
    assert not requests and not state(page)["magneticOn"]
    wait(page, "solarQA.state().bodies.find(b=>b.id===699).texture")
    off = canvas_image(page)
    field.click()
    wait(page, "solarQA.state().magnetic?.visible")
    assert state(page)["magnetic"]["lines"] == 24
    on = canvas_image(page)
    assert sum(ImageChops.subtract(on, off).histogram()[20:]) > 100
    capture(page, out, "saturn-magnetic-field")
    target(page, 799)
    assert state(page)["magnetic"]["name"] == "Voyager Q3"
    assert len(requests) == 1
    target(page, 699)
    field.click()
    wait(page, "!solarQA.state().magnetic.visible")
    target(page, 606)
    lock.click()
    wait(page, "solarQA.state().parentLocked")
    canvas_image(page)
    parent = state(page)["parentScreen"][:2]
    assert max(map(abs, parent)) < .9, parent
    capture(page, out, "titan-locked")
    start = state(page)
    set_date(page, "2026-12-19")
    wait(page, "solarQA.state().bodies.find(b=>b.id===606).visible")
    canvas_image(page)
    afterward = state(page)
    assert afterward["target"] != start["target"]
    assert max(abs(a-b) for a,b in zip(parent, afterward["parentScreen"][:2])) < 1e-6
    page.keyboard.press("ArrowRight")
    canvas_image(page)
    parent = state(page)["parentScreen"][:2]
    assert parent != afterward["parentScreen"][:2]
    set_date(page, "2030-01-01")
    wait(page, "solarQA.state().bodies.find(b=>b.id===606).visible")
    canvas_image(page)
    assert max(abs(a-b) for a,b in zip(parent, state(page)["parentScreen"][:2])) < 1e-6
    page.get_by_role("button", name="True scale").click()
    wait(page, "!solarQA.state().overview")
    canvas_image(page)
    assert max(abs(a-b) for a,b in zip(parent, state(page)["parentScreen"][:2])) < 1e-6
    lock.click()
    assert not state(page)["parentLocked"]
    page.get_by_role("button", name="Overview", exact=True).click()
    wait(page, "solarQA.state().overview")
    set_date(page, "2026-12-14")
    target(page, 399)
    assert lock.get_attribute("title") == "Keep Sun fixed in the view"
    lock.click()
    canvas_image(page)
    sun = state(page)["parentScreen"][:2]
    assert max(map(abs, sun)) < .9
    set_date(page, "2027-06-14")
    canvas_image(page)
    assert max(abs(a-b) for a,b in zip(sun, state(page)["parentScreen"][:2])) < 1e-6
    page.get_by_role("button", name="True scale").click()
    wait(page, "!solarQA.state().overview")
    canvas_image(page)
    assert max(abs(a-b) for a,b in zip(sun, state(page)["parentScreen"][:2])) < 1e-6
    capture(page, out, "earth-sun-lock")
    lock.click()
    page.get_by_role("button", name="Overview", exact=True).click()
    wait(page, "solarQA.state().overview")
    set_date(page, "2026-12-14")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("--browser")
    parser.add_argument("--out", type=Path, default=Path("test-results"))
    parser.add_argument("--surf-preview-lats", type=int, default=31,
                        help="Expected latitude count for a local partial simulation")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    url = args.url.rstrip("/") + "/"
    failures = []
    with sync_playwright() as play:
        browser = play.chromium.launch(executable_path=args.browser or None,
            args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        # An unversioned loader could be stale while the new menu is already live.
        for module in ("viewer.js", "wind.js", "surf-cme.js", "surf-volume.js"):
            page.route(urljoin(url, module), lambda route: route.abort())
        for p in [page]:
            p.on("pageerror", lambda error: failures.append(str(error)))
            p.on("response", lambda r: failures.append(f"{r.status} {r.url}") if r.status >= 400 else None)
            p.on("console", lambda msg: failures.append(msg.text) if msg.type == "error" else None)
        page.goto(urljoin(url, "?qa&date=2026-12-14T12:00:00Z"), wait_until="domcontentloaded")
        wait(page, "window.solarQA && solarQA.state().renderer.calls >= 20")
        wait(page, "solarQA.state().bodies.filter(b => b.visible).every(b => b.texture)")
        s = state(page)
        assert s["count"] == 31 and s["overview"]
        assert sum(b["line"] for b in s["bodies"]) == 9
        canvas_pixels(page)
        capture(page, args.out, "overview")
        target(page,999)
        wait(page,"solarQA.state().bodies.find(b=>b.id===999).texture")
        assert page.locator("#kind").inner_text() == "DWARF PLANET"
        capture(page,args.out,"pluto")
        page.locator("#system").click()
        check_fields_and_lock(page, args.out)
        target(page,399)
        check_earth_and_constellations(page,args.out,"desktop")
        target(page, 599)
        set_date(page, "2015-01-24", "06:28")
        wait(page, "solarQA.state().bodies.filter(b=>[599,501,502,503,504].includes(b.id)).every(b=>b.visible && b.texture)")
        moons = lambda: set(body(state(page), 599)["shadowCasters"])
        assert moons() == {501, 502, 504}
        check_shadow_pixels(page, args.out, "jupiter-transit", 15)
        page.get_by_role("button", name="True scale").click()
        wait(page, "!solarQA.state().overview && solarQA.state().bodies.find(b=>b.id===599).radius<.0005")
        assert moons() == {501, 502, 504}
        page.get_by_role("button", name="Overview", exact=True).click()
        wait(page, "solarQA.state().overview && solarQA.state().bodies.find(b=>b.id===599).radius>.001")
        target(page, 699)
        set_date(page, "2004-05-10")
        wait(page, "solarQA.state().bodies.find(b=>b.id===699).texture")
        assert not body(state(page), 699)["shadowCasters"]
        check_shadow_pixels(page, args.out, "saturn-ring-shadow", 250)
        set_date(page, "2026-12-14")
        wait(page, "solarQA.state().bodies.find(b => b.id===606).line && solarQA.state().bodies.find(b => b.id===606).texture")
        base = state(page)
        assert body(base,606)["line"] and body(base,602)["visible"]
        assert max(abs(a-b) for a,b in zip(base["controlsTarget"],base["target"])) < 1e-12
        canvas_pixels(page,120)
        capture(page,args.out,"saturn")
        page.get_by_role("button", name="Frame moon system").click()
        wide = state(page)
        radius = lambda s: sum((a-b)**2 for a,b in zip(s["camera"],s["target"]))**.5
        assert radius(wide)>radius(base)
        page.get_by_role("button", name="True scale").click()
        wait(page, "!solarQA.state().overview && solarQA.state().bodies.find(b => b.id === 699).radius < 0.0005")
        true = state(page)
        assert abs(body(true,699)["radius"]-60268/149597870.7)<1e-12
        assert radius(true)<radius(wide)
        scale = body(wide,699)["radius"]/body(true,699)["radius"]
        assert abs(scale-2.4) < 1e-10
        for key in (699,606,602):
            full, actual = body(wide,key), body(true,key)
            assert abs(full["radius"]-actual["radius"]*scale) < 1e-12
            assert abs(full["frameScale"]-actual["frameScale"]*scale) < 1e-12
            assert full["ringExtent"] == actual["ringExtent"]
            if key != 699:
                for i in range(3):
                    assert abs(full["orbitSample"][i]-actual["orbitSample"][i]*scale) < 2e-10
                    a = full["position"][i]-body(wide,699)["position"][i]
                    b = actual["position"][i]-body(true,699)["position"][i]
                    assert abs(a-b*scale) < 1e-12
        for i in range(3):
            assert abs((wide["camera"][i]-wide["target"][i])/scale -
                       (true["camera"][i]-true["target"][i])) < 1e-10
        page.get_by_role("button", name="Overview",exact=True).click()
        wait(page,"solarQA.state().overview && solarQA.state().bodies.find(b=>b.id===699).radius > .0009")
        assert abs(radius(state(page))-radius(wide)) < 1e-10
        page.get_by_role("button", name="True scale").click()
        wait(page,"!solarQA.state().overview && solarQA.state().bodies.find(b=>b.id===699).radius < .0005")
        page.get_by_role("button", name="Rotation axes").click()
        page.get_by_role("button", name="Orbit lines").click()
        wait(page, "solarQA.state().axesOn && !solarQA.state().orbitsOn && !solarQA.state().bodies.some(b=>b.line)")
        assert not any(b["line"] for b in state(page)["bodies"])
        page.get_by_role("button", name="Orbit lines").click()
        page.locator("#scene").focus()
        start = state(page)
        page.keyboard.press("ArrowRight")
        assert state(page)["camera"] != start["camera"]
        camera_offset = lambda s: [a-b for a,b in zip(s["camera"],s["target"])]
        offset = camera_offset(state(page))
        set_date(page, "1950-01-01")
        wait(page, "solarQA.state().bodies.find(b => b.id===606).visible")
        phase = body(state(page),699)["tilt"]
        set_date(page, "2050-12-31")
        wait(page, "solarQA.state().bodies.find(b => b.id===606).visible")
        last = state(page)
        assert body(last,699)["tilt"]!=phase
        assert max(abs(a-b) for a,b in zip(camera_offset(last),offset))<1e-9
        page.locator("#search").fill("Phobos")
        target(page, 401)
        wait(page, "solarQA.state().bodies.find(b => b.id===401).texture")
        assert body(state(page),402)["visible"]
        canvas_pixels(page,70)
        check_sky_pixels(page)
        capture(page,args.out,"phobos")
        page.locator("#search").fill("Deimos")
        target(page,402)
        assert body(state(page),402)["line"]
        page.locator("#search").fill("Europa")
        target(page,502)
        wait(page, "solarQA.state().bodies.find(b => b.id===504).visible")
        assert all(body(state(page),id)["visible"] for id in (501,502,503,504))
        page.locator("#search").fill("")
        page.locator("#system").click()
        set_date(page,"2026-12-14")
        assert page.locator("#rate").input_value() == "7"
        page.locator("#rate").select_option("1")
        page.locator("#scene").focus()
        page.keyboard.press("Space")
        wait(page,"solarQA.state().playing")
        before = state(page)["time"]
        wait(page,f"solarQA.state().time>{before}")
        page.keyboard.press("Space")
        wait(page,"!solarQA.state().playing")
        set_date(page,"2026-12-14")
        page.locator("#wind-mode").select_option("parker")
        wait(page,"solarQA.state().wind==='parker'")
        snapshot = canvas_pixels(page)
        start = state(page)["parker"]
        set_date(page,"2026-12-15")
        slow = state(page)["parker"]
        assert slow["phase"] != start["phase"]
        assert abs((slow["travel"]-start["travel"])-400*86400/149597870.7) < 1e-6
        page.locator("#wind-speed").fill("780")
        assert abs(state(page)["parker"]["travel"]-780*86400/149597870.7) < 1e-6
        page.wait_for_timeout(250)
        assert canvas_pixels(page) != snapshot
        assert page.locator("#wind-mode option").evaluate_all("opts => opts.map(o => o.value)") == ["off", "parker", "cme"]
        page.locator("#wind-mode").select_option("cme")
        wait(page,"solarQA.state().wind==='cme' && solarQA.state().cme.domain==='history' && solarQA.state().cme.visible")
        wind_map = page.get_by_role("checkbox",name="Solar wind",exact=True)
        assert not wind_map.is_checked() and not state(page)["cme"]["flowVisible"]
        wind_map.check()
        archive = page.get_by_role("combobox",name="CME run")
        assert archive.locator("option").count() == 3
        archive.select_option("outer")
        wait(page,"solarQA.state().cme.domain==='outer' && solarQA.state().cme.visible")
        first_utc = int(datetime.fromisoformat("2013-04-11T07:24:00+00:00").timestamp()*1000)
        assert state(page)["time"] == first_utc
        assert state(page)["cme"]["traceVertices"] == 0
        assert page.get_by_role("button",name="Follow CME",exact=True).is_disabled()
        assert state(page)["cme"]["domain"] == "outer"
        assert float(page.locator("#run-frame").get_attribute("max")) > 280
        page.locator("#run-frame").fill("140")
        wait(page,"solarQA.state().cme.frame===140")
        assert 95 < state(page)["cme"]["day"] < 105
        assert state(page)["time"] == state(page)["cme"]["frameUtc"]
        assert state(page)["cme"]["traceVertices"] > 0
        capture(page,args.out,"cme-outer")
        held = page.evaluate("""async () => {
          const original = window.fetch;
          let release;
          const delayed = new Promise(resolve => { release = resolve; });
          window.fetch = async (url, ...args) => {
            if (String(url).includes('outer-13.bin.gz')) await delayed;
            return original(url, ...args);
          };
          const slider = document.querySelector('#run-frame');
          slider.value = 220;
          slider.dispatchEvent(new Event('input'));
          const samples = [];
          for (let i = 0; i < 6; i++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const {visible,frame,traceVertices} = solarQA.state().cme;
            samples.push(visible && frame === 140 && traceVertices > 0);
          }
          window.fetch = original;
          release();
          return samples;
        }""")
        assert all(held), held
        wait(page,"solarQA.state().cme.frame===220")
        page.locator("#run-frame").fill("140")
        wait(page,"solarQA.state().cme.frame===140")
        speed_pixels = canvas_pixels(page,95)
        page.locator("#cme-field").select_option("scaled")
        wait(page,"document.querySelector('#legend-unit').textContent.includes('AU')")
        assert canvas_pixels(page,95) != speed_pixels
        page.get_by_role("checkbox",name="CME boundary").uncheck()
        wait(page,"solarQA.state().cme.traceVertices===0")
        page.get_by_role("checkbox",name="CME boundary").check()
        wait(page,"solarQA.state().cme.traceVertices>0")
        wind_map.uncheck()
        wait(page,"solarQA.state().cme.visible && !solarQA.state().cme.flowVisible && solarQA.state().cme.traceVertices>0")
        assert page.locator("#cme-legend").is_hidden()
        assert page.locator("#cme-marker").count() == 0
        x, y = page.evaluate("solarQA.cmeScreen()")
        page.mouse.click(x,y)
        wait(page,"solarQA.state().selected==='cme'")
        follow_before = state(page)
        assert follow_before["target"] == follow_before["cme"]["centre"]
        page.locator("#run-frame").fill("146")
        wait(page,"solarQA.state().cme.frame===146 && solarQA.state().target[0]===solarQA.state().cme.centre?.[0]")
        follow_after = state(page)
        assert follow_before["target"] != follow_after["target"]
        assert not follow_after["cme"]["flowVisible"]
        for before, after in zip(follow_before["camera"],follow_after["camera"]):
            assert isinstance(after, (int,float))
        for i in range(3):
            assert abs((follow_before["camera"][i]-follow_before["target"][i]) -
                       (follow_after["camera"][i]-follow_after["target"][i])) < 1e-6
        capture(page,args.out,"cme-follow")
        wind_map.check()
        wait(page,"solarQA.state().cme.flowVisible")
        page.locator("#cme-inner").click()
        wait(page,"solarQA.state().cme.domain==='inner' && !solarQA.state().cme.visible && "
             "document.querySelector('#run-note').textContent.includes('Outside this run')")
        page.get_by_role("button",name="Jump to first CME observation").click()
        wait(page,f"solarQA.state().time==={first_utc} && solarQA.state().cme.visible")
        set_date(page,"2013-04-13","22:15")
        wait(page,"solarQA.state().cme.traceVertices>0")
        assert state(page)["selected"] == "cme"
        page.locator("#cme-field").select_option("density")
        wait(page,"document.querySelector('#legend-unit').textContent.includes('protons')")
        before = state(page)["cme"]["frame"]
        page.get_by_role("button",name="Play model run").click()
        wait(page,f"solarQA.state().cme.frame>{before}")
        page.get_by_role("button",name="Pause model run").click()
        capture(page,args.out,"cme-inner")
        set_date(page,"2013-04-10","12:00")
        wait(page,"!solarQA.state().cme.visible && solarQA.state().cme.traceVertices===0")
        set_date(page,"2013-04-12","12:00")
        wait(page,"solarQA.state().cme.visible && solarQA.state().cme.traceVertices>0")
        set_date(page,"2026-12-14","12:00")
        wait(page,"!solarQA.state().cme.visible && solarQA.state().cme.traceVertices===0")
        page.locator("#rate").select_option("7")
        page.get_by_role("button",name="Play model run").click()
        wait(page,"solarQA.state().playing && solarQA.state().cme.playing && "
             "solarQA.state().time >= solarQA.state().cme.first && solarQA.state().time < solarQA.state().cme.last")
        page.get_by_role("button",name="Pause model run").click()
        run_frame = page.locator("#run-frame")
        run_frame.fill(str(int(run_frame.get_attribute("max"))-2))
        wait(page,"solarQA.state().cme.last - solarQA.state().time < 86400000")
        page.get_by_role("button",name="Play",exact=True).click()
        wait(page,"solarQA.state().playing && solarQA.state().cme.playing && "
             "solarQA.state().time < solarQA.state().cme.first + 86400000")
        page.get_by_role("button",name="Pause",exact=True).click()
        stopped = state(page)["time"]
        page.wait_for_timeout(250)
        assert state(page)["time"] == stopped
        archive.select_option("history")
        wait(page,"solarQA.state().cme.domain==='history' && solarQA.state().cme.visible")
        assert state(page)["cme"]["rays"] == 432
        page.get_by_role("button",name="Jump to start of archive").click()
        wait(page,"new Date(solarQA.state().time).getUTCFullYear()===2000")
        assert datetime.fromtimestamp(state(page)["time"]/1000, timezone.utc).year == 2000
        assert state(page)["cme"]["targetAU"] == 33.5
        assert page.locator("#cme-field option[value=density]").is_enabled()
        set_date(page,"2000-07-15")
        wait(page,"solarQA.state().cme.fraction > .02 && solarQA.state().cme.fraction < .98 && "
             "Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<172800000")
        set_date(page,"2000-07-17")
        wait(page,"solarQA.state().cme.traceVertices>0")
        capture(page,args.out,"cme-archive-2000")
        assert page.get_by_role("link",name="Event source").is_visible()
        set_date(page,"2024-05-11")
        wait(page,"solarQA.state().cme.tracks>1 && Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<172800000")
        field = page.locator("#cme-field")
        field.select_option("speed")
        wait(page,"document.querySelector('#legend-unit').textContent==='km/s'")
        speed = canvas_pixels(page,95)
        field.select_option("density")
        wait(page,"document.querySelector('#legend-unit').textContent.includes('protons')")
        assert canvas_pixels(page,95) != speed
        field.select_option("scaled")
        wait(page,"document.querySelector('#legend-unit').textContent.includes('AU')")
        capture(page,args.out,"cme-continuous-density")
        wind_map.uncheck()
        wait(page,"!solarQA.state().cme.flowVisible && solarQA.state().cme.traceVertices>0")
        page.get_by_role("button",name="Follow CME",exact=True).click()
        wait(page,"solarQA.state().selected==='cme' && solarQA.state().cme.tracked!==null")
        tracked = state(page)["cme"]["tracked"]
        set_date(page,"2024-05-12")
        wait(page,"Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<172800000")
        assert state(page)["cme"]["tracked"] == tracked
        assert not state(page)["cme"]["flowVisible"]
        wind_map.check()
        wait(page,"solarQA.state().cme.flowVisible")
        page.locator("#system").click()
        set_date(page,"2026-12-31","23:00")
        wait(page,"solarQA.state().cme.tracks>0 && Math.abs(solarQA.state().time-solarQA.state().cme.frameUtc)<172800000")
        before_boundary = state(page)["cme"]["frame"]
        set_date(page,"2027-01-03","12:00")
        wait(page,f"solarQA.state().cme.visible && solarQA.state().cme.tracks>0 && solarQA.state().cme.frame>{before_boundary}")
        assert datetime.fromtimestamp(state(page)["cme"]["last"]/1000, timezone.utc).year == 2027
        capture(page,args.out,"cme-archive-2026")
        check_surf_volume(page,args.out,"desktop",args.surf_preview_lats)
        page.locator("#wind-mode").select_option("parker")
        wait(page,"solarQA.state().wind==='parker' && solarQA.state().selected===0")
        check_terrain(page,url,args.out,"Moon",301,40)
        mobile = browser.new_page(viewport={"width":390,"height":844}, has_touch=True, is_mobile=True, device_scale_factor=1)
        mobile.on("pageerror", lambda error: failures.append(str(error)))
        mobile.on("response", lambda r: failures.append(f"{r.status} {r.url}") if r.status >= 400 else None)
        mobile.on("console", lambda msg: failures.append(msg.text) if msg.type == "error" else None)
        mobile.goto(urljoin(url, "?qa&body=Sun&date=2026-12-14T12:00:00Z"))
        wait(mobile, "window.solarQA && solarQA.state().selected===10")
        mobile.get_by_role("button", name="True scale").tap()
        wait(mobile, "!solarQA.state().overview")
        first = canvas_pixels(mobile, 120)
        assert mobile.evaluate("""() => {
          const {top, height} = document.querySelector('#scene').getBoundingClientRect();
          const sun = top + (1-solarQA.state().sunScreen[1])*height/2;
          const clearTop = document.querySelector('#inspector').getBoundingClientRect().bottom;
          const clearBottom = document.querySelector('#wind').getBoundingClientRect().top;
          return Math.abs(sun-(clearTop+clearBottom)/2) < 1;
        }""")
        warm_pixels = sum(r > 200 and r > g+15 and g > b+30
                          for r, g, b in zip(first[0::4], first[1::4], first[2::4]))
        assert warm_pixels > 200, warm_pixels
        mobile.wait_for_timeout(350)
        assert canvas_pixels(mobile, 120) != first
        assert mobile.get_by_role("button", name="Shadows", exact=True).is_visible()
        assert mobile.evaluate("document.documentElement.scrollWidth === innerWidth")
        capture(mobile, args.out, "mobile-sun")
        mobile.goto(urljoin(url, "?qa&body=Earth&date=2000-01-01T12:00:00Z"))
        wait(mobile,"window.solarQA && solarQA.state().bodies.find(b=>b.id===399).texture")
        check_sky_pixels(mobile)
        check_earth_and_constellations(mobile,args.out,"mobile")
        assert mobile.locator("#objects").is_hidden()
        assert mobile.evaluate("document.documentElement.scrollWidth === innerWidth")
        canvas_pixels(mobile,90)
        capture(mobile,args.out,"mobile-earth")
        mobile.get_by_role("button", name="Magnetic field", exact=True).tap()
        wait(mobile, "solarQA.state().magnetic?.visible")
        canvas_pixels(mobile, 90)
        capture(mobile, args.out, "mobile-earth-field")
        mobile.get_by_role("button", name="Magnetic field", exact=True).tap()
        mobile.get_by_role("button", name="Expand objects").click()
        mobile.locator("#search").fill("Titan")
        target(mobile,606)
        mobile.get_by_role("button", name="Lock orbital view", exact=True).tap()
        canvas_image(mobile)
        assert max(map(abs, state(mobile)["parentScreen"][:2])) < .9
        capture(mobile, args.out, "mobile-titan-locked")
        mobile.locator("#search").fill("Triton")
        target(mobile,801)
        assert not state(mobile)["parentLocked"]
        wait(mobile,"solarQA.state().bodies.find(b=>b.id===801).texture")
        assert mobile.locator("#scrub").is_visible()
        mobile.locator("#wind-mode").select_option("parker")
        wait(mobile,"solarQA.state().wind==='parker'")
        show_wind = mobile.get_by_role("button", name="Show solar wind settings")
        hide_wind = mobile.get_by_role("button", name="Hide solar wind settings")
        assert mobile.locator("#wind-speed").is_hidden()
        assert mobile.locator("#wind").bounding_box()["height"] < 60
        show_wind.tap()
        assert mobile.locator("#wind-speed").is_visible()
        hide_wind.tap()
        assert mobile.locator("#wind-speed").is_hidden()
        assert state(mobile)["wind"] == "parker"
        mobile.locator("#wind-mode").select_option("cme")
        wait(mobile,"solarQA.state().cme.domain==='history' && solarQA.state().cme.visible")
        assert mobile.get_by_role("combobox",name="CME run").is_hidden()
        dock = mobile.locator("#wind").bounding_box()
        assert dock["height"] < 60
        assert dock["y"] + dock["height"] < mobile.locator("#timeline").bounding_box()["y"]
        capture(mobile,args.out,"mobile-cme-compact")
        show_wind.tap()
        assert not mobile.get_by_role("checkbox",name="Solar wind",exact=True).is_checked()
        mobile.get_by_role("checkbox",name="Solar wind",exact=True).check()
        mobile.get_by_role("combobox",name="CME run").select_option("outer")
        wait(mobile,f"solarQA.state().time==={first_utc}")
        mobile.locator("#run-frame").fill("12")
        wait(mobile,"solarQA.state().cme.traceVertices>0")
        assert mobile.locator("#cme-field").is_visible()
        mobile.get_by_role("button",name="Follow CME",exact=True).tap()
        wait(mobile,"solarQA.state().selected==='cme' && solarQA.state().cme.centre!==null")
        canvas_pixels(mobile,95)
        capture(mobile,args.out,"mobile-cme")
        mobile.get_by_role("combobox",name="CME run").select_option("history")
        wait(mobile,"solarQA.state().cme.domain==='history' && solarQA.state().cme.visible")
        set_date(mobile,"2024-05-11")
        wait(mobile,"solarQA.state().cme.domain==='history' && solarQA.state().cme.visible && solarQA.state().cme.tracks>1")
        mobile.locator("#cme-field").select_option("scaled")
        wait(mobile,"document.querySelector('#legend-unit').textContent.includes('AU')")
        canvas_pixels(mobile,95)
        capture(mobile,args.out,"mobile-cme-archive")
        mobile.get_by_role("checkbox",name="Solar wind",exact=True).uncheck()
        wait(mobile,"!solarQA.state().cme.flowVisible && solarQA.state().cme.traceVertices>0")
        assert mobile.evaluate("document.documentElement.scrollWidth === innerWidth")
        capture(mobile,args.out,"mobile-cme-outlines")
        before = state(mobile)["cme"]
        hide_wind.tap()
        assert mobile.get_by_role("combobox",name="CME run").is_hidden()
        after = state(mobile)["cme"]
        assert before["frame"] == after["frame"] and after["visible"] and not after["flowVisible"]
        show_wind.tap()
        assert not mobile.get_by_role("checkbox",name="Solar wind",exact=True).is_checked()
        check_surf_volume(mobile,args.out,"mobile",args.surf_preview_lats)
        check_terrain(mobile,url,args.out,"Mimas",601,40)
        assert not failures, failures
        browser.close()
    print("Desktop/mobile WebGL, measured terrain shadows, magnetic fields, orbital lock, Sun, ephemerides, Parker flow, and CME tracking passed.")


if __name__ == "__main__":
    main()
