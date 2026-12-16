export const DAY = 86400;
export const DEG = Math.PI / 180;
export const EPOCH = Date.UTC(2000, 0, 1, 12);
export const START = Date.UTC(1950, 0, 1);
export const END = Date.UTC(2050, 11, 31, 23, 59, 59);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const wrap = (v, period) => ((v % period) + period) % period;

export function epochSeconds(ms, leap) {
  const utc = (ms - EPOCH) / 1000;
  let delta = 9; // SPICE's pre-1972 convention, not historical UT1.
  for (const [seconds, since] of leap) {
    if (utc < since) break;
    delta = seconds;
  }
  const tt = utc + 32.184 + delta;
  const g = 6.239996 + 1.99096871e-7 * tt;
  return tt + .001657 * Math.sin(g + .01671 * Math.sin(g));
}

export const chunkYear = ms => {
  const year = new Date(ms).getUTCFullYear();
  return Math.floor(year / 5) * 5;
};

export const toWorld = ([x, y, z]) => [x, z, -y];
const poly = (values, x) => values.reduceRight((y, v) => y*x + v, 0);

export function attitude(o, et, equatorialToEcliptic) {
  if (!o) return null;
  const t = et / (DAY * 36525);
  const d = et / DAY;
  const phases = [];
  for (let i = 0; i < o.phase.length; i += o.phaseDegree + 1) {
    phases.push(wrap(poly(o.phase.slice(i, i + o.phaseDegree + 1), t), 360) * DEG);
  }
  const terms = (coefficients, fn) =>
    coefficients.reduce((sum, v, i) => sum + v * fn(phases[i]), 0);
  const ra = wrap(poly(o.ra, t) + terms(o.raTerms, Math.sin), 360) * DEG;
  const dec = (poly(o.dec, t) + terms(o.decTerms, Math.cos)) * DEG;
  const pm = wrap(poly(o.pm, d) + terms(o.pmTerms, Math.sin), 360) * DEG;
  const north = [Math.cos(dec)*Math.cos(ra), Math.cos(dec)*Math.sin(ra), Math.sin(dec)];
  const node = [-Math.sin(ra), Math.cos(ra), 0];
  const east90 = [-Math.sin(dec)*Math.cos(ra), -Math.sin(dec)*Math.sin(ra), Math.cos(dec)];
  const prime = node.map((x, i) => x * Math.cos(pm) + east90[i] * Math.sin(pm));
  const east = node.map((x, i) => -x * Math.sin(pm) + east90[i] * Math.cos(pm));
  const convert = v => toWorld(equatorialToEcliptic.map(row => row.reduce((sum, x, i) => sum+x*v[i], 0)));
  return { north: convert(north), prime: convert(prime), east: convert(east),
    retrograde: o.pm[1] < 0, meridian: pm / DEG };
}

export function sample(series, values, et) {
  if (!series) return null;
  const { offset, count, start, step, degree } = series;
  const time = (et - start) / step;
  if (time < -1e-8 || time > count + 1e-8) return null;
  const piece = clamp(Math.floor(time), 0, count-1);
  const z = 2 * (time - piece) - 1;
  const base = offset + piece * (degree+1) * 3;
  // Clenshaw evaluation without constructing polynomial powers.
  return [0, 1, 2].map(axis => {
    let next = 0, further = 0;
    for (let n = degree; n > 0; n--) {
      const b = 2*z*next - further + values[base+n*3+axis];
      further = next;
      next = b;
    }
    return z*next - further + values[base+axis];
  });
}

async function get(url, type) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status})`);
  return response[type]();
}

export async function loadPack(name, version='') {
  const [index, binary] = await Promise.all([
    get(`./data/${name}.json${version}`, 'json'), get(`./data/${name}.bin${version}`, 'arrayBuffer')
  ]);
  const data = name === 'planets' ? new Float64Array(binary) : new Float32Array(binary);
  for (const s of Object.values(index)) {
    if (s.offset + s.count * (s.degree+1) * 3 > data.length) {
      throw new Error(`Incomplete ephemeris pack: ${name}`);
    }
  }
  return { index, data };
}

export function packPosition(pack, id, et) {
  return pack ? sample(pack.index[id], pack.data, et) : null;
}

export function orbitalBounds(start, end, period, et) {
  const a = clamp(et-period/2, start, Math.max(start, end-period));
  return [a, Math.min(end, a+period)];
}

export function parkerAzimuth(rAU, sourceAU, speed, azimuth, auKm) {
  const omega = 2 * Math.PI / (25.38 * DAY);
  return azimuth - omega * (rAU-sourceAU) * auKm / speed;
}
