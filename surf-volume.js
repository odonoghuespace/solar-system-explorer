import { DEG } from './ephemeris.js';
import { interpolateTracers, tracerTarget } from './surf-cme.js?v=2024-volume-2';

export function latitudePoint(r, phi, lat) {
  const p = r*Math.cos(lat);
  return [p*Math.cos(phi),r*Math.sin(lat),-p*Math.sin(phi)];
}

export function shellGeometry(rows, latitudes, longitudes, outer) {
  const nl = longitudes.length, nk = rows.length;
  const positions = [], edges = [];
  const valid = (k,j,side) => {
    const r = rows[k]?.[j+side*nl];
    return Number.isFinite(r) && r > 0 && r <= outer;
  };
  const point = (k,j,side) => latitudePoint(rows[k][j+side*nl],longitudes[j],latitudes[k]*DEG);
  const quad = (a,b,c,d) => positions.push(...a,...b,...d,...a,...d,...c);
  const cell = (k,j,side) => {
    const next = (j+1)%nl;
    return valid(k,j,side) && valid(k,next,side) && valid(k+1,j,side) && valid(k+1,next,side);
  };
  for (let side=0; side<2; side++) {
    for (let k=0; k<nk; k++) for (let j=0; j<nl; j++) {
      if (!valid(k,j,side)) continue;
      const next = (j+1)%nl;
      if (valid(k,next,side)) edges.push(...point(k,j,side),...point(k,next,side));
      if (valid(k+1,j,side)) {
        if (j % 8 === 0 || !valid(k,next,side) || !valid(k+1,next,side)) {
          edges.push(...point(k,j,side),...point(k+1,j,side));
        }
        if (cell(k,j,side)) quad(point(k,j,side),point(k,next,side),point(k+1,j,side),point(k+1,next,side));
      }
    }
  }
  // Join the front and back only on the measured perimeter of each patch.
  const paired = (k,j) => cell(k,j,0) && cell(k,j,1);
  const join = (k,j,l,m) => quad(point(k,j,0),point(l,m,0),point(k,j,1),point(l,m,1));
  for (let k=0; k<nk-1; k++) for (let j=0; j<nl; j++) {
    if (!paired(k,j)) continue;
    const next = (j+1)%nl;
    if (!paired(k-1,j)) join(k,j,k,next);
    if (!paired(k+1,j)) join(k+1,j,k+1,next);
    if (!paired(k,(j+nl-1)%nl)) join(k,j,k+1,j);
    if (!paired(k,next)) join(k,next,k+1,next);
  }
  return {positions,edges};
}

export function makeVolume(T, group, meta, colorAt) {
  const wind = new T.Group(), shell = new T.Group();
  wind.visible = shell.visible = false;
  group.add(wind,shell);
  const {r,lon,latitudes,trackLon,events} = meta;
  const nr = r.length,nl = lon.length;
  const planes = latitudes.map(lat => {
    const pos = [], ix = [];
    for (let i=0; i<nr; i++) for (let j=0; j<=nl; j++) {
      pos.push(...latitudePoint(r[i],lon[j%nl],lat*DEG));
      if (i < nr-1 && j < nl) {
        const a = i*(nl+1)+j,b = a+nl+1;
        ix.push(a,b,b+1,a,b+1,a+1);
      }
    }
    const g = new T.BufferGeometry();
    g.setIndex(ix);
    g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
    g.setAttribute('color',new T.BufferAttribute(new Float32Array(pos.length),3).setUsage(T.DynamicDrawUsage));
    const material = new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,
      transparent:true,depthWrite:false,opacity:.18});
    material.forceSinglePass = true;
    const mesh = new T.Mesh(g,material);
    mesh.renderOrder = -1;
    wind.add(mesh);
    return mesh;
  });
  const fill = new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
    color:0xffbd63,side:T.DoubleSide,transparent:true,opacity:.105,depthWrite:false,
  }));
  fill.material.forceSinglePass = true;
  fill.frustumCulled = false;
  const grid = new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({
    color:0xffda99,transparent:true,opacity:.24,depthWrite:false,
  }));
  grid.frustumCulled = false;
  fill.renderOrder = 1;
  grid.renderOrder = 2;
  shell.add(fill,grid);
  const raycaster = new T.Raycaster();
  let eventFaces = [], windLevels = 0, shellSize = 0, verticalSpan = 0;

  function upload(object,data) {
    const g = object.geometry;
    let a = g.getAttribute('position');
    if (!a || a.array.length < data.length) {
      g.dispose();
      a = new T.BufferAttribute(new Float32Array(data.length*2),3).setUsage(T.DynamicDrawUsage);
      g.setAttribute('position',a);
    }
    a.array.set(data);
    a.needsUpdate = true;
    g.setDrawRange(0,data.length/3);
    g.boundingSphere = new T.Sphere(new T.Vector3(),r.at(-1));
  }
  function layers(active,flow,cmes,which) {
    wind.visible = active && flow;
    shell.visible = active && cmes;
    windLevels = 0;
    for (let i=0; i<planes.length; i++) {
      const plane = planes[i];
      plane.visible = which === 'all' || latitudes[i] === Number(which);
      plane.material.opacity = which === 'all' ? .23 : .70;
      if (wind.visible && plane.visible) windLevels++;
    }
  }
  function paintWind(current,next,fraction,field,range,which) {
    const speed = field === 'speed';
    for (let k=0; k<planes.length; k++) {
      if (which !== 'all' && latitudes[k] !== Number(which)) continue;
      const attr = planes[k].geometry.getAttribute('color');
      const a = speed ? current[k].speed : current[k].density;
      const b = speed ? next[k].speed : next[k].density;
      const n = nr*nl;
      for (let p=0; p<n; p++) {
        const i = Math.floor(p/nl),j = p%nl;
        const v = a[p]+fraction*(b[p]-a[p]);
        const physical = speed ? 10**(meta.speedLogZero+v*meta.speedLogStep)
          : meta.densityLogZero+v*meta.densityLogStep+(field === 'scaled' ? 2*Math.log10(r[i]) : 0);
        const c = colorAt(physical,range.min,range.max);
        attr.setXYZ(i*(nl+1)+j,c.r,c.g,c.b);
        if (j === 0) attr.setXYZ(i*(nl+1)+nl,c.r,c.g,c.b);
      }
      attr.needsUpdate = true;
    }
  }

  function paintShell(current,next,fraction,ms,picked,showAll) {
    const rowsById = new Map();
    for (let k=0; k<latitudes.length; k++) {
      for (const id of new Set([...current[k].tracks.keys(),...next[k].tracks.keys()])) {
        if (ms < Date.parse(events[id].injection)) continue;
        const a = current[k].tracks.get(id),b = next[k].tracks.get(id);
        const trace = a && b ? interpolateTracers({event:id,tracer:a},{event:id,tracer:b},fraction).tracer
          : fraction < .5 ? a : b;
        if (!trace) continue;
        if (!rowsById.has(id)) rowsById.set(id,Array(latitudes.length));
        rowsById.get(id)[k] = trace;
      }
    }
    const positions = [],edges = [],tracks = [];
    eventFaces = [];
    const ids = [...rowsById.keys()];
    // Show the last several launches by default; the outer heliosphere can
    // otherwise contain dozens of overlapping shells from earlier months.
    const visible = showAll ? ids : ids.sort((a,b) => b-a).slice(0,6);
    if (picked !== null && rowsById.has(picked) && !visible.includes(picked)) visible.push(picked);
    for (const id of visible) {
      const rows = rowsById.get(id);
      const event = events[id], parts = shellGeometry(rows,latitudes,trackLon,r.at(-1)-.001);
      for (const x of parts.positions) positions.push(x);
      for (const x of parts.edges) edges.push(x);
      if (parts.positions.length) eventFaces.push([id, positions.length/9]);
      const ordered = latitudes.map((lat,k) => k).sort((a,b) =>
        Math.abs(latitudes[a]-event.lat)-Math.abs(latitudes[b]-event.lat));
      for (const k of ordered) if (rows[k]) {
        const region = tracerTarget(rows[k],{r,lon:trackLon,cme:event});
        if (!region) continue;
        const [x,,z] = region.point;
        region.point = latitudePoint(Math.hypot(x,z),Math.atan2(-z,x),latitudes[k]*DEG);
        const [cx,cy,cz] = region.point;
        for (let i=0; i<parts.positions.length; i+=3) {
          region.extent = Math.max(region.extent,Math.hypot(
            parts.positions[i]-cx,parts.positions[i+1]-cy,parts.positions[i+2]-cz));
        }
        tracks.push({id,event,region});
        break;
      }
    }
    upload(fill,positions);
    upload(grid,edges);
    shellSize = positions.length/9;
    let high = 0,low = 0;
    for (let i=1; i<positions.length; i+=3) {
      high = Math.max(high,positions[i]);
      low = Math.min(low,positions[i]);
    }
    verticalSpan = high-low;
    return tracks;
  }
  return {
    layers,paintWind,paintShell,
    hit(ray) {
      if (!shell.visible || !shellSize) return null;
      raycaster.ray.copy(ray);
      const hit = raycaster.intersectObject(fill,false)[0];
      if (!hit) return null;
      const event = eventFaces.find(([,end]) => hit.faceIndex < end);
      return event ? {id:event[0],distance:hit.distance} : null;
    },
    state:() => ({windLevels,triangles:shell.visible ? shellSize : 0,verticalSpan,
      latitudes:latitudes.length,traceVertices:shell.visible ? grid.geometry.drawRange.count : 0}),
  };
}
