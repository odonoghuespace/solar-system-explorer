"""Export one restarted SURF/HUXt run as compact wind and per-event tracks."""

import argparse
from datetime import datetime, timezone, timedelta
import gzip
import json
from pathlib import Path
import os
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("SUNPY_CONFIGDIR", str(ROOT / ".cache" / "sunpy"))
import astropy.units as u
from astropy.time import Time
import numpy as np
from numba import njit
from sunpy.coordinates.sun import carrington_rotation_number
from surf.surf import ConeCME, SURF, add_cmes_to_input_series

LON = 432
MAP_LON = 48
FRAMES = 24
STEP = 42
SPEED_LOG_ZERO = 1
SPEED_LOG_STEP = .012
DENSITY_LOG_ZERO = -5
DENSITY_LOG_STEP = .035
TRACK_STEP_AU = .001
START = datetime(2000, 1, 1, tzinfo=timezone.utc)
LAUNCH_END = datetime(2027, 1, 1, tzinfo=timezone.utc)
RADIAL_LIMIT_AU = 33.5


def model_time(text):
    dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return dt.replace(tzinfo=dt.tzinfo or timezone.utc).astimezone(timezone.utc)


def write_json(path, data):
    path.write_text(json.dumps(data, separators=(",", ":"))+"\n", encoding="ascii")


def encode(values, zero, step):
    raw = np.rint((np.log10(values)-zero)/step)
    assert raw.min() >= 0 and raw.max() <= 255, (raw.min(),raw.max())
    rows = raw.astype(np.uint8)
    return np.diff(rows,axis=1,prepend=np.zeros_like(rows[:,:1])).tobytes()


@njit(cache=True)
def transport_density(initial, speed, substeps, cfl, inner_flux):
    """Conservative upwind update of q=n*(r/AU)^2 on each radial ray."""
    nt,nr,nl = speed.shape
    q = initial.copy()
    result = np.empty_like(speed)
    # Positive wind flows outwards. A single face flux is shared by adjacent
    # cells; CFL <= 1 makes the update positive without clipping density.
    for t in range(1,nt):
        for sub in range(substeps):
            f = (sub+.5)/substeps
            for j in range(nl):
                flux_in = inner_flux
                for i in range(nr):
                    nxt = min(i+1,nr-1)
                    low = (speed[t-1,i,j]+speed[t-1,nxt,j])*.5
                    high = (speed[t,i,j]+speed[t,nxt,j])*.5
                    flux_out = (low+f*(high-low))*q[i,j]
                    q[i,j] += cfl*(flux_in-flux_out)
                    flux_in = flux_out
        result[t] = q
    result[0] = initial
    return result


def density_snapshots(previous, q, speed, step_s, radii):
    dr_km = (radii[1]-radii[0])*u.AU.to(u.km)
    inner_flux = 5*400 # cm^-3 (at 1 AU) * km/s
    initial = previous is None
    if initial:
        next_speed = np.concatenate((speed[0,1:],speed[0,-1:]),axis=0)
        q = inner_flux/(.5*(speed[0]+next_speed))
        extended = speed
    else:
        extended = np.concatenate((previous[None],speed))
    substeps = int(np.ceil(extended.max()*step_s/(.85*dr_km)))
    density = transport_density(q,extended,substeps,step_s/(substeps*dr_km),inner_flux)
    return density[-1].copy(), density[0 if initial else 1:]/(radii[None,:,None]**2)


def packed_tracks(frames, count, rays):
    """Lossless per-ray prediction within each independently loaded block."""
    last = np.zeros((count,rays,2),dtype=np.uint16)
    lengths = np.array([len(rows) for rows in frames],dtype="<u2")
    for rows in frames:
        ids,cols = rows[:,:2].T
        values = rows[:,2:].copy()
        rows[:,2:] = values - last[ids,cols]
        last[ids,cols] = values
    planar = np.concatenate(frames,axis=0).astype("<u2",copy=False).view(np.uint8).reshape(-1,8).T
    return lengths.tobytes()+planar.tobytes()


def fill_subgrid(out, report, events):
    """Advect unresolved cone-axis tracers through the computed HUXt wind."""
    missing = [i for i,e in enumerate(events) if e["crossingFrame"] is None]
    if not missing:
        return
    r, angles = np.array(report["r"]), np.array(report["trackLon"])
    map_angles = np.array(report["lon"])
    first = model_time(report["firstSample"])
    period = report["sampleSeconds"]
    times = np.arange(report["count"])*period
    launches = np.array([(model_time(events[i]["injection"])-first).total_seconds() for i in missing])
    phi = np.deg2rad([events[i]["gridLongitudeDeg"] for i in missing])
    rays = np.argmin(np.abs(np.angle(np.exp(1j*(angles[None,:]-phi[:,None])))),axis=1)
    map_rays = np.argmin(np.abs(np.angle(np.exp(1j*(map_angles[None,:]-phi[:,None])))),axis=1)
    dim = len(r)*len(map_angles)
    ambient = []
    for chunk in report["chunks"]:
        data = gzip.decompress((out/chunk["file"]).read_bytes())
        diff = np.frombuffer(data,count=chunk["count"]*dim,dtype=np.uint8).reshape(-1,len(r),len(map_angles))
        ambient.append(np.cumsum(diff,axis=1,dtype=np.uint8)[:,:,map_rays])
    wind = 10**(report["speedLogZero"]+report["speedLogStep"]*np.concatenate(ambient))
    additions = {}
    for j,event_id in enumerate(missing):
        pos = np.array([r[0],r[0]])
        launch = launches[j] + np.array([0,12*3600])
        previous = launch.copy()
        for i in range(max(0,np.searchsorted(times,launch[0])),len(times)):
            t = times[i]
            for _ in range(16):
                # Substep between solver snapshots. The tracer is passive:
                # it does not add a new disturbance to the stored speed map.
                dt = np.maximum(0,t-previous)/(16-_)
                mix = np.clip(1-(t-previous)/period,0,1)
                v0 = np.interp(pos,r,wind[max(i-1,0),:,j])
                v1 = np.interp(pos,r,wind[i,:,j])
                pos = np.minimum(r[-1],pos+dt*(v0+(v1-v0)*mix)*u.km.to(u.AU))
                previous += dt
            if pos[0] >= report["targetAU"] and events[event_id]["crossingFrame"] is None:
                events[event_id].update(crossingFrame=i,rays=1,status="subgrid passive tracer")
            f, b = np.rint(pos/report["trackStepAU"]).astype(int)
            if f > b or events[event_id]["crossingFrame"] == i:
                additions.setdefault(i,[]).append((event_id,int(rays[j]),f,b))
            if pos[1] >= r[-1]:
                break
        assert events[event_id]["crossingFrame"] is not None and pos[1] >= r[-1], event_id
    for chunk in report["chunks"]:
        start = chunk["start"]
        size = chunk["count"]
        if not any(i in additions for i in range(start,start+size)):
            continue
        path = out/chunk["file"]
        original = gzip.decompress(path.read_bytes())
        p = 2*dim*size
        merged = bytearray(original[:p])
        for i in range(start,start+size):
            count = int.from_bytes(original[p:p+2],"little")
            extra = additions.get(i,[])
            merged += (count+len(extra)).to_bytes(2,"little")
            merged += original[p+2:p+2+count*8]
            if extra:
                merged += np.asarray(extra,dtype="<u2").tobytes()
            p += 2+count*8
        assert p == len(original)
        path.write_bytes(gzip.compress(merged,compresslevel=6,mtime=0))
    report.update(tracked=len(events),subgrid=len(missing))


def neptune_limit(end, start=START):
    """Maximum daily Neptune distance in the same JPL pack used by the viewer."""
    root = ROOT / "data"
    s = json.loads((root / "planets.json").read_text())["899"]
    flat = np.fromfile(root / "planets.bin", dtype="<f8")
    days = (start-START).days+np.arange((end-start).days+2)
    elapsed = (days*86400 - 43200 + 64.184 - s["start"])/s["step"]
    piece = np.floor(elapsed).astype(int)
    degree = s["degree"]+1
    block = s["offset"] + piece[:,None,None]*degree*3 + np.arange(degree)[None,:,None]*3 + np.arange(3)
    xyz = np.empty((len(days),3))
    z = 2*(elapsed-piece)-1
    coeffs = flat[block]
    basis = np.polynomial.chebyshev.chebvander(z,degree-1)
    for axis in range(3):
        xyz[:,axis] = np.sum(basis*coeffs[:,:,axis],axis=1)
    return float(np.linalg.norm(xyz,axis=1).max()/u.AU.to(u.km))


def run(events, out, through, tail_days, *, start=START, launch_end=LAUNCH_END,
        latitude=0, nlon=LON, wind_at_boundary=None, require_crossings=True,
        tracks_only=False, parallel=True):
    end = launch_end + timedelta(days=tail_days)
    neptune = neptune_limit(end,start)
    assert RADIAL_LIMIT_AU >= 1.1*neptune, neptune
    events = sorted(events,key=lambda e: e["injection"])
    first_step_seconds = (STEP-1)*(16*u.solRad/(4000*u.km/u.s)).to_value(u.s)
    cr = float(carrington_rotation_number(Time(start - timedelta(seconds=first_step_seconds))))
    span = (end-start).total_seconds()
    latitude_rad = np.deg2rad(latitude)
    with patch("surf.surf.user_data_dir",return_value=str(ROOT / ".cache" / "surf")):
        # All chunks share one inertial longitude grid and one evolving wind.
        model = SURF(nlon=nlon,cr_num=int(cr),cr_lon_init=(1-cr%1)*360*u.deg,
                     frame="sidereal",latitude=latitude*u.deg,r_min=21.5*u.solRad,
                     r_max=(RADIAL_LIMIT_AU*u.AU).to(u.solRad),dr=16*u.solRad,
                     simtime=60*u.day,dt_scale=STEP,v_max=4000*u.km/u.s,solver="huxt",parallel=parallel)
        origin = model.time_init.to_datetime(timezone=timezone.utc)
        dt = model.dt.to_value(u.s)
        sample = STEP*dt
        offset = (origin-start).total_seconds()
        period = model.rotation_period.to_value(u.s)
        angles = model.lon.to_value(u.rad)
        map_angles = angles.reshape(MAP_LON,nlon//MAP_LON).mean(axis=1)
        r = model.r.to_value(u.AU)
        km_to_au = u.km.to(u.AU)
        outer = r[-1]
        # Earth's initial HEEQ projection defines zero. Correct the input
        # longitudes by Earth's inertial orbital displacement at injection.
        launch = np.array([(model_time(e["injection"])-origin).total_seconds() for e in events])
        from surf.surf import Observer
        earth = Observer("EARTH",Time([origin]+[model_time(e["injection"]) for e in events]))
        correction = (earth.lon_hae-earth.lon_hae[0]).to_value(u.deg)[1:]
        cones = [ConeCME(t_launch=max(0,launch[i])*u.s,longitude=e["lon"]%360*u.deg,
                         latitude=e["lat"]*u.deg,width=2*e["half"]*u.deg,v=e["speed"]*u.km/u.s,
                         initial_height=model.r[0],cme_fixed_duration=True,fixed_duration=12*u.h)
                 for i,e in enumerate(events)]
        for cone,e,d in zip(cones,events,correction):
            cone.longitude_surf = ((e["lon"]+d)%360)*u.deg
            e["gridLongitudeDeg"] = float(cone.longitude_surf.to_value(u.deg))
        params = np.array([c.parameter_array(model) for c in cones])
        model._defer_cme_coordinate_tracking = True
        total = int(np.ceil((span-offset)/sample))+1
        state = None
        previous_speed = q = None
        started = np.zeros(len(events),dtype=bool)
        reached = np.full(len(events),-1,dtype=int)
        tails = np.zeros(len(events),dtype=bool)
        track_lons = [set() for _ in events]
        chunks = []
        active = np.array([],dtype=int)
        for first in range(0,total,FRAMES):
            count = min(FRAMES,total-first)
            first_step = first*STEP
            # Solver snapshots are taken after STEP updates. Use exactly
            # count*STEP updates, then carry its final (unrounded) state.
            model._set_time_grid(simtime=((count*STEP-1)*dt)*u.s)
            model.nt_out = count
            local = np.arange(-round(model.buffertime.to_value(u.s)/dt),count*STEP)*dt
            model.model_time = local*u.s
            model.time_out = np.arange(count)*sample*u.s
            absolute = local+first_step*dt
            injecting = np.flatnonzero((launch < absolute[-1]+dt) & (launch+12*3600 >= absolute[0]))
            previous = active
            active = np.union1d(active,injecting)
            if state is not None:
                shape = (len(active),2,nlon)
                next_r, next_v = np.full(shape,np.nan),np.full(shape,np.nan)
                pos = np.searchsorted(active,previous)
                next_r[pos],next_v[pos] = state["cme_r"],state["cme_v"]
                model.set_initial_state({"v":state["v"],"cme_r":next_r,"cme_v":next_v})
                model.nt_out = count
                model.model_time,model.time_out = local*u.s,np.arange(count)*sample*u.s
            lon = angles[None,:]-2*np.pi*absolute[:,None]/period
            if wind_at_boundary is None:
                wind = 370+205*np.exp((np.cos(lon-.35)-1)/.18)+85*np.exp((np.cos(lon-3.8)-1)/.2)
            else:
                wind = wind_at_boundary(lon,absolute,origin,cr)
            flags = np.zeros_like(wind,dtype=int)
            if len(injecting):
                injection_params = params[injecting]
                mapping = np.r_[0,np.searchsorted(active,injecting)+1]
                for j,angle in enumerate(angles):
                    wind[:,j],slot,_,_ = add_cmes_to_input_series(wind[:,j],absolute,angle,
                        model.r[0].to_value(u.km),injection_params,latitude_rad)
                    flags[:,j] = mapping[slot.astype(int)]
            model.input_v_ts,model.input_v_ts_flag = wind*u.km/u.s,True
            model.input_iscme_ts,model.input_iscme_ts_flag = flags,True
            model._chunk_n_cme = len(active)
            model.v_grid = model._zeros_grid(model.kms)
            model.solve([])
            tracers = model.cme_particles_r.value*km_to_au
            payload = bytearray()
            track_frames = []
            if not tracks_only:
                speed = model.v_grid.to_value(u.km/u.s).reshape(count,len(r),MAP_LON,nlon//MAP_LON).mean(axis=3)
                assert np.isfinite(speed).all() and speed.min() > 0
                q,density = density_snapshots(previous_speed,q,speed,sample,r)
                previous_speed = speed[-1].copy()
                payload += encode(speed,SPEED_LOG_ZERO,SPEED_LOG_STEP)
                payload += encode(density,DENSITY_LOG_ZERO,DENSITY_LOG_STEP)
            for i in range(count):
                front,rear = tracers[:,i,0],tracers[:,i,1]
                started[active] |= np.any(np.isfinite(front),axis=1)
                hit = np.any(front >= RADIAL_LIMIT_AU,axis=1)
                new_crossing = hit & (reached[active] < 0)
                new = active[new_crossing]
                reached[new] = first+i
                tracks = np.argwhere(np.isfinite(front) & (front > r[0]) &
                                     (~np.isfinite(rear) | (rear < outer-1e-5) |
                                      (new_crossing[:,None] & (front >= RADIAL_LIMIT_AU))))
                limits = np.column_stack((active[tracks[:,0]],tracks[:,1],
                    np.rint(front[tuple(tracks.T)]/TRACK_STEP_AU),
                    np.where(np.isfinite(rear[tuple(tracks.T)]),
                             np.rint(rear[tuple(tracks.T)]/TRACK_STEP_AU),65535))).astype("<u2")
                if len(limits) > 65535:
                    raise ValueError("Too many tracers in one snapshot")
                if tracks_only:
                    track_frames.append(limits)
                else:
                    for event,j in limits[:,:2]:
                        track_lons[event].add(int(j))
                    payload += np.array([len(limits)],dtype="<u2").tobytes()+limits.tobytes()
            if tracks_only:
                payload += packed_tracks(track_frames,len(events),nlon)
            # Do not retain old tracer slots once their entire tail has left.
            # Keep a still-injecting or not-yet-complete pulse across the restart.
            rr = np.stack([model._final_cme_r_state[j] for j in range(nlon)],axis=-1)
            vv = np.stack([model._final_cme_v_state[j] for j in range(nlon)],axis=-1)
            tail = rr[:,1]*km_to_au
            finished = np.any(np.isfinite(tail),axis=1) & np.all(~np.isfinite(tail) | (tail >= outer-1e-5),axis=1)
            tails[active[finished]] = True
            live = ~finished & (np.any(np.isfinite(rr[:,0]),axis=1) | (launch[active]+12*3600 > absolute[-1]))
            active = active[live]
            state = {"v":np.column_stack([model._final_v_state[j] for j in range(nlon)]),
                     "cme_r":rr[live],"cme_v":vv[live]}
            model._set_time_grid(buffertime=0*u.s)
            file = f"detail-{first//FRAMES:03}.bin.gz"
            (out/file).write_bytes(gzip.compress(payload,compresslevel=6,mtime=0))
            chunks.append(dict(file=file,start=first,count=count))
            if first//FRAMES%12 == 0 or first+count == total:
                print(f"{latitude:+g} deg: {first+count}/{total} snapshots, {np.count_nonzero(reached>=0)} outer crossings",flush=True)
    if require_crossings:
        assert np.all((reached >= 0) | ~started), np.flatnonzero(started & (reached < 0))
        assert np.all(tails | ~started), np.flatnonzero(started & ~tails)
    for i,e in enumerate(events):
        frame = int(reached[i])
        e["crossingFrame"] = frame if frame >= 0 else None
        e["rays"] = len(track_lons[i])
        e["status"] = "tracked" if frame >= 0 or started[i] else "no resolved injection"
    first_utc = origin + timedelta(seconds=(STEP-1)*dt)
    report = dict(domain="history",format="delta-tracks-v3" if tracks_only else "delta-log-u8-density-tracks-v2",first=start.isoformat(),
                  launchEnd=launch_end.isoformat(),last=end.isoformat(),catalogThrough=through.isoformat(),
                  firstSample=first_utc.isoformat(),sampleSeconds=sample,count=total,framesPerFile=FRAMES,
                  orientationUtc=origin.isoformat(),r=r.tolist(),lon=map_angles.tolist(),trackLon=angles.tolist(),
                  maxNeptuneAU=neptune,targetAU=RADIAL_LIMIT_AU,trackStepAU=TRACK_STEP_AU,
                  speedLogZero=SPEED_LOG_ZERO,speedLogStep=SPEED_LOG_STEP,
                  densityLogZero=DENSITY_LOG_ZERO,densityLogStep=DENSITY_LOG_STEP,chunks=chunks,
                  tracked=int(np.count_nonzero(reached>=0)),catalogEntries=len(events))
    write_catalog(out,events)
    write_json(out/"detail.json",report)
    print(f"{report['tracked']}/{len(events)} to {RADIAL_LIMIT_AU} AU; model grid {outer:.3f} AU; Neptune max {neptune:.3f} AU",flush=True)


def write_catalog(out, events):
    catalog = gzip.compress(json.dumps(events,separators=(",",":")).encode(),compresslevel=6,mtime=0)
    (out / "detail-events.json.gz").write_bytes(catalog)


def repack(out, meta):
    if meta["format"] == "delta-log-u8-density-tracks-v3":
        return
    cells = len(meta["r"])*len(meta["lon"])
    for part in meta["chunks"]:
        path = out/part["file"]
        old = gzip.decompress(path.read_bytes())
        p = 2*part["count"]*cells
        fields = old[:p]
        rows = []
        for _ in range(part["count"]):
            n = int.from_bytes(old[p:p+2],"little")
            rows.append(np.frombuffer(old,dtype="<u2",count=4*n,offset=p+2).reshape(-1,4).copy())
            p += 2+8*n
        assert p == len(old)
        path.write_bytes(gzip.compress(fields+packed_tracks(rows,meta["catalogEntries"],len(meta["trackLon"])),
                                       compresslevel=6,mtime=0))
    meta["format"] = "delta-log-u8-density-tracks-v3"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--through",type=model_time,required=True)
    parser.add_argument("--tail-days",type=int,default=275)
    parser.add_argument("--tracks-only",action="store_true")
    args = parser.parse_args()
    path = ROOT / "data" / "surf-continuous"
    path.mkdir(exist_ok=True)
    if not args.tracks_only:
        fetched = ROOT / ".cache" / "cme-catalog" / "events.json"
        catalog = path/"catalog-inputs.json.gz"
        payload = fetched.read_bytes() if fetched.exists() else gzip.decompress(catalog.read_bytes())
        data = [e for e in json.loads(payload) if model_time(e["first"]) <= args.through]
        catalog.write_bytes(gzip.compress(json.dumps(data,separators=(",",":")).encode(),compresslevel=6,mtime=0))
        run(data,path,args.through,args.tail_days)
    meta = json.loads((path/"detail.json").read_text())
    data = json.loads(gzip.decompress((path/"detail-events.json.gz").read_bytes()))
    fill_subgrid(path,meta,data)
    write_catalog(path,data)
    repack(path,meta)
    write_json(path/"detail.json",meta)
    print(f"{meta['tracked']}/{len(data)} tracked ({meta.get('subgrid',0)} subgrid)",flush=True)
