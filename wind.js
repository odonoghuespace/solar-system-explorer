import { parkerAzimuth } from './ephemeris.js';
import { openCME, frameAtUtc, metric, tracerSegments, tracerTarget } from './surf-cme.js';

export function makeWind(T, scene, auKm, onChange, clock) {
  const $ = id => document.getElementById(id);
  const group = new T.Group();
  group.visible = false;
  scene.add(group);
  const guides = new T.Group();
  group.add(guides);
  const material = new T.LineBasicMaterial({color:0x57c4b8, transparent:true,
    opacity:.43, depthWrite:false});
  for (let i = 0; i < 10; i++) {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(2049*3),3));
    const line = new T.Line(geometry,material);
    line.frustumCulled = false;
    guides.add(line);
  }
  let mode = 'off', oldSpeed, plasma = null;
  let domain = 'outer', generation = 0, cmeFrame = -1, modelPlaying = false, tickAt = 0;
  let cmeDay = null, requestedFrame = -1, cmePending = false;
  const cmeRuns = new Map();
  const cmeMeshes = new Map();
  const cmeCache = new Map();
  const outline = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({
    color:0xffd89a, transparent:true, opacity:1, depthWrite:false,
  }));
  outline.visible = false;
  outline.frustumCulled = false;
  outline.renderOrder = 1;
  group.add(outline);
  const colors = ['#19375a','#238c9a','#85c085','#f5c36b'].map(x => new T.Color(x));
  const color = new T.Color();
  const north = new T.Vector3(), anchor = new T.Vector3(), west = new T.Vector3();
  const cmeBasis = new T.Matrix4();
  const hitPoint = new T.Vector3(), inverse = new T.Quaternion();
  const plane = new T.Plane();
  const utc = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', day:'2-digit', month:'short',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'});

  function drawParker() {
    const speed = Number($('wind-speed').value);
    $('speed-value').textContent = `${speed} km/s`;
    if (speed === oldSpeed) return;
    oldSpeed = speed;
    for (const [i, line] of guides.children.entries()) {
      const attr = line.geometry.getAttribute('position');
      for (let j = 0; j < attr.count; j++) {
        const r = .08 + 31.92*j/(attr.count-1);
        const phi = parkerAzimuth(r, .08, speed, i * Math.PI/5, auKm);
        attr.setXYZ(j, r*Math.cos(phi), 0, -r*Math.sin(phi));
      }
      attr.needsUpdate = true;
    }
  }

  function colorAt(value, min=250, max=750) {
    const coord = Math.max(0, Math.min(3, (value-min)*3/(max-min)));
    const lo = Math.min(2, Math.floor(coord));
    return color.copy(colors[lo]).lerp(colors[lo+1],coord-lo);
  }

  function makeMesh(metadata) {
    const ni = metadata.r.length,nj = metadata.lon.length;
    const p = [], indices = [];
    for (let i = 0; i < ni; i++) {
      const r = metadata.r[i];
      for (let j = 0; j <= nj; j++) {
        const phi = metadata.lon[j%nj];
        p.push(r*Math.cos(phi),0,-r*Math.sin(phi));
        if (i < ni-1 && j < nj) {
          const a = i*(nj+1)+j, b = a+nj+1;
          indices.push(a,b,b+1,a,b+1,a+1);
        }
      }
    }
    const geometry = new T.BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position',new T.Float32BufferAttribute(p,3));
    geometry.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(p.length),3));
    const surface = new T.Mesh(geometry,new T.MeshBasicMaterial({vertexColors:true, side:T.DoubleSide,
      transparent:true, opacity:.68, depthWrite:false}));
    surface.visible = false;
    surface.renderOrder = -1;
    group.add(surface);
    return surface;
  }

  function writeLegend([min,unit,max]) {
    for (const [id, value] of [['legend-min',min],['legend-unit',unit],['legend-max',max]]) $(id).textContent=value;
  }

  function showCME(run, frame, k) {
    const {meta:m} = run;
    const field = $('cme-field').value, range = metric[field];
    writeLegend(range.labels);
    const surface = cmeMeshes.get(m.domain);
    const c = surface.geometry.getAttribute('color');
    const ni = m.r.length, nj = m.lon.length;
    for (let i = 0; i < ni; i++) {
      const compensation = field === 'scaled' ? 2*Math.log10(m.r[i]) : 0;
      for (let j = 0; j <= nj; j++) {
        const offset = i*nj+j%nj;
        const value = field === 'speed' ? frame.speed[offset]
          : m.densityLogZero + frame.density[offset]*m.densityLogStep + compensation;
        const v = colorAt(value,range.min,range.max);
        c.setXYZ(i*(nj+1)+j,v.r,v.g,v.b);
      }
    }
    c.needsUpdate = true;
    surface.visible = true;
    const positions = tracerSegments(frame.tracer,m);
    outline.geometry.dispose();
    outline.geometry = new T.BufferGeometry();
    outline.geometry.setAttribute('position',new T.BufferAttribute(positions,3));
    outline.visible = $('cme-tracer').checked && positions.length > 0;
    plasma = tracerTarget(frame.tracer,m);
    cmeFrame = k;
    cmeDay = m.days[k];
  }

  function currentCME() { return cmeCache.get(domain); }

  function visiblePlasma() {
    return mode === 'cme' && cmeMeshes.get(domain)?.visible ? plasma : null;
  }

  async function drawCME(k) {
    const run = currentCME();
    if (!run || mode !== 'cme') return;
    const token = ++generation;
    requestedFrame = k;
    cmePending = true;
    try {
      const frame = await run.frame(k);
      if (token === generation && mode === 'cme') showCME(run,frame,k);
    } catch (error) {
      if (token === generation) $('run-note').textContent = error.message;
    } finally {
      if (token === generation) {
        requestedFrame = -1;
        cmePending = false;
      }
    }
  }

  function syncCME(ms) {
    const run = currentCME();
    if (!run) return;
    const k = frameAtUtc(run.times, ms);
    const inRange = k >= 0;
    $('run-frame').value = inRange ? k : ms < run.first ? 0 : run.times.length-1;
    $('run-play').disabled = !inRange;
    $('run-value').textContent = inRange ? utc.format(ms) : '';
    $('run-note').textContent = !inRange ? 'Outside this run. Jump to 11 Apr 2013 or switch range.'
      : ms < run.boundary ? 'First seen 07:24 UTC. Model starts at 0.1 AU at 11:54 UTC.'
      : 'Observed CME · 743 km/s · 48° half-width';
    if (!inRange) {
      if (cmePending || cmeFrame !== -1) ++generation;
      cmePending = false;
      requestedFrame = cmeFrame = -1;
      cmeDay = null;
      setModelPlaying(false);
      cmeMeshes.get(domain).visible = false;
      outline.visible = false;
    } else if (k !== cmeFrame && k !== requestedFrame) {
      if (Math.abs(k-cmeFrame) > 1) {
        cmeMeshes.get(domain).visible = false;
        outline.visible = false;
        cmeFrame = -1;
        cmeDay = null;
      }
      void drawCME(k);
    } else if (k === cmeFrame && cmePending && k !== requestedFrame) {
      ++generation;
      cmePending = false;
      requestedFrame = -1;
    }
  }

  function setModelPlaying(play) {
    modelPlaying = play;
    tickAt = 0;
    $('run-play').setAttribute('aria-pressed',String(play));
    $('run-play').setAttribute('aria-label',play ? 'Pause model run' : 'Play model run');
    $('run-play').innerHTML = `<i data-lucide="${play ? 'pause' : 'play'}"></i>`;
    window.lucide?.createIcons();
  }

  async function chooseDomain(next, enterEvent=false) {
    domain = next;
    const token = ++generation;
    setModelPlaying(false);
    cmePending = true;
    cmeFrame = requestedFrame = -1;
    cmeDay = null;
    $('run-frame').disabled = true;
    $('run-play').disabled = true;
    $('cme-launch').disabled = true;
    $('cme-inner').setAttribute('aria-pressed',String(domain==='inner'));
    $('cme-outer').setAttribute('aria-pressed',String(domain==='outer'));
    $('run-value').textContent = '';
    $('run-note').textContent = 'Loading CME run...';
    outline.visible = false;
    for (const surface of cmeMeshes.values()) surface.visible = false;
    try {
      if (!cmeRuns.has(next)) cmeRuns.set(next,openCME(next).catch(error => {
        cmeRuns.delete(next);
        throw error;
      }));
      const run = await cmeRuns.get(next);
      if (token !== generation || mode !== 'cme') return;
      cmeCache.set(next,run);
      if (!cmeMeshes.has(next)) cmeMeshes.set(next,makeMesh(run.meta));
      $('run-frame').max = run.meta.days.length-1;
      $('run-frame').disabled = false;
      $('cme-launch').disabled = false;
      if (enterEvent && frameAtUtc(run.times,clock.now()) < 0) clock.seek(run.first);
      cmePending = false;
      syncCME(clock.now());
      onChange('cme', enterEvent);
    } catch (error) {
      if (token === generation) {
        cmePending = false;
        $('run-note').textContent = error.message;
      }
    }
  }

  $('wind-speed').oninput = drawParker;
  $('run-frame').oninput = () => {
    if (mode === 'cme') {
      const run = currentCME();
      if (run) clock.seek(run.times[Number($('run-frame').value)]);
    }
  };
  $('run-play').onclick = () => {
    const play = !modelPlaying;
    if (!modelPlaying && $('run-frame').value === $('run-frame').max) {
      $('run-frame').value = 0;
      $('run-frame').oninput();
    }
    if (play) clock.seek(clock.now());
    setModelPlaying(play);
  };
  $('cme-inner').onclick = () => { if (domain !== 'inner') void chooseDomain('inner'); };
  $('cme-outer').onclick = () => { if (domain !== 'outer') void chooseDomain('outer'); };
  $('cme-launch').onclick = () => {
    const run = currentCME();
    if (!run) return;
    setModelPlaying(false);
    clock.seek(run.first);
  };
  $('cme-field').onchange = () => {
    const run = currentCME();
    const k = run ? frameAtUtc(run.times,clock.now()) : -1;
    if (k >= 0) void drawCME(k);
  };
  $('cme-tracer').onchange = () => {
    outline.visible = mode === 'cme' && cmeMeshes.get(domain)?.visible && $('cme-tracer').checked &&
      (outline.geometry.getAttribute('position')?.count ?? 0) > 0;
  };
  $('wind-mode').onchange = async e => {
    mode = e.currentTarget.value;
    ++generation;
    setModelPlaying(false);
    $('parker-pane').hidden = mode !== 'parker';
    $('cme-pane').hidden = mode !== 'cme';
    guides.visible = mode === 'parker';
    group.visible = mode !== 'off';
    outline.visible = false;
    for (const surface of cmeMeshes.values()) surface.visible = false;
    if (mode === 'cme') {
      // Reopening the event always makes the full archive accessible.
      await chooseDomain('outer',true);
      return;
    }
    if (mode === 'parker') drawParker();
    onChange(mode);
  };
  return {
    get mode() { return mode; },
    get radius() { return currentCME()?.meta.r.at(-1) ?? 32; },
    get extent() { return visiblePlasma()?.extent ?? 0; },
    get waiting() { return mode === 'cme' && cmePending; },
    centre(out) {
      const active = visiblePlasma();
      return active ? out.fromArray(active.point).applyQuaternion(group.quaternion) : null;
    },
    hit(ray) {
      const active = visiblePlasma();
      if (!active) return Infinity;
      plane.set(hitPoint.set(0,1,0).applyQuaternion(group.quaternion),0);
      if (!ray.intersectPlane(plane,hitPoint)) return Infinity;
      const distance = ray.origin.distanceTo(hitPoint);
      hitPoint.applyQuaternion(inverse.copy(group.quaternion).invert());
      return active.contains(hitPoint.x,hitPoint.z) ? distance : Infinity;
    },
    get cmeState() {
      return { domain, frame:cmeFrame, day:cmeDay, playing:modelPlaying,
        frameUtc:currentCME()?.times[cmeFrame] ?? null,
        first:currentCME()?.first ?? null, last:currentCME()?.times.at(-1) ?? null,
        visible:mode === 'cme' && !!cmeMeshes.get(domain)?.visible,
        traceVertices:outline.visible ? outline.geometry.getAttribute('position').count : 0 };
    },
    stop() { if (modelPlaying) setModelPlaying(false); },
    tick(now) {
      if (!modelPlaying || (mode === 'cme' && cmePending) || now < tickAt) return;
      tickAt = now + (mode === 'cme' && domain === 'inner' ? 78 : 48);
      const k = Number($('run-frame').value);
      if (k >= Number($('run-frame').max)) {setModelPlaying(false); return;}
      $('run-frame').value = k+1;
      $('run-frame').oninput();
    },
    update(ms, sun) {
      if (mode === 'off' || !sun) return;
      north.fromArray(sun.north);
      const run = mode === 'cme' ? currentCME() : null;
      if (run) {
        // SURF's sidereal longitude zero is the initial Sun-Earth line.
        anchor.fromArray(clock.earthAt(run.first)).projectOnPlane(north).normalize();
        west.crossVectors(anchor,north);
        group.quaternion.setFromRotationMatrix(cmeBasis.makeBasis(anchor,north,west));
        syncCME(ms);
      } else {
        group.quaternion.setFromUnitVectors(anchor.set(0,1,0),north);
      }
    }
  };
}
