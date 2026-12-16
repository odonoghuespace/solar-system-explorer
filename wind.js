import { DAY, parkerAzimuth, wrap } from './ephemeris.js';
import { openCME, frameAtUtc, metric, tracerSegments, tracerTarget, interpolateTracers, radialMotion } from './surf-cme.js?v=2024-volume-2';
import { makeVolume } from './surf-volume.js?v=2024-volume-2';

export function makeWind(T, scene, auKm, onChange, clock) {
  const $ = id => document.getElementById(id);
  const group = new T.Group();
  group.visible = false;
  scene.add(group);
  const guides = new T.Group();
  group.add(guides);
  const parkerSource = .08, parkerSpan = 31.92, tracersPerArm = 17;
  const material = new T.LineBasicMaterial({color:0x57c4b8, transparent:true,
    opacity:.43, depthWrite:false});
  for (let i = 0; i < 10; i++) {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.BufferAttribute(new Float32Array(2049*3),3));
    const line = new T.Line(geometry,material);
    line.frustumCulled = false;
    guides.add(line);
  }
  const flowGeometry = new T.BufferGeometry();
  const flow = new T.BufferAttribute(new Float32Array(guides.children.length*tracersPerArm*3),3);
  const flowColors = new T.BufferAttribute(new Float32Array(flow.array.length),3);
  flowGeometry.setAttribute('position',flow);
  flowGeometry.setAttribute('color',flowColors);
  const tracers = new T.Points(flowGeometry,new T.PointsMaterial({ vertexColors:true, size:3,
    sizeAttenuation:false, transparent:true, depthWrite:false }));
  tracers.frustumCulled = false;
  tracers.renderOrder = 1;
  guides.add(tracers);
  let mode = 'off', oldSpeed, plasma = null;
  let domain = 'outer', generation = 0, cmeFrame = -1, modelPlaying = false;
  let cmeDay = null, requestedFrame = -1, failedFrame = -1, cmePending = false;
  let samplePair = null, paintedFraction = NaN, paintedField;
  let activeTracks = [], preferredTrack = null, pickedTrack = null;
  let parkerTime = 0, parkerPhase = 0, parkerTravel = 0, parkerEpoch;
  const cmeRuns = new Map();
  const cmeMeshes = new Map();
  const cmeCache = new Map();
  let volumeView = null, paintedLat, paintedCmes;
  const outline = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({
    color:0xffd89a, transparent:true, opacity:1, depthWrite:false,
  }));
  outline.visible = false;
  outline.frustumCulled = false;
  outline.renderOrder = 1;
  let outlineBuffer = new T.BufferAttribute(new Float32Array(0),3);
  group.add(outline);
  const colors = ['#19375a','#238c9a','#85c085','#f5c36b'].map(x => new T.Color(x));
  const archiveSpeed = {min:250,max:1400,labels:['250','km/s','1,400']};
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
    const seconds = (parkerTime-parkerEpoch)/1000;
    parkerPhase = wrap(seconds/(25.38*DAY),1)*2*Math.PI;
    parkerTravel = wrap(seconds*speed/auKm,parkerSpan);
    guides.rotation.y = parkerPhase;
    const arms = guides.children.length-1;
    if (speed !== oldSpeed) {
      oldSpeed = speed;
      for (let i = 0; i < arms; i++) {
        const attr = guides.children[i].geometry.getAttribute('position');
        for (let j = 0; j < attr.count; j++) {
          const r = parkerSource + parkerSpan*j/(attr.count-1);
          const phi = parkerAzimuth(r,parkerSource,speed,i*2*Math.PI/arms,auKm);
          attr.setXYZ(j,r*Math.cos(phi),0,-r*Math.sin(phi));
        }
        attr.needsUpdate = true;
      }
    }
    // Rotation cancels the change in each particle's spiral azimuth as it
    // moves outwards: the guide winds up, but its plasma travels radially.
    for (let i = 0; i < arms; i++) {
      for (let j = 0; j < tracersPerArm; j++) {
        const r = parkerSource + wrap(parkerTravel+parkerSpan*(j+i/arms)/tracersPerArm,parkerSpan);
        const phi = parkerAzimuth(r,parkerSource,speed,i*2*Math.PI/arms,auKm);
        const idx = i*tracersPerArm+j;
        flow.setXYZ(idx,r*Math.cos(phi),.00005,-r*Math.sin(phi));
        const fade = Math.min(1,(r-parkerSource)*8,(parkerSource+parkerSpan-r)*2);
        flowColors.setXYZ(idx,.42*fade,.94*fade,.81*fade);
      }
    }
    flow.needsUpdate = flowColors.needsUpdate = true;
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

  function cmeReady() { return mode === 'cme' && cmeFrame >= 0; }

  function updateCmeLayers() {
    const ready = cmeReady(), flow = $('cme-flow').checked;
    const surface = cmeMeshes.get(domain);
    if (surface) surface.visible = ready && flow;
    outline.visible = ready && $('cme-tracer').checked &&
      domain !== 'volume2024' &&
      Number.isFinite(outline.geometry.drawRange.count) && outline.geometry.drawRange.count > 0;
    volumeView?.layers(ready && domain === 'volume2024',flow,$('cme-tracer').checked,$('cme-lat').value);
    $('cme-legend').dataset.muted = String(!flow);
    $('cme-field').disabled = !flow;
  }

  function showCME(run, frame, k, next=frame, fraction=0) {
    const {meta:m} = run;
    const field = $('cme-field').value, range = run.history && field === 'speed' ? archiveSpeed : metric[field];
    const showFlow = $('cme-flow').checked;
    writeLegend(range.labels);
    if (run.volume) {
      if (showFlow) volumeView.paintWind(frame,next,fraction,field,range,$('cme-lat').value);
      activeTracks = volumeView.paintShell(frame,next,fraction,clock.now(),pickedTrack,$('cme-events').value === 'all');
      preferredTrack = activeTracks.reduce((best,t) =>
        !best || Date.parse(t.event.injection)>Date.parse(best.event.injection) ? t : best,null);
      cmeFrame = k;
      cmeDay = (run.times[k]-run.first)/(DAY*1000);
      updateCmeLayers();
      return;
    }
    const surface = cmeMeshes.get(m.domain);
    const c = surface.geometry.getAttribute('color');
    const ni = m.r.length, nj = m.lon.length;
    const speed = field === 'speed', a = speed ? frame.speed : frame.density, b = speed ? next.speed : next.density;
    const step = (m.r.at(-1)-m.r[0])/(ni-1);
    const interpolate = (values, row, j) => {
      const x = Math.min(ni-1,Math.max(0,row)), lo = Math.floor(x);
      const v = values[lo*nj+j];
      return lo+1 < ni ? v+(values[(lo+1)*nj+j]-v)*(x-lo) : v;
    };
    const tracks = [];
    if (run.history) {
      const ids = new Set([...frame.tracks.keys(),...next.tracks.keys()]);
      for (const id of ids) {
        const event = m.events[id];
        if (clock.now() < Date.parse(event.injection)) continue;
        const a = {event:id,tracer:frame.tracks.get(id)}, b = {event:id,tracer:next.tracks.get(id)};
        const trace = !a.tracer ? (fraction >= .5 ? b : null) : !b.tracer ? (fraction < .5 ? a : null)
          : interpolateTracers(a,b,fraction);
        if (!trace) continue;
        const tm = {...m,lon:m.trackLon,cme:event};
        tracks.push({id,event,a,b,trace,region:tracerTarget(trace.tracer,tm),lines:tracerSegments(trace.tracer,tm,true)});
      }
    }
    const ratio = run.history ? m.trackLon.length/nj : 1;
    const shifts = new Float32Array(ni);
    for (let j = 0; showFlow && j <= nj; j++) {
      const col = j%nj;
      shifts.fill(0);
      if (run.history && fraction > 0) {
        for (const {a,b} of tracks) {
          if (!a.tracer || !b.tracer) continue;
          let moving = null;
          for (let d = 0; d < ratio; d++) {
            const ray = radialMotion(a,b,m.r,col*ratio+d);
            if (ray && (!moving || ray.frontA > moving.frontA)) moving = ray;
          }
          if (!moving) continue;
          const dr = moving.frontB-moving.frontA, front = moving.frontA+dr*fraction;
          const width = Math.max(.5,2*dr);
          const first = Math.max(0,Math.ceil((front-width-m.r[0])/step));
          const last = Math.min(ni-1,Math.floor((front+width-m.r[0])/step));
          for (let i = first; i <= last; i++) {
            shifts[i] = Math.max(shifts[i],dr/step*(1-Math.abs(m.r[i]-front)/width));
          }
        }
      }
      for (let i = 0; i < ni; i++) {
        const r = m.r[i];
        const compensation = field === 'scaled' ? 2*Math.log10(r) : 0;
        const offset = i*nj+col;
        let sample = a[offset];
        if (fraction > 0) {
          const shift = shifts[i];
          if (shift > 0) {
            sample = (1-fraction)*interpolate(a,i-shift*fraction,col) + fraction*interpolate(b,i+shift*(1-fraction),col);
          } else sample += (b[offset]-sample)*fraction;
        }
        const value = speed ? run.history ? 10**(m.speedLogZero+sample*m.speedLogStep) : sample
          : m.densityLogZero + sample*m.densityLogStep + compensation;
        const v = colorAt(value,range.min,range.max);
        c.setXYZ(i*(nj+1)+j,v.r,v.g,v.b);
      }
    }
    if (showFlow) c.needsUpdate = true;
    activeTracks = tracks;
    preferredTrack = tracks.filter(t => t.region).reduce((best,t) =>
      !best || Date.parse(t.event.injection) > Date.parse(best.event.injection) ? t : best,null);
    const positions = run.history ? new Float32Array(tracks.reduce((sum,t) => sum+t.lines.length,0))
      : tracerSegments(frame.tracer,m);
    if (run.history) {
      let offset = 0;
      for (const t of tracks) {positions.set(t.lines,offset); offset += t.lines.length;}
    }
    if (positions.length > outlineBuffer.array.length) {
      outline.geometry.dispose();
      outline.geometry = new T.BufferGeometry();
      outlineBuffer = new T.BufferAttribute(new Float32Array(Math.max(positions.length,outlineBuffer.array.length*2)),3);
      outlineBuffer.setUsage(T.DynamicDrawUsage);
      outline.geometry.setAttribute('position',outlineBuffer);
    }
    outlineBuffer.array.set(positions);
    outlineBuffer.needsUpdate = true;
    outline.geometry.setDrawRange(0,positions.length/3);
    plasma = run.history ? null : tracerTarget(frame.tracer,m);
    cmeFrame = k;
    cmeDay = run.history ? (run.times[k]-run.first)/(DAY*1000) : m.days[k];
    updateCmeLayers();
  }

  function currentCME() { return cmeCache.get(domain); }

  function highlightedEvent(run) {
    if (!run?.history || !samplePair) return null;
    return (pickedTrack === null ? preferredTrack : activeTracks.find(t => t.id === pickedTrack))?.event ??
      (pickedTrack === null ? null : run.meta.events[pickedTrack]);
  }

  function visiblePlasma() {
    if (!cmeReady()) return null;
    if (!currentCME()?.history) return plasma;
    return (pickedTrack === null ? preferredTrack : activeTracks.find(t => t.id === pickedTrack))?.region ?? null;
  }

  async function drawCME(k) {
    const run = currentCME();
    if (!run || mode !== 'cme') return;
    const token = ++generation;
    requestedFrame = k;
    cmePending = true;
    try {
      const [frame,next] = run.history ? await Promise.all([run.frame(k),run.frame(Math.min(k+1,run.times.length-1))])
        : [await run.frame(k),null];
      const wanted = indexAt(run,clock.now());
      if (token === generation && mode === 'cme' && wanted >= 0 && (modelPlaying || k === wanted)) {
        if (run.history) {
          samplePair = {frame,next,k};
          paintedFraction = NaN;
          paintHistory(run,clock.now());
        } else showCME(run,frame,k);
      }
    } catch (error) {
      if (token === generation) failedFrame = k;
    } finally {
      if (token === generation) {
        requestedFrame = -1;
        cmePending = false;
        syncCME(clock.now());
      }
    }
  }

  function indexAt(run,ms) {
    return ms < run.first || ms > run.last ? -1 : frameAtUtc(run.times,Math.max(run.times[0],ms));
  }

  function paintHistory(run,ms) {
    if (!samplePair) return;
    const {frame,next,k} = samplePair;
    const delta = (run.times[k+1] ?? run.times[k])-run.times[k];
    const fraction = delta ? Math.min(1,Math.max(0,(ms-run.times[k])/delta)) : 0;
    const field = $('cme-field').value;
    const latitude = $('cme-lat').value;
    const cmes = $('cme-events').value;
    if (Math.abs(paintedFraction-fraction) < (run.volume ? .04 : .012) &&
        paintedField === field && paintedLat === latitude && paintedCmes === cmes) return;
    paintedFraction = fraction;
    paintedField = field;
    paintedLat = latitude;
    paintedCmes = cmes;
    showCME(run,frame,k,next,fraction);
  }

  function syncCME(ms) {
    const run = currentCME();
    if (!run) return;
    const k = indexAt(run,ms);
    const inRange = k >= 0;
    const first = indexAt(run,run.first);
    $('run-frame').value = inRange ? k : ms < run.first ? first : run.times.length-1;
    $('run-play').disabled = false;
    $('run-value').textContent = inRange ? utc.format(ms) : '';
    if (k !== failedFrame) failedFrame = -1;
    const event = highlightedEvent(run);
    const note = !inRange ? run.volume ? 'Outside this run. Play from January 2024.'
      : run.history ? 'Outside this run. Play from January 2000.' : 'Outside this run. Play from 11 Apr 2013.'
      : k === failedFrame && k >= 0 ? 'Frame unavailable. Move the slider to retry.'
      : run.volume ? (ms >= Date.parse(run.meta.launchEnd) ? '2025 propagation only'
        : event ? `${event.first.slice(0,10)} · ${event.method}`
        : `${run.meta.targetAU} AU · ${run.meta.latitudes.length} modeled latitudes`)
      : run.history ? event ? `${event.first.slice(0,10)} · ${event.status === 'subgrid passive tracer' ? 'Passive tracer' : event.method}`
        : ms >= Date.parse(run.meta.launchEnd) ? '2027 propagation tail · no new launches'
        : ms >= Date.parse(run.meta.catalogThrough) ? 'After catalogue cutoff · no new launches'
        : `${run.meta.targetAU} AU · ${run.meta.tracked} tracked CMEs`
      : ms < run.boundary ? 'First seen 07:24 UTC. Model starts at 0.1 AU at 11:54 UTC.'
      : 'Observed CME · 743 km/s · 48° half-width';
    $('run-note').textContent = note;
    const source = $('archive-source');
    source.hidden = !inRange || !event;
    if (!source.hidden) source.href = event.source;
    if (!inRange) {
      if (cmePending || cmeFrame !== -1) ++generation;
      cmePending = false;
      requestedFrame = cmeFrame = -1;
      cmeDay = null;
      samplePair = null;
      activeTracks = [];
      preferredTrack = null;
      const surface = cmeMeshes.get(domain);
      if (surface) surface.visible = false;
      volumeView?.layers(false,false,false,'all');
      outline.visible = false;
    } else {
      if (run.history) paintHistory(run,ms);
      // Leave the current map and outline in place until the new frame is
      // ready. Only invalidate stale reads, not the displayed geometry.
      const seek = cmePending && (modelPlaying ? k < requestedFrame : k !== requestedFrame);
      if (seek) {
        ++generation;
        requestedFrame = -1;
        cmePending = false;
      }
      if (k !== cmeFrame && k !== failedFrame && !cmePending) void drawCME(k);
    }
  }

  function setModelPlaying(play) {
    modelPlaying = play;
    $('run-play').setAttribute('aria-pressed',String(play));
    $('run-play').setAttribute('aria-label',play ? 'Pause model run' : 'Play model run');
    $('run-play').innerHTML = `<i data-lucide="${play ? 'pause' : 'play'}"></i>`;
    window.lucide?.createIcons();
  }

  async function chooseDomain(next, enterEvent=false) {
    clock.pause();
    domain = next;
    const token = ++generation;
    cmePending = true;
    cmeFrame = requestedFrame = failedFrame = -1;
    samplePair = null;
    activeTracks = [];
    preferredTrack = pickedTrack = null;
    cmeDay = null;
    $('run-frame').disabled = true;
    $('run-play').disabled = true;
    $('cme-launch').disabled = true;
    const volume = next === 'volume2024';
    $('cme-shape-label').textContent = volume ? 'CME shell' : 'CME boundary';
    $('cme-inner').setAttribute('aria-pressed',String(domain==='inner'));
    $('cme-outer').setAttribute('aria-pressed',String(domain!=='inner'));
    const historical = next === 'history' || volume;
    $('cme-lat-row').hidden = !volume;
    $('cme-events-row').hidden = !volume;
    $('cme-inner').disabled = historical;
    $('cme-field').options[1].textContent = historical ? 'Density (model)' : 'Density';
    fieldInfo();
    $('cme-outer').textContent = historical ? '33.5 AU' : '32 AU';
    $('cme-outer').title = historical ? 'At least 1.1 times Neptune’s orbital distance' : 'Full 32 AU domain';
    $('cme-launch').title = volume ? 'Jump to 1 January 2024'
      : historical ? 'Jump to 1 January 2000' : 'Jump to the first observation on 11 April 2013';
    $('cme-launch').setAttribute('aria-label',volume ? 'Jump to start of 2024'
      : historical ? 'Jump to start of archive' : 'Jump to first CME observation');
    $('run-value').textContent = '';
    $('run-note').textContent = 'Loading CME run...';
    $('archive-source').hidden = true;
    outline.visible = false;
    volumeView?.layers(false,false,false,'all');
    for (const surface of cmeMeshes.values()) surface.visible = false;
    try {
      if (!cmeRuns.has(next)) cmeRuns.set(next,openCME(next).catch(error => {
        cmeRuns.delete(next);
        throw error;
      }));
      const run = await cmeRuns.get(next);
      if (token !== generation || mode !== 'cme') return;
      cmeCache.set(next,run);
      if (run.volume) {
        volumeView ??= makeVolume(T,group,run.meta,colorAt);
        const select = $('cme-lat');
        select.replaceChildren(new Option('All latitudes','all'),...run.meta.latitudes.map(lat =>
          new Option(lat ? `${Math.abs(lat)}° ${lat < 0 ? 'S' : 'N'}` : 'Equator',''+lat)));
        $('cme-flow').checked = true;
        $('cme-tracer').checked = true;
        $('cme-field').value = 'speed';
        fieldInfo();
      } else if (!cmeMeshes.has(next)) cmeMeshes.set(next,makeMesh(run.meta));
      $('run-frame').min = Math.max(0,indexAt(run,run.first));
      $('run-frame').max = run.times.length-1;
      $('run-frame').disabled = false;
      $('cme-launch').disabled = false;
      if (enterEvent && (clock.now() < run.first || clock.now() > run.last)) clock.seek(run.first);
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
      if (run) {
        clock.pause();
        const k = Number($('run-frame').value);
        clock.seek(Math.max(run.first,Math.min(run.last,run.times[k])));
      }
    }
  };
  $('run-play').onclick = clock.toggle;
  $('cme-inner').onclick = () => { if (domain !== 'inner') void chooseDomain('inner'); };
  $('cme-outer').onclick = () => { if (domain === 'inner') void chooseDomain('outer'); };
  const archive = $('cme-archive');
  archive.onchange = () => void chooseDomain(archive.value,true);
  $('cme-launch').onclick = () => {
    const run = currentCME();
    if (!run) return;
    clock.pause();
    clock.seek(run.first);
  };
  function fieldInfo() {
    const history = domain === 'history' || domain === 'volume2024';
    $('cme-field').title = history && $('cme-field').value !== 'speed'
      ? 'Proton density transported in the HUXt wind. Not a pressure-coupled or measured density.' : 'Map quantity';
    $('legend-unit').title = $('cme-field').title;
  }
  $('cme-field').onchange = () => {
    fieldInfo();
    paintedFraction = NaN;
    const run = currentCME();
    const k = run ? frameAtUtc(run.times,clock.now()) : -1;
    if (run?.history && samplePair) paintHistory(run,clock.now());
    else if (k >= 0) void drawCME(k);
  };
  $('cme-tracer').onchange = updateCmeLayers;
  $('cme-lat').onchange = $('cme-events').onchange = () => {
    paintedFraction = NaN;
    if (samplePair && currentCME()?.volume) paintHistory(currentCME(),clock.now());
  };
  $('cme-flow').onchange = () => {
    if ($('cme-flow').checked && cmeReady()) {
      // Repaint before exposing the map, since it wasn't updated while hidden.
      paintedFraction = NaN;
      const run = currentCME();
      if (run?.history && samplePair) paintHistory(run,clock.now());
      else {
        const k = indexAt(run,clock.now());
        if (k >= 0) void drawCME(k);
        $('cme-legend').dataset.muted = 'false';
        $('cme-field').disabled = false;
      }
    } else updateCmeLayers();
  };
  const narrowWind = window.matchMedia('(max-width: 780px), (max-height: 600px) and (pointer: coarse)');
  const expandWind = $('wind-expand');
  new ResizeObserver(([entry]) => {
    const height = entry.target.offsetHeight;
    $('wind').style.setProperty('--timeline-height', `${height}px`);
  }).observe($('timeline'));
  new ResizeObserver(([entry]) => {
    $('workspace').style.setProperty('--wind-height', `${entry.target.offsetHeight}px`);
  }).observe($('wind'));
  function showWindSettings(expanded) {
    $('wind-details').hidden = !expanded;
    expandWind.disabled = mode === 'off';
    expandWind.setAttribute('aria-expanded', String(expanded));
    const action = `${expanded ? 'Hide' : 'Show'} solar wind settings`;
    expandWind.title = action;
    expandWind.setAttribute('aria-label', action);
  }
  expandWind.onclick = () => showWindSettings($('wind-details').hidden);
  narrowWind.addEventListener('change', e => showWindSettings(mode !== 'off' && !e.matches));
  $('wind-mode').onchange = async e => {
    const enteringCme = mode !== 'cme' && e.currentTarget.value === 'cme';
    if (mode === 'cme') clock.pause();
    mode = e.currentTarget.value;
    ++generation;
    $('parker-pane').hidden = mode !== 'parker';
    $('cme-pane').hidden = mode !== 'cme';
    showWindSettings(mode !== 'off' && !narrowWind.matches);
    guides.visible = mode === 'parker';
    group.visible = mode !== 'off';
    outline.visible = false;
    volumeView?.layers(false,false,false,'all');
    for (const surface of cmeMeshes.values()) surface.visible = false;
    if (mode === 'cme') {
      if (enteringCme) $('cme-flow').checked = false;
      updateCmeLayers();
      await chooseDomain(archive.value,true);
      return;
    }
    if (mode === 'parker') {
      parkerTime = clock.now();
      parkerEpoch ??= parkerTime;
      drawParker();
    }
    onChange(mode);
  };
  return {
    get mode() { return mode; },
    get parkerState() { return {phase:parkerPhase, travel:parkerTravel}; },
    get radius() { return currentCME()?.meta.r.at(-1) ?? 32; },
    get extent() { return visiblePlasma()?.extent ?? 0; },
    get waiting() { return mode === 'cme' && cmePending; },
    get selectedEvent() { return highlightedEvent(currentCME()); },
    setTracking(enabled,id=null) {
      pickedTrack = enabled ? (id ?? pickedTrack ?? preferredTrack?.id ?? null) : null;
    },
    centre(out) {
      const active = visiblePlasma();
      return active ? out.fromArray(active.point).applyQuaternion(group.quaternion) : null;
    },
    hit(ray) {
      if (domain === 'volume2024') return cmeReady() ? volumeView?.hit(ray) : null;
      if (!cmeReady() || (!outline.visible && !$('cme-flow').checked)) return null;
      plane.set(hitPoint.set(0,1,0).applyQuaternion(group.quaternion),0);
      if (!ray.intersectPlane(plane,hitPoint)) return null;
      const distance = ray.origin.distanceTo(hitPoint);
      hitPoint.applyQuaternion(inverse.copy(group.quaternion).invert());
      if (domain !== 'history') return plasma?.contains(hitPoint.x,hitPoint.z) ? {distance,id:null} : null;
      const closest = activeTracks.filter(t => t.region?.contains(hitPoint.x,hitPoint.z)).reduce((best,t) => {
        const error = Math.hypot(hitPoint.x-t.region.point[0],hitPoint.z-t.region.point[2]);
        return !best || error < best.error ? {id:t.id,error} : best;
      },null);
      return closest ? {distance,id:closest.id} : null;
    },
    get cmeState() {
      const volume = domain === 'volume2024' ? volumeView?.state() : null;
      return { domain, frame:cmeFrame, day:cmeDay, playing:modelPlaying,
        frameUtc:currentCME()?.times[cmeFrame] ?? null,
        first:currentCME()?.first ?? null, last:currentCME()?.last ?? null,
        fraction:Number.isFinite(paintedFraction) ? paintedFraction : null,
        tracks:activeTracks.length, tracked:pickedTrack, targetAU:currentCME()?.meta.targetAU ?? null,
        visible:cmeReady(), flowVisible:mode === 'cme' && (!!cmeMeshes.get(domain)?.visible || !!volume?.windLevels),
        rays:currentCME()?.meta.trackLon?.length ?? null,
        volume, traceVertices:volume ? volume.traceVertices : outline.visible ? outline.geometry.drawRange.count : 0 };
    },
    setPlaying: setModelPlaying,
    get playbackRange() {
      const run = mode === 'cme' ? currentCME() : null;
      return run && {first:run.first,last:run.last};
    },
    update(ms, sun) {
      if (mode === 'off' || !sun) return;
      north.fromArray(sun.north);
      const run = mode === 'cme' ? currentCME() : null;
      if (run) {
        // SURF's sidereal longitude zero is the initial Sun-Earth line.
        anchor.fromArray(clock.earthAt(run.history ? Date.parse(run.meta.orientationUtc) : run.first)).projectOnPlane(north).normalize();
        west.crossVectors(anchor,north);
        group.quaternion.setFromRotationMatrix(cmeBasis.makeBasis(anchor,north,west));
        syncCME(ms);
      } else {
        group.quaternion.setFromUnitVectors(anchor.set(0,1,0),north);
        if (mode === 'parker' && ms !== parkerTime) {
          parkerTime = ms;
          drawParker();
        }
      }
    }
  };
}
