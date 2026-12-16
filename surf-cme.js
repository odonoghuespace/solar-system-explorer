const get = async (name, type) => {
  const response = await fetch(`./data/${name}`);
  if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status}).`);
  return response[type]();
};

export async function openCME(domain) {
  const volume = domain === 'volume2024';
  const history = volume || domain === 'history';
  const prefix = volume ? 'surf-2024-shells/' : history ? 'surf-continuous/' : '';
  async function inflate(name) {
    const blob = await get(prefix+name,'blob');
    return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip')));
  }
  const [meta,events] = await Promise.all([
    get(`${prefix}${volume ? 'volume' : history ? 'detail' : `surf-cme-20130411-${domain}`}.json`,'json'),
    history ? inflate(volume ? 'events.json.gz' : 'detail-events.json.gz').then(r => r.json()) : null,
  ]);
  if (history) {
    if (volume ? meta.format !== 'surf-latitude-shells-v2' || meta.planeFormat !== 'delta-tracks-v3'
      : meta.format !== 'delta-log-u8-density-tracks-v3') throw new Error('Unknown archive data format.');
    meta.events = events;
  }
  const first = Date.parse(history ? meta.first : meta.event.firstObservedUtc);
  const boundary = history ? first : Date.parse(meta.event.innerBoundaryUtc);
  const last = history ? Date.parse(meta.last) : null;
  const times = history ? Array.from({length:meta.count},(_,i) => Math.round(Date.parse(meta.firstSample)+i*meta.sampleSeconds*1000))
    : meta.days.map(day => Math.round(boundary + day*86_400_000));
  // SURF inverts Carrington rotation numerically; remove sub-second roundoff
  // at the first output so the observed timestamp is always in coverage.
  if (Math.abs(times[0]-first) < 1000) times[0] = first;
  if (!Number.isFinite(first) || !Number.isFinite(boundary) || !times.every(Number.isFinite)) {
    throw new Error('No valid UTC timestamps for this CME.');
  }
  const nr = meta.r.length, nl = meta.lon.length;
  const ntl = history ? meta.trackLon.length : nl;
  const cells = nr*nl;
  const bytesPerFrame = 4*cells + 8*nl;
  const cache = new Map();
  const pending = new Map();
  const MAX_BLOCKS = 10;

  function decodeTracks(bytes, part) {
    const head = volume ? 0 : part.count*2*cells;
    const sizes = new Uint16Array(bytes,head,part.count);
    const body = new Uint8Array(bytes,head+2*part.count);
    const n = sizes.reduce((sum,len) => sum+len,0);
    if (body.length !== 8*n) throw new Error('Invalid archive track block.');
    const prev = new Uint32Array(events.length*ntl);
    let at = 0;
    return Array.from(sizes,len => {
      const rows = new Uint16Array(4*len);
      for (let i = 0; i < len; i++,at++) {
        const word = k => body[(2*k)*n+at] | body[(2*k+1)*n+at]<<8;
        const id = word(0), ray = word(1);
        if (id >= events.length || ray >= ntl) throw new Error('Invalid archive tracer index.');
        const key = id*ntl+ray, last = prev[key];
        const front = (word(2)+(last & 65535)) & 65535;
        const rear = (word(3)+(last >>> 16)) & 65535;
        prev[key] = front | rear<<16;
        rows.set([id,ray,front,rear],i*4);
      }
      return rows;
    });
  }

  function block(index) {
    if (cache.has(index)) {
      const bytes = cache.get(index);
      cache.delete(index);
      cache.set(index, bytes);
      return Promise.resolve(bytes);
    }
    if (!pending.has(index)) {
      const part = meta.chunks[index];
      const promise = inflate(volume ? 'blocks/'+part.file : part.file).then(r => r.arrayBuffer()).then(bytes => {
        if (volume) {
          const sizes = new Uint32Array(bytes,0,meta.latitudes.length);
          let offset = sizes.byteLength;
          const data = Array.from(sizes,size => {
            const plane = bytes.slice(offset,offset+size);
            offset += size;
            return decodeTracks(plane,part);
          });
          if (offset !== bytes.byteLength) throw new Error('Incomplete SURF latitude block.');
          if (cache.size >= 3) cache.delete(cache.keys().next().value);
          cache.set(index,data);
          return data;
        }
        if (!history && bytes.byteLength !== part.count*bytesPerFrame) throw new Error('Incomplete CME frame block.');
        const data = {bytes,tracks:history ? decodeTracks(bytes,part) : null};
        if (cache.size >= MAX_BLOCKS) cache.delete(cache.keys().next().value);
        cache.set(index,data);
        return data;
      }).finally(() => pending.delete(index));
      pending.set(index, promise);
    }
    return pending.get(index);
  }

  function historyFrame({bytes,tracks:decoded},part,index) {
    const field = start => {
      const source = new Uint8Array(bytes,start,cells), result = new Uint8Array(cells);
      for (let j = 0; j < nl; j++) {
        let sum = 0;
        for (let i = j; i < cells; i += nl) result[i] = sum = (sum + source[i]) & 255;
      }
      return result;
    };
    const ix = index-part.start, base = ix*cells;
    const tracks = frameTracks(decoded[ix]);
    return {speed:field(base),density:field(part.count*cells+base),tracks};
  }

  function frameTracks(raw) {
    const tracks = new Map();
    for (let p = 0; p < raw.length; p += 4) {
      const id = raw[p], j = raw[p+1];
      if (!tracks.has(id)) tracks.set(id,new Float32Array(2*ntl).fill(NaN));
      const tracer = tracks.get(id);
      tracer[j] = raw[p+2]*meta.trackStepAU;
      tracer[ntl+j] = raw[p+3] === 65535 ? NaN : raw[p+3]*meta.trackStepAU;
    }
    return tracks;
  }

  return {
    meta, first, boundary, last:last ?? times.at(-1), times, history, volume,
    async frame(index) {
      const k = Math.floor(index / meta.framesPerFile);
      const data = await block(k);
      const part = meta.chunks[k];
      const offset = (index-part.start)*bytesPerFrame;
      // Warm the neighbouring block when approaching either edge.
      const warm = volume ? 2 : 6;
      if (k+1 < meta.chunks.length && index % meta.framesPerFile >= meta.framesPerFile-warm) {
        void block(k+1).catch(() => {});
      }
      if (k > 0 && index % meta.framesPerFile < warm) void block(k-1).catch(() => {});
      if (volume) return data.map(plane => ({tracks:frameTracks(plane[index-part.start])}));
      if (history) return historyFrame(data,part,index);
      const {bytes} = data;
      return {
        speed: new Uint16Array(bytes, offset, cells),
        density: new Uint16Array(bytes, offset+2*cells, cells),
        tracer: new Float32Array(bytes, offset+4*cells, 2*nl),
      };
    },
  };
}

export function interpolateTracers(a, b, fraction) {
  if (a.event !== b.event || fraction === 0) return fraction < .5 ? a : b;
  const tracer = a.tracer.map((value,i) => Number.isFinite(value) && Number.isFinite(b.tracer[i])
    ? value+(b.tracer[i]-value)*fraction : fraction < .5 ? value : b.tracer[i]);
  return {tracer,event:a.event};
}

// Estimate translation of the front on each radial ray. The shift tapers away
// from the front to avoid moving the entire background with the highlighted CME.
export function radialMotion(a, b, radii, column) {
  const frontA = a.tracer[column], frontB = b.tracer[column];
  if (a.event < 0 || a.event !== b.event || !Number.isFinite(frontA+frontB) || frontB < frontA ||
      frontB >= radii.at(-1)) return null;
  return {frontA, frontB};
}

export function frameAtUtc(times, wanted) {
  if (wanted < times[0] || wanted > times.at(-1)) return -1;
  let lo = 0, hi = times.length;
  while (hi-lo > 1) {
    const mid = (lo+hi) >> 1;
    if (times[mid] <= wanted) lo = mid;
    else hi = mid;
  }
  return lo;
}

export const metric = {
  speed: { min: 350, max: 900, labels: ['350','km/s','900'] },
  density: { min: -4, max: 3, labels: ['0.0001','protons/cm³ (log)','1,000'] },
  scaled: { min: -1, max: 1.7, labels: ['0.1','n × (r/AU)²','50'] },
};

const tracerOrder = new WeakMap();

export function tracerSegments(tracer, meta, includeEdge=false) {
  const nl = meta.lon.length;
  const radialLimit = meta.r.at(-1) + (includeEdge ? .001 : -1e-5);
  const lon = meta.cme.gridLongitudeDeg*Math.PI/180;
  let sorted = tracerOrder.get(meta.cme);
  if (!sorted) {
    const angularDistance = meta.lon.map(phi => angleDelta(phi,lon));
    sorted = Array.from({length:nl},(_,j) => j).sort((a,b) => angularDistance[a]-angularDistance[b]);
    tracerOrder.set(meta.cme,sorted);
  }
  const result = [];
  const point = (r,j) => [r*Math.cos(meta.lon[j]), .00002, -r*Math.sin(meta.lon[j])];
  for (let side = 0; side < 2; side++) {
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i-1], b = sorted[i];
      const ra = tracer[side*nl+a], rb = tracer[side*nl+b];
      if (ra > 0 && rb > 0 && ra < radialLimit && rb < radialLimit) {
        result.push(...point(ra,a),...point(rb,b));
      }
    }
  }
  // Close the tracer outline on the first and last rays intersecting the CME.
  const both = sorted.filter(j => tracer[j]>0 && tracer[nl+j]>0);
  if (both.length > 1) {
    for (const j of [both[0],both.at(-1)]) {
      const front = tracer[j], back = tracer[nl+j];
      if (front < radialLimit && back < radialLimit) result.push(...point(front,j),...point(back,j));
    }
  }
  if (includeEdge && !result.length) {
    for (const j of sorted) {
      const front = tracer[j], back = tracer[nl+j] > 0 ? tracer[nl+j] : meta.r[0];
      if (front > back && front < radialLimit) result.push(...point(back,j),...point(front,j));
    }
  }
  return new Float32Array(result);
}

function angleDelta(a,b) {
  return Math.atan2(Math.sin(a-b),Math.cos(a-b));
}

export function tracerTarget(tracer, meta) {
  const nl = meta.lon.length, inner = meta.r[0], outer = meta.r.at(-1);
  const axis = meta.cme.gridLongitudeDeg*Math.PI/180;
  const rays = Array.from({length:nl}, (_,j) => {
    const front = Math.min(outer,tracer[j]);
    const rear = tracer[nl+j] > 0 ? Math.max(inner,tracer[nl+j]) : inner;
    return front > rear + 1e-5 ? {front,rear} : null;
  });
  let centre = -1;
  for (let j = 0; j < nl; j++) {
    if (rays[j] && (centre < 0 || Math.abs(angleDelta(meta.lon[j],axis)) <
      Math.abs(angleDelta(meta.lon[centre],axis)))) centre = j;
  }
  if (centre < 0) return null;
  // Stay inside the traced plasma, halfway from rear to front on the
  // closest occupied ray to the cone axis (a centroid can fall in the gap).
  const mid = (rays[centre].front+rays[centre].rear)/2;
  const phi = meta.lon[centre];
  let extent = .02;
  for (let j = 0; j < nl; j++) {
    if (!rays[j]) continue;
    for (const r of [rays[j].rear,rays[j].front]) {
      extent = Math.max(extent,Math.hypot(r*Math.cos(meta.lon[j])-mid*Math.cos(phi),
        r*Math.sin(meta.lon[j])-mid*Math.sin(phi)));
    }
  }
  return {
    point: [mid*Math.cos(phi),0,-mid*Math.sin(phi)], extent,
    contains(x,z) {
      const pos = (angleDelta(Math.atan2(-z,x),meta.lon[0])+2*Math.PI)%(2*Math.PI)*nl/(2*Math.PI);
      const nearest = Math.round(pos)%nl;
      if (!rays[nearest]) return false;
      const left = Math.floor(pos)%nl, right = (left+1)%nl, mix = pos-Math.floor(pos);
      const a = rays[left] ?? rays[nearest], b = rays[right] ?? rays[nearest];
      const r = Math.hypot(x,z);
      return r >= a.rear+(b.rear-a.rear)*mix && r <= a.front+(b.front-a.front)*mix;
    },
  };
}
