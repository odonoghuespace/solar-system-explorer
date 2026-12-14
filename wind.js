import { parkerAzimuth } from './ephemeris.js';
import { openCME, nearestFrame, metric, tracerSegments } from './surf-cme.js';

export function makeWind(T, scene, auKm, onChange, notice) {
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
  let mode = 'off', meta, data, mesh, loading, oldSpeed, oldFrame = -1;
  let domain = 'outer', generation = 0, cmeFrame = -1, modelPlaying = false, tickAt = 0;
  let cmeDay = 30, cmePending = false;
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

  function drawSurf() {
    if (!meta) return;
    const k = Number($('run-frame').value);
    $('run-value').textContent = `Day ${meta.days[k].toFixed(2)}`;
    if (k === oldFrame) return;
    oldFrame = k;
    const c = mesh.geometry.getAttribute('color');
    const ni = meta.r.length, nj = meta.lon.length;
    for (let i = 0; i < ni; i++) {
      for (let j = 0; j <= nj; j++) {
        const v = colorAt(data[(k*ni+i)*nj+j%nj]);
        c.setXYZ(i*(nj+1)+j,v.r,v.g,v.b);
      }
    }
    c.needsUpdate = true;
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

  async function prepare() {
    const [a,b] = await Promise.all([fetch('./data/surf.json'),fetch('./data/surf.bin')]);
    if (!a.ok || !b.ok) throw new Error('SURF run data could not be loaded.');
    const [metadata, binary] = await Promise.all([a.json(),b.arrayBuffer()]);
    const ni = metadata.r.length,nj = metadata.lon.length;
    if (binary.byteLength !== 2*ni*nj*metadata.days.length) throw new Error('SURF data are incomplete.');
    data = new Uint16Array(binary);
    mesh = makeMesh(metadata);
    meta = metadata;
  }

  function showExample() {
    mesh.visible = true;
    const metadata = meta;
    writeLegend(['250','km/s','750']);
    $('run-frame').disabled = false;
    $('run-frame').max = metadata.days.length-1;
    $('run-note').textContent = `SURF ${metadata.version} · synthetic boundary`;
    drawSurf();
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
    cmeFrame = k;
    cmeDay = m.days[k];
    $('run-value').textContent = cmeDay < 0
      ? `−${Math.abs(cmeDay).toFixed(2)} d`
      : `+${cmeDay.toFixed(2)} d`;
    $('run-note').textContent = 'Synthetic 850 km/s CME · 60° cone';
  }

  function currentCME() { return cmeCache.get(domain); }

  async function drawCME(k) {
    const run = currentCME();
    if (!run || mode !== 'cme') return;
    const token = ++generation;
    cmePending = true;
    try {
      const frame = await run.frame(k);
      if (token === generation && mode === 'cme') showCME(run,frame,k);
    } catch (error) {
      if (token === generation) $('run-note').textContent = error.message;
    } finally {
      if (token === generation) cmePending = false;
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

  async function chooseDomain(next, jumpCamera=true) {
    const previousDays = cmeDay;
    domain = next;
    const token = ++generation;
    setModelPlaying(false);
    cmePending = true;
    cmeFrame = -1;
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
      // If the event has passed 2 AU, enter the high-resolution run near launch.
      const day = next === 'inner' && previousDays > run.meta.days.at(-1) ? 1 : previousDays;
      const k = nearestFrame(run.meta.days,day);
      $('run-frame').value = k;
      await drawCME(k);
      if (mode !== 'cme' || domain !== next) return;
      $('run-frame').disabled = false;
      $('run-play').disabled = false;
      $('cme-launch').disabled = false;
      if (jumpCamera) onChange('cme');
    } catch (error) {
      if (token === generation) {
        cmePending = false;
        $('run-note').textContent = error.message;
      }
    }
  }

  $('wind-speed').oninput = drawParker;
  $('run-frame').oninput = () => {
    if (mode === 'cme') void drawCME(Number($('run-frame').value));
    else drawSurf();
  };
  $('run-play').onclick = () => {
    if (!modelPlaying && $('run-frame').value === $('run-frame').max) {
      $('run-frame').value = 0;
      $('run-frame').oninput();
    }
    setModelPlaying(!modelPlaying);
  };
  $('cme-inner').onclick = () => { if (domain !== 'inner') void chooseDomain('inner'); };
  $('cme-outer').onclick = () => { if (domain !== 'outer') void chooseDomain('outer'); };
  $('cme-launch').onclick = () => {
    const run = currentCME();
    if (!run) return;
    setModelPlaying(false);
    const k = nearestFrame(run.meta.days,0);
    $('run-frame').value = k;
    void drawCME(k);
  };
  $('cme-field').onchange = () => void drawCME(Number($('run-frame').value));
  $('cme-tracer').onchange = () => {
    outline.visible = mode === 'cme' && $('cme-tracer').checked &&
      (outline.geometry.getAttribute('position')?.count ?? 0) > 0;
  };
  let exampleFrame = 0;
  $('wind-mode').onchange = async e => {
    if (mode === 'surf') exampleFrame = Number($('run-frame').value);
    mode = e.currentTarget.value;
    ++generation;
    setModelPlaying(false);
    $('parker-pane').hidden = mode !== 'parker';
    $('surf-pane').hidden = mode !== 'surf' && mode !== 'cme';
    $('cme-controls').hidden = mode !== 'cme';
    $('cme-launch').hidden = mode !== 'cme';
    guides.visible = mode === 'parker';
    group.visible = mode !== 'off';
    outline.visible = false;
    if (mesh) mesh.visible = false;
    for (const surface of cmeMeshes.values()) surface.visible = false;
    if (mode === 'cme') {
      await chooseDomain(domain);
      return;
    }
    if (mode === 'parker') drawParker();
    if (mode === 'surf') {
      $('run-note').textContent = 'Loading SURF example...';
      try {
        if (!meta) {
          loading ??= prepare();
          await loading;
        }
        if (mode !== 'surf') return;
        $('run-frame').max = meta.days.length-1;
        $('run-frame').value = exampleFrame;
        $('run-play').disabled = false;
        showExample();
      } catch (error) {
        $('run-note').textContent = error.message;
        loading = null;
        notice(error.message);
      }
    }
    onChange(mode);
  };
  return {
    get mode() { return mode; },
    get ready() { return !!meta; },
    get radius() { return mode === 'cme' ? (currentCME()?.meta.r.at(-1) ?? 32) : 2; },
    get cmeState() {
      return { domain, frame:cmeFrame, day:cmeDay, playing:modelPlaying,
        traceVertices:outline.visible ? outline.geometry.getAttribute('position').count : 0 };
    },
    tick(now) {
      if (!modelPlaying || (mode === 'cme' && cmePending) || now < tickAt) return;
      tickAt = now + (mode === 'cme' && domain === 'inner' ? 78 : 48);
      const k = Number($('run-frame').value);
      if (k >= Number($('run-frame').max)) {setModelPlaying(false); return;}
      $('run-frame').value = k+1;
      $('run-frame').oninput();
    },
    update(_et, sun) {
      if (mode === 'off' || !sun) return;
      group.quaternion.setFromUnitVectors(new T.Vector3(0,1,0), new T.Vector3(...sun.north));
    }
  };
}
