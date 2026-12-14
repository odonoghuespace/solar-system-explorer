const get = async (name, type) => {
  const response = await fetch(`./data/${name}`);
  if (!response.ok) throw new Error(`Could not load ${name} (HTTP ${response.status}).`);
  return response[type]();
};

export async function openCME(domain) {
  const meta = await get(`surf-cme-20130411-${domain}.json`, 'json');
  const boundary = Date.parse(meta.event.innerBoundaryUtc);
  const first = Date.parse(meta.event.firstObservedUtc);
  const times = meta.days.map(day => Math.round(boundary + day*86_400_000));
  // SURF inverts Carrington rotation numerically; remove sub-second roundoff
  // at the first output so the observed timestamp is always in coverage.
  if (Math.abs(times[0]-first) < 1000) times[0] = first;
  if (!Number.isFinite(first) || !Number.isFinite(boundary) || !times.every(Number.isFinite)) {
    throw new Error('No valid UTC timestamps for this CME.');
  }
  const nr = meta.r.length, nl = meta.lon.length;
  const cells = nr*nl;
  const bytesPerFrame = 4*cells + 8*nl;
  const cache = new Map();
  const pending = new Map();

  function block(index) {
    if (cache.has(index)) {
      const bytes = cache.get(index);
      cache.delete(index);
      cache.set(index, bytes);
      return Promise.resolve(bytes);
    }
    if (!pending.has(index)) {
      const part = meta.chunks[index];
      const promise = get(part.file, 'blob').then(async blob => {
        const decompressor = new DecompressionStream('gzip');
        const bytes = await new Response(blob.stream().pipeThrough(decompressor)).arrayBuffer();
        if (bytes.byteLength !== part.count*bytesPerFrame) throw new Error('Incomplete CME frame block.');
        if (cache.size >= 5) cache.delete(cache.keys().next().value);
        cache.set(index, bytes);
        return bytes;
      }).finally(() => pending.delete(index));
      pending.set(index, promise);
    }
    return pending.get(index);
  }

  return {
    meta, first, boundary, times,
    async frame(index) {
      const k = Math.floor(index / meta.framesPerFile);
      const bytes = await block(k);
      const offset = (index-meta.chunks[k].start)*bytesPerFrame;
      // Load the next block near its boundary while forward playback is still
      // reading cached frames. A failed prefetch is retried on demand.
      if (k+1 < meta.chunks.length && index % meta.framesPerFile > meta.framesPerFile-7) {
        void block(k+1).catch(() => {});
      }
      return {
        speed: new Uint16Array(bytes, offset, cells),
        density: new Uint16Array(bytes, offset+2*cells, cells),
        tracer: new Float32Array(bytes, offset+4*cells, 2*nl),
      };
    },
  };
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

export function tracerSegments(tracer, meta) {
  const nl = meta.lon.length;
  const radialLimit = meta.r.at(-1) - 1e-5;
  const lon = meta.cme.gridLongitudeDeg*Math.PI/180;
  const sorted = Array.from({length:nl}, (_,j) => j).sort((a,b) =>
    angleDelta(meta.lon[a],lon) - angleDelta(meta.lon[b],lon));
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
  return new Float32Array(result);
}

function angleDelta(a,b) {
  return Math.atan2(Math.sin(a-b),Math.cos(a-b));
}
