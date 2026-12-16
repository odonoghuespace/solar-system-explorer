import { DEG } from './ephemeris.js';
import { interpolateTracers, tracerTarget } from './surf-cme.js?v=2024-shells-3';

export function latitudePoint(r, phi, lat) {
  const p = r*Math.cos(lat);
  return [p*Math.cos(phi),r*Math.sin(lat),-p*Math.sin(phi)];
}

export function shellGeometry(rows, latitudes, longitudes, outer, positions) {
  const nl = longitudes.length, nk = rows.length;
  const sinLat = latitudes.map(lat=>Math.sin(lat*DEG)), cosLat = latitudes.map(lat=>Math.cos(lat*DEG));
  const sinLon = longitudes.map(Math.sin), cosLon = longitudes.map(Math.cos);
  const valid = (k,j,side) => {
    const r = rows[k]?.[j+side*nl];
    return Number.isFinite(r) && r > 0 && r <= outer;
  };
  const point = (k,j,side) => {
    const r = rows[k][j+side*nl], p = r*cosLat[k];
    positions.push(p*cosLon[j],r*sinLat[k],-p*sinLon[j]);
  };
  const cell = (k,j,side) => {
    const next = (j+1)%nl;
    return valid(k,j,side) && valid(k,next,side) && valid(k+1,j,side) && valid(k+1,next,side);
  };
  for (let k=0; k<nk-1; k++) {
    if (!rows[k] || !rows[k+1]) continue;
    for (let j=0; j<nl; j++) {
      const next = (j+1)%nl;
      for (let side=0; side<2; side++) if (cell(k,j,side)) {
        point(k,j,side); point(k,next,side); point(k+1,next,side);
        point(k,j,side); point(k+1,next,side); point(k+1,j,side);
      }
    }
  }
  // Join only the perimeter where both sides of the sampled shell exist.
  const paired = (k,j) => cell(k,j,0) && cell(k,j,1);
  const join = (k,j,l,m) => {
    point(k,j,0); point(l,m,0); point(l,m,1);
    point(k,j,0); point(l,m,1); point(k,j,1);
  };
  for (let k=0; k<nk-1; k++) {
    if (!rows[k] || !rows[k+1]) continue;
    for (let j=0; j<nl; j++) {
      if (!paired(k,j)) continue;
      const next = (j+1)%nl;
      if (!paired(k-1,j)) join(k,j,k,next);
      if (!paired(k+1,j)) join(k+1,j,k+1,next);
      if (!paired(k,(j+nl-1)%nl)) join(k,j,k+1,j);
      if (!paired(k,next)) join(k,next,k+1,next);
    }
  }
}

export function makeVolume(T,group,meta) {
  const {r,latitudes,trackLon,events} = meta;
  const fill = new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
    color:0xffba64,side:T.DoubleSide,transparent:true,opacity:.26,depthWrite:false,vertexColors:true,
  }));
  fill.material.forceSinglePass = true;
  fill.frustumCulled = false;
  fill.visible = false;
  fill.renderOrder = 1;
  group.add(fill);
  const raycaster = new T.Raycaster();
  const eventTimes = events.map(e=>Date.parse(e.injection));
  const latitudeOrder = events.map(e=>latitudes.map((_,k)=>k).sort((a,b)=>
    Math.abs(latitudes[a]-e.lat)-Math.abs(latitudes[b]-e.lat)));
  let eventFaces = [], shellSize = 0, verticalSpan = 0, maxRadius = 0;
  let coords = new Float32Array(65536), count = 0;
  const positions = {
    get length() { return count; },
    push(x,y,z) {
      if (count+3 > coords.length) {
        const larger = new Float32Array(coords.length*2);
        larger.set(coords);
        coords = larger;
      }
      coords[count++] = x;
      coords[count++] = y;
      coords[count++] = z;
    },
  };

  function upload(data) {
    const g = fill.geometry;
    let a = g.getAttribute('position'), color = g.getAttribute('color');
    if (!a || a.array.length < data.length) {
      g.dispose();
      a = new T.BufferAttribute(new Float32Array(Math.ceil(data.length*1.25/3)*3),3).setUsage(T.DynamicDrawUsage);
      color = new T.BufferAttribute(new Float32Array(a.array.length),3).setUsage(T.DynamicDrawUsage);
      g.setAttribute('position',a);
      g.setAttribute('color',color);
    }
    a.array.set(data);
    let high = 0,low = 0;
    maxRadius = 0;
    for (let i=0; i<data.length; i+=3) {
      const x = data[i], y = data[i+1], z = data[i+2], radius = Math.hypot(x,y,z);
      high = Math.max(high,y);
      low = Math.min(low,y);
      maxRadius = Math.max(maxRadius,radius);
      const shade = .78+.20*(.22*x+.86*y+.45*z)/radius;
      color.setXYZ(i/3,shade,shade,shade);
    }
    verticalSpan = high-low;
    a.needsUpdate = color.needsUpdate = true;
    g.setDrawRange(0,data.length/3);
    g.boundingSphere = new T.Sphere(new T.Vector3(),r.at(-1)+.001);
  }

  function paintShell(current,next,fraction,ms,picked,showAll) {
    fill.material.opacity = showAll ? .095 : .38;
    const ids = new Set();
    for (const frame of [...current,...next]) {
      for (const id of frame.tracks.keys()) if (ms >= eventTimes[id]) ids.add(id);
    }
    const visible = [...ids].sort((a,b)=>b-a);
    if (!showAll) visible.length = Math.min(visible.length,6);
    if (picked !== null && ids.has(picked) && !visible.includes(picked)) visible.push(picked);
    const tracks = [];
    count = 0;
    eventFaces = [];
    for (const id of visible) {
      const rows = current.map((p,k) => {
        const a = p.tracks.get(id), b = next[k].tracks.get(id);
        if (a && b) return interpolateTracers({event:id,tracer:a},{event:id,tracer:b},fraction).tracer;
        return fraction < .5 ? a : b;
      });
      const event = events[id], start = positions.length;
      shellGeometry(rows,latitudes,trackLon,r.at(-1)+.001,positions);
      if (positions.length === start) continue;
      eventFaces.push([id,positions.length/9]);
      for (const k of latitudeOrder[id]) if (rows[k]) {
        const region = tracerTarget(rows[k],{r,lon:trackLon,cme:event});
        if (!region) continue;
        const [x,,z] = region.point;
        region.point = latitudePoint(Math.hypot(x,z),Math.atan2(-z,x),latitudes[k]*DEG);
        const [cx,cy,cz] = region.point;
        for (let i=start; i<positions.length; i+=3) {
          region.extent = Math.max(region.extent,Math.hypot(
            coords[i]-cx,coords[i+1]-cy,coords[i+2]-cz));
        }
        tracks.push({id,event,region});
        break;
      }
    }
    upload(coords.subarray(0,count));
    shellSize = positions.length/9;
    return tracks;
  }
  return {
    layers(active,cmes) { fill.visible = active && cmes; },
    paintShell,
    hit(ray) {
      if (!fill.visible || !shellSize) return null;
      raycaster.ray.copy(ray);
      const hit = raycaster.intersectObject(fill,false)[0];
      if (!hit) return null;
      const event = eventFaces.find(([,end]) => hit.faceIndex < end);
      return event ? {id:event[0],distance:hit.distance} : null;
    },
    state:() => ({triangles:fill.visible ? shellSize : 0,verticalSpan,maxRadius,
      latitudes:latitudes.length,longitudes:trackLon.length,targetCrossings:meta.targetCrossings}),
  };
}
