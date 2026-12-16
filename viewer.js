import * as T from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { DAY, DEG, START, END, clamp, wrap, epochSeconds, attitude, toWorld,
  chunkYear, loadPack, packPosition, orbitalBounds, parkerAzimuth } from './ephemeris.js?v=pluto-1';
import { makeWind } from './wind.js?v=stable-scale-1';
import { createSun } from './sun.js';
import { makeShadows, ringRanges } from './shadows.js';
import { makeTerrain } from './terrain.js';
import { makeMagneticFields } from './magnetic.js';
import { addEarthDetail } from './earth.js';
import { createConstellations } from './constellations.js';

const $ = id => document.getElementById(id);
const scene = new T.Scene();
const darkSky = new T.Color(0x080a10);
scene.background = darkSky;
scene.backgroundIntensity = .43;
let milkyWay;
const camera = new T.PerspectiveCamera(43, 1, 1e-9, 220);
camera.position.set(0, 25, 33);
const dom = $('scene');
const labelRoot = $('labels');
const notice = message => { $('notice').textContent = message; };
const refreshIcons = () => window.lucide?.createIcons();
const query = new URLSearchParams(location.search);
const CME = 'cme';
let time = clamp(Date.now(), START, END);
const requestedDate = query.get('date');
if (requestedDate && Number.isFinite(Date.parse(requestedDate))) time = clamp(Date.parse(requestedDate), START, END);
let selected = 0, overview = true, orbitsOn = true, axesOn = false, shadowsOn = true, playing = false;
let catalog, planets, renderer, controls, wind, stamp = null, frameFit = false, renderedTime;
let sun, shadows, magnetic, terrain, constellations;
let magneticOn = false, parentLocked = false, lockReady = false;
let orbitDistance, lastOrbitDistance;
let projectionDirty = true;
let zoomScale = 1;
let frameSystemWhenReady = false, factsStamp = '';
const views = new Map(), bodies = new Map(), openSystems = new Set();
const overviewScale = 4;
let markerMap;
const packs = new Map(), pending = new Map();
const xy = new T.Vector3(), scratch = new T.Vector3(), focusOffset = new T.Vector3();
const xAxis = new T.Vector3(), yAxis = new T.Vector3(), zAxis = new T.Vector3();
const basis = new T.Matrix4();
const target = new T.Vector3(), lastTarget = new T.Vector3();
const cmePoint = new T.Vector3();
const worldUp = new T.Vector3(0,1,0);
const orbitRadial = new T.Vector3(), orbitNormal = new T.Vector3(), orbitSide = new T.Vector3();
const orbitVelocity = new T.Vector3(), orbitBasis = new T.Matrix4();
const orbitFrame = new T.Quaternion(), lastOrbitFrame = new T.Quaternion(), orbitTurn = new T.Quaternion();
const fmt = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const dateText = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function timeUI() {
  const date = new Date(time);
  const iso = date.toISOString();
  if (document.activeElement !== $('day')) $('day').value = iso.slice(0, 10);
  if (document.activeElement !== $('time')) $('time').value = iso.slice(11, 16);
  $('date-label').textContent = dateText.format(date) + ' UTC';
  $('scrub').value = (time - START) / 60000;
}

function bodyButton(body) {
  const row = document.createElement('div');
  row.className = 'object-row';
  const button = document.createElement('button');
  const isMoon = body.parent && body.parent !== 10;
  button.className = 'body-button' + (isMoon ? ' moon' : '');
  button.dataset.body = body.id;
  button.setAttribute('aria-current', String(selected === body.id));
  const dot = document.createElement('span');
  dot.className = 'bullet';
  dot.style.setProperty('--tint', body.color);
  const label = document.createElement('span');
  label.textContent = body.name;
  button.append(dot, label);
  button.addEventListener('click', () => choose(body.id));
  row.append(button);
  if (!isMoon && body.moons.length) {
    const more = document.createElement('button');
    more.className = 'more';
    more.title = `${body.name} moons`;
    more.setAttribute('aria-label', more.title);
    more.setAttribute('aria-expanded', String(openSystems.has(body.id)));
    more.innerHTML = `<i data-lucide="${openSystems.has(body.id) ? 'chevron-down' : 'chevron-right'}"></i>`;
    more.addEventListener('click', () => {
      openSystems.has(body.id) ? openSystems.delete(body.id) : openSystems.add(body.id);
      catalogUI();
      document.querySelector(`.more[aria-label="${body.name} moons"]`)?.focus();
    });
    row.append(more);
  }
  return row;
}

function catalogUI() {
  const text = $('search').value.trim().toLowerCase();
  const root = $('body-list');
  const scroll = root.scrollTop;
  root.replaceChildren();
  for (const body of catalog.bodies.filter(b => !b.parent || b.parent === 10)) {
    const matches = body.moons.filter(m => !text || m.name.toLowerCase().includes(text));
    if (!text || body.name.toLowerCase().includes(text) || matches.length) {
      root.append(bodyButton(body));
      if (text || openSystems.has(body.id)) for (const moon of matches) root.append(bodyButton(moon));
    }
  }
  root.scrollTop = scroll;
  refreshIcons();
}

function activeSystem() {
  const body = bodies.get(selected);
  if (!body) return 0;
  return body.parent && body.parent !== 10 ? body.parent : body.id;
}

function orbitParent() {
  return views.get(bodies.get(selected)?.parent) ?? null;
}

function updateFieldButton() {
  const id = activeSystem();
  $('magnetic').disabled = !magnetic.supports(id) && !magneticOn;
  magnetic.show(magneticOn ? id : null);
  const model = magnetic.state(id);
  $('magnetic').title = model?.visible ? `Magnetic field: ${model.name}` :
    magnetic.supports(id) ? 'Toggle magnetic field' : 'No magnetic field model for this selection';
}

function updateLockButton() {
  const parent = orbitParent();
  const lock = $('parent-lock');
  lock.disabled = !parent || !views.get(selected)?.group.visible;
  lock.setAttribute('aria-pressed', String(parentLocked));
  lock.title = parent ? `Keep ${parent.body.name} fixed in the view` : 'Select a planet or moon to lock its parent in view';
}

function requestPack(system, year) {
  if (!bodies.get(system)?.moons.length) return;
  const key = `${system}-${year}`;
  if (packs.has(key) || pending.has(key)) return;
  pending.set(key, loadPack(key).then(pack => {
    if (packs.size >= 9) packs.delete(packs.keys().next().value);
    packs.set(key, pack);
    stamp = null;
  }).catch(error => {
    packs.set(key, null);
    if (activeSystem() === system) notice(error.message);
  }).finally(() => pending.delete(key)));
}

function setTime(ms, fromPlayback = false) {
  if (!Number.isFinite(ms)) return;
  const range = wind?.playbackRange;
  if (!fromPlayback && playing && range && (ms < range.first || ms > range.last)) setPlaying(false);
  time = clamp(ms, START, END);
  timeUI();
  const year = chunkYear(time);
  if (activeSystem()) {
    const key = `${activeSystem()}-${year}`;
    requestPack(activeSystem(), year);
    if (pending.has(key)) notice('Loading moon ephemerides...');
    const fraction = (time - Date.UTC(year, 0, 1)) /
      (Date.UTC(year+5, 0, 1) - Date.UTC(year, 0, 1));
    if (fraction > .93 && year < chunkYear(END)) requestPack(activeSystem(), year+5);
    if (fraction < .04 && year > chunkYear(START)) requestPack(activeSystem(), year-5);
  }
}

function orbitLine(body) {
  const geom = new T.BufferGeometry();
  geom.setAttribute('position', new T.BufferAttribute(new Float32Array(513*3), 3).setUsage(T.DynamicDrawUsage));
  geom.setDrawRange(0, 0);
  const line = new T.Line(geom, new T.LineBasicMaterial({
    color: body.color, transparent: true, opacity: .28, depthWrite: false
  }));
  line.frustumCulled = false;
  scene.add(line);
  return line;
}

const textureLoader = new T.TextureLoader();
function loadSky() {
  const load = highRes => textureLoader.load(highRes ? './assets/milky-way-8k.webp' : './assets/milky-way.webp', map => {
    map.mapping = T.EquirectangularReflectionMapping;
    map.colorSpace = T.SRGBColorSpace;
    milkyWay = map;
    // Render at infinity behind the scene, including the smallest moons.
    scene.background = map;
  }, undefined, () => {
    if (highRes) load(false);
  });
  load(renderer.capabilities.maxTextureSize >= 8192);
}

function setMap(view) {
  if (!view.body.texture || view.mapRequested) return;
  view.mapRequested = true;
  textureLoader.load(`./assets/maps/${view.body.texture}`, map => {
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    view.mesh.material.map = map;
    view.mesh.material.color.set(0xffffff);
    view.mesh.material.needsUpdate = true;
    view.mapReady = true;
  }, undefined, () => {
    view.mapFailed = true;
    if (view.body.id === selected) notice(`Surface map unavailable for ${view.body.name}.`);
  });
}

function rings(view) {
  const geometry = new T.Group();
  const bodyRadius = view.body.radii[0];
  for (const [a, b, c, opacity] of ringRanges[view.body.id] || []) {
    const shape = new T.RingGeometry(a/bodyRadius, b/bodyRadius, 192);
    const pos = shape.getAttribute('position'), uv = shape.getAttribute('uv');
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, (Math.hypot(pos.getX(i), pos.getY(i)) * bodyRadius - a)/(b-a), .5);
    }
    const material = new T.MeshBasicMaterial({ color: c, side: T.DoubleSide,
      transparent: true, opacity, depthWrite: false });
    shadows.attach(material,view,true);
    if (view.body.id === 699) textureLoader.load('./assets/maps/saturn-ring.png', map => {
      map.colorSpace = T.SRGBColorSpace;
      material.map = map;
      material.needsUpdate = true;
    });
    const mesh = new T.Mesh(shape, material);
    mesh.rotation.x = Math.PI/2;
    geometry.add(mesh);
  }
  view.frame.add(geometry);
  return geometry;
}

function createBody(body, sphere) {
  const globe = body.id === 10
    ? sun.surface
    : new T.MeshStandardMaterial({ color: body.color, roughness: 1 });
  const mesh = new T.Mesh(sphere, globe);
  const group = new T.Group(), frame = new T.Group();
  group.add(frame);
  frame.add(mesh);
  const axisGeom = new T.BufferGeometry().setFromPoints([new T.Vector3(0,-1.55,0), new T.Vector3(0,1.55,0)]);
  const bar = new T.Line(axisGeom, new T.LineBasicMaterial({ color: 0x72e1d6 }));
  const tip = new T.Mesh(new T.ConeGeometry(.085,.21,12), new T.MeshBasicMaterial({color: 0x72e1d6}));
  tip.position.y = 1.6;
  const axis = new T.Group();
  axis.add(bar, tip);
  frame.add(axis);
  const marker = new T.Sprite(new T.SpriteMaterial({
    map:markerMap,color:body.color,transparent:true,depthWrite:false,sizeAttenuation:false,
  }));
  marker.userData.bodyId = body.id;
  marker.visible = false;
  group.add(marker);
  scene.add(group);
  const label = document.createElement('button');
  label.className = 'world-label';
  label.tabIndex = -1;
  label.textContent = body.name;
  label.style.setProperty('--tint', body.color);
  label.addEventListener('click', () => choose(body.id));
  labelRoot.append(label);
  const view = { body, group, frame, mesh, axis, label, marker,
    line: body.parent ? orbitLine(body) : null, radius: 0, world: new T.Vector3(),
    physical:new T.Vector3(), physicalRadius:body.radii[0]/catalog.auKm, physicalScale:{value:1} };
  if (body.id === 10) {
    view.mapReady = true;
    frame.add(sun.effects);
  } else shadows.attach(globe,view);
  if (body.id === 399) view.setEarthDetail = addEarthDetail(T,view,textureLoader);
  view.ring = rings(view);
  view.ringExtent = Math.max(1,...view.ring.children.map(ring => ring.geometry.parameters.outerRadius));
  for (const part of [mesh,...view.ring.children]) part.userData.bodyId = body.id;
  mesh.scale.set(1,body.radii[2]/body.radii[0],body.radii[1]/body.radii[0]);
  views.set(body.id, view);
  if (body.parent === 10) setMap(view);
  return view;
}

function radius(body) {
  return body.radii[0]/catalog.auKm*displayScale();
}

function displayScale() {
  return overview ? overviewScale : 1;
}

function putVector(result, value, factor=1/catalog.auKm) {
  return result.fromArray(toWorld(value)).multiplyScalar(factor);
}

function drawOrbit(view, pack, et, stretch, fine) {
  const body = view.body, index = pack?.index[body.id];
  if (!index) { view.line.visible = false; return; }
  const key = `${index.start}:${et}:${fine}`;
  if (key !== view.orbitKey) {
    view.orbitKey = key;
    const [a,b] = orbitalBounds(index.start,index.start+index.step*index.count,body.period*DAY,et);
    const centre = packPosition(pack,body.id,et);
    const steps = fine ? 256 : 96;
    const attr = view.line.geometry.getAttribute('position');
    for (let i = -steps; i <= steps; i++) {
      const t = Math.abs(i)/steps, fraction = fine ? t**4 : t;
      const sampleTime = et+((i<0 ? a : b)-et)*fraction;
      const [x,y,z] = packPosition(pack,body.id,sampleTime);
      // Centre the sampled coordinates on the globe to preserve close-up precision.
      attr.setXYZ(i+steps,(x-centre[0])/catalog.auKm,(z-centre[2])/catalog.auKm,(centre[1]-y)/catalog.auKm);
    }
    attr.needsUpdate = true;
    view.line.geometry.setDrawRange(0,2*steps+1);
  }
  view.line.position.copy(view.world);
  view.line.scale.setScalar(stretch);
  view.line.visible = orbitsOn;
}

function updateOrbitFrame(view, pack, et) {
  const parent = orbitParent();
  const source = parent.body.id === 10 ? planets : pack;
  if (!source) return false;
  const id = view.body.id;
  const here = packPosition(source,id,et);
  const before = packPosition(source,id,et-60) ?? here;
  const after = packPosition(source,id,et+60) ?? here;
  if (!before || !after) return false;
  putVector(orbitVelocity, after, 1).sub(putVector(scratch,before,1));
  orbitRadial.subVectors(view.physical,parent.physical).normalize();
  orbitDistance = view.world.distanceTo(parent.world);
  orbitNormal.crossVectors(orbitRadial,orbitVelocity).normalize();
  if (orbitNormal.lengthSq() < .5) return false;
  orbitSide.crossVectors(orbitRadial,orbitNormal).normalize();
  orbitFrame.setFromRotationMatrix(orbitBasis.makeBasis(orbitRadial,orbitNormal,orbitSide));
  return true;
}

function updateState() {
  const et = epochSeconds(time, catalog.leap), year = chunkYear(time);
  const system = activeSystem();
  const key = `${system}-${year}`, active = packs.get(key);
  if (active && $('notice').textContent === 'Loading moon ephemerides...') notice('');
  const updateKey = [time, selected, system, overview, orbitsOn, axesOn, shadowsOn, !!active].join(':');
  if (stamp === updateKey) return;
  stamp = updateKey;
  renderedTime = time;
  for (const view of views.values()) {
    const {body, group, frame, axis, line, world} = view;
    const isMoon = body.parent && body.parent !== 10;
    const visible = !isMoon || (system === body.parent && !!active);
    group.visible = !!visible;
    if (line) line.visible = false;
    if (!visible) continue;
    const physical = isMoon ? packPosition(active, body.id, et)
      : body.id === 10 ? [0,0,0] : packPosition(planets, body.id, et);
    if (!physical) { group.visible = false; continue; }
    putVector(view.physical,physical);
    putVector(world, physical, (isMoon ? displayScale() : 1)/catalog.auKm);
    if (isMoon) {
      const parent = views.get(body.parent);
      world.add(parent.world);
      view.physical.add(parent.physical);
      setMap(view);
    } else if (system === body.id) {
      const correction = packPosition(active, 'center', et);
      if (correction) {
        world.add(putVector(scratch,correction));
        view.physical.add(scratch);
      }
    }
    group.position.copy(world);
    view.radius = radius(body);
    view.physicalScale.value = 1/view.radius;
    frame.scale.setScalar(view.radius);
    const pose = attitude(body.orientation, et, catalog.matrix);
    if (pose) {
      basis.makeBasis(xAxis.fromArray(pose.prime), yAxis.fromArray(pose.north),
        zAxis.fromArray(pose.east).negate());
      frame.quaternion.setFromRotationMatrix(basis);
    }
    axis.visible = axesOn && !!pose;
    if (line && orbitsOn) {
      drawOrbit(view,isMoon ? active : planets,et,isMoon ? displayScale() : 1,
        body.id === selected || body.id === system);
    }
  }
  shadows.update(views,shadowsOn);
  wind.update(time, attitude(bodies.get(10).orientation, et, catalog.matrix));
  updateLockButton();
  if (selected === CME) return;
  const item = views.get(selected);
  if (parentLocked && !item?.group.visible) return;
  if (item?.group.visible) {
    target.copy(item.world);
  } else if (item) {
    target.copy(views.get(item.body.parent).world);
  } else {
    target.set(0,0,0);
  }
  const haveOrbitFrame = parentLocked && item?.group.visible && updateOrbitFrame(item,active,et);
  if (frameSystemWhenReady && active) {
    frameSystemWhenReady = false;
    frameFit = false;
    frameCamera(false, true);
  } else if (frameFit && (!item || item.group.visible)) {
    frameFit = false;
    zoomScale = 1;
    frameCamera();
  } else {
    if (haveOrbitFrame || zoomScale !== 1) {
      orbitTurn.identity();
      let scale = zoomScale;
      if (haveOrbitFrame) {
        if (lockReady) {
          orbitTurn.copy(lastOrbitFrame).invert().premultiply(orbitFrame);
          // Preserve the parent's projection through eccentric orbits as well as rotation.
          if (zoomScale === 1) scale = orbitDistance/lastOrbitDistance;
        }
        camera.up.copy(orbitNormal);
      }
      camera.position.sub(lastTarget).multiplyScalar(scale).applyQuaternion(orbitTurn).add(target);
      controls.target.sub(lastTarget).multiplyScalar(scale).applyQuaternion(orbitTurn).add(target);
      zoomScale = 1;
    } else {
      focusOffset.subVectors(target, lastTarget);
      camera.position.add(focusOffset);
      controls.target.add(focusOffset);
    }
    lastTarget.copy(target);
  }
  if (haveOrbitFrame) {
    lastOrbitFrame.copy(orbitFrame);
    lastOrbitDistance = orbitDistance;
    lockReady = true;
  }
  const dataStamp = `${selected}/${Math.floor(time/30000)}/${!!active}`;
  if (dataStamp !== factsStamp) {
    factsStamp = dataStamp;
    updateFacts();
  }
}

function followCME() {
  const centre = wind.centre(cmePoint);
  $('cme-follow').disabled = !centre;
  if (selected !== CME) return;
  if (centre) {
    target.copy(centre);
    if (frameFit) {
      frameFit = false;
      frameCamera();
    } else {
      focusOffset.subVectors(target,lastTarget);
      camera.position.add(focusOffset);
      controls.target.add(focusOffset);
      lastTarget.copy(target);
    }
  }
  const key = `cme/${centre ? target.toArray().join('/') : wind.waiting ? 'loading' : 'absent'}`;
  if (factsStamp !== key) {
    factsStamp = key;
    updateFacts();
  }
}

function frameCamera(top = false, moons = false) {
  const view = views.get(selected);
  const width = dom.clientWidth;
  const mobile = width < 620;
  const size = view?.radius ?? .004;
  const ringExtent = view?.ringExtent ?? 1;
  let distance = selected ? size * ringExtent * (mobile ? 8.5 : 5.5) : (mobile ? 135 : 74);
  if (wind?.mode === 'cme' && !selected) distance = wind.radius * (mobile ? 3.7 : 2.8);
  if (selected === CME) {
    if (!wind.centre(cmePoint)) return;
    distance = wind.extent * (mobile ? 4.8 : 3.6);
  }
  controls.target.copy(target);
  if (moons) {
    const system = activeSystem(), center = views.get(system);
    controls.target.copy(center.world);
    const outer = Math.max(...center.body.moons.map(body => {
      const moon = views.get(body.id);
      return moon.group.visible ? moon.world.distanceTo(center.world) : 0;
    }), center.radius);
    distance = outer * (mobile ? 7.6 : 3.65);
  }
  const direction = new T.Vector3().subVectors(camera.position, lastTarget).normalize();
  if (!selected || selected === CME || direction.lengthSq() < .5) direction.set(.12, 1, .65).normalize();
  if (top) direction.set(0,1,.001).normalize();
  if (view && !top) {
    // Start on the illuminated hemisphere; subsequent dragging can see the night side.
    const lit = target.clone().negate().normalize();
    if (lit.lengthSq() > .5) direction.copy(lit).add(new T.Vector3(.2,.48,.2)).normalize();
  }
  if (parentLocked && lockReady) {
    camera.up.copy(orbitNormal);
    if (top) direction.copy(orbitNormal).addScaledVector(orbitRadial,.001).normalize();
    else {
      if (mobile) distance *= 1.3;
      direction.copy(orbitRadial).addScaledVector(orbitNormal,.08)
        .addScaledVector(orbitSide,-Math.min(.28,.28*camera.aspect)).normalize();
    }
  }
  camera.position.copy(controls.target).addScaledVector(direction, distance);
  lastTarget.copy(target);
  controls.update();
}

function choose(id,track=null) {
  if (id === CME) {
    wind.setTracking(true,track);
    if (!wind.centre(cmePoint)) return;
  } else {
    if (id !== 0 && !bodies.has(id)) return;
    wind.setTracking(false);
  }
  const hadFocus = document.activeElement?.classList.contains('body-button');
  if (id !== selected) {
    parentLocked = lockReady = false;
    camera.up.copy(worldUp);
  }
  selected = id;
  projectionDirty = true;
  zoomScale = 1;
  frameFit = true;
  frameSystemWhenReady = false;
  factsStamp = '';
  stamp = null;
  const system = activeSystem();
  if (system && bodies.get(system).moons.length) openSystems.add(system);
  $('frame-moons').disabled = !bodies.get(system)?.moons.length;
  $('cme-follow').setAttribute('aria-pressed',String(id === CME));
  updateFieldButton();
  catalogUI();
  if (hadFocus) document.querySelector(`.body-button[data-body="${id}"]`)?.focus();
  setTime(time);
  updateState();
  if (id === CME) followCME();
}

function updateFacts() {
  const view = views.get(selected), info = $('facts');
  const label = $('object-name'), source = $('object-source');
  info.replaceChildren();
  const fact = (name, value) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = name; dd.textContent = value; info.append(dt, dd);
  };
  if (selected === CME) {
    $('kind').textContent = 'CORONAL MASS EJECTION';
    label.textContent = wind.selectedEvent ? `${wind.selectedEvent.first.slice(0,10)} CME`
      : wind.cmeState.domain === 'history' ? 'Archive CME' : '11 April 2013 CME';
    const centre = wind.centre(cmePoint);
    if (centre) fact('From Sun',`${fmt.format(centre.length())} AU`);
    source.textContent = centre ? 'SURF plasma centre' : wind.waiting ? 'Loading CME frame…' : 'No CME plasma at this time';
    return;
  }
  if (!view) {
    $('kind').textContent = 'JPL EPHEMERIDES';
    label.textContent = 'Solar system';
    source.textContent = `8 planets · Pluto · ${catalog.bodies.filter(b=>b.parent && b.parent!==10).length} moons`;
    return;
  }
  const body = view.body, parent = bodies.get(body.parent);
  const planet = body.parent === 10, isMoon = !!body.parent && !planet;
  $('kind').textContent = body.id === 999 ? 'DWARF PLANET'
    : planet ? 'PLANET' : isMoon ? `MOON OF ${parent.name.toUpperCase()}` : 'STAR';
  label.textContent = body.name;
  fact('Radius', `${fmt.format(body.radii[0])} km`);
  if (planet && view.group.visible) fact('From Sun', `${fmt.format(view.world.length())} AU`);
  if (isMoon && view.group.visible) fact('From parent',
    `${fmt.format(view.world.distanceTo(views.get(parent.id).world) * catalog.auKm / displayScale())} km`);
  if (body.orientation) {
    const pose = attitude(body.orientation, epochSeconds(time,catalog.leap), catalog.matrix);
    const obliquity = Math.acos(clamp(pose.north[1]*(pose.retrograde ? -1 : 1), -1, 1))/DEG;
    fact('Spin vs ecliptic', `${fmt.format(obliquity)}°`);
  } else fact('Rotation', 'Chaotic');
  source.textContent = view.group.visible ? body.id === 10 ? 'Procedural solar activity' : `${body.source}${!body.texture ? ' · no surface map' : ''}`
    : 'Position loading or unavailable';
}

function labels() {
  const width = dom.clientWidth, height = dom.clientHeight;
  const dist = camera.position.distanceTo(controls.target);
  const outside = [...document.querySelectorAll('#catalog, #scene-controls, #wind, #inspector, #timeline')]
    .filter(el => el.offsetWidth).map(el => el.getBoundingClientRect());
  const used = [];
  const focus = views.get(selected);
  const focusPoint = focus?.world.clone().project(camera);
  const focusX = focusPoint && (focusPoint.x*.5+.5)*width;
  const focusY = focusPoint && (1-focusPoint.y)*.5*height;
  const focusPixels = focus ? focus.radius*height/
    (2*Math.tan(camera.fov*DEG/2)*distanceTo(focus.world)) : 0;
  const order = [...views.values()].sort((a,b) => Number(b.body.id===selected)-Number(a.body.id===selected));
  for (const view of order) {
    const {group, world, label, body, marker} = view;
    xy.copy(world).project(camera);
    const x = (xy.x*.5+.5)*width, y = (1-xy.y)*.5*height;
    const angular = Math.tan(camera.fov*DEG/2);
    const offset = Math.min(260, view.radius * view.ringExtent * height /
      (2*angular*Math.max(.00000001,distanceTo(world))));
    marker.visible = overview && group.visible && offset < 2.5 && xy.z > -1 && xy.z < 1;
    marker.scale.setScalar(6*angular/height);
    const y0 = y+offset+12;
    const w = body.name.length*7+12;
    const box = { left:x-w/2,right:x+w/2,top:y0-9,bottom:y0+9 };
    const overlap = b => box.left < b.right && box.right > b.left && box.top < b.bottom && box.bottom > b.top;
    const overlapsFocus = focus && body.id !== selected &&
      Math.hypot(x-focusX,y0-focusY) < focusPixels+9;
    const visible = group.visible && !(body.id === selected && focusPixels > 65) &&
      !overlapsFocus && xy.z > -1 && xy.z < 1 && x > w/2 && x < width-w/2 &&
      y0 > 57 && y0 < height-80 && !outside.some(overlap) && !used.some(overlap) &&
      (dist > .4 || body.id === selected || body.parent === activeSystem() || body.id === activeSystem()
        || (parentLocked && body.id === focus?.body.parent));
    label.hidden = !visible;
    if (visible) {
      label.style.left = `${x}px`;
      label.style.top = `${y0}px`;
      label.setAttribute('aria-current', String(body.id === selected));
      used.push(box);
    }
  }
}

const distanceTo = point => camera.position.distanceTo(point);
function navigate(key, shift) {
  const v = new T.Vector3().subVectors(camera.position, controls.target);
  const dist = v.length();
  if (key === '+' || key === '=') v.multiplyScalar(.79);
  else if (key === '-' || key === '_') v.multiplyScalar(1.26);
  else if (shift) {
    const right = new T.Vector3().setFromMatrixColumn(camera.matrix, 0);
    const up = new T.Vector3().setFromMatrixColumn(camera.matrix, 1);
    const delta = (key === 'ArrowLeft' || key === 'ArrowRight') ? right : up;
    delta.multiplyScalar(dist*.038 * (key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 1));
    controls.target.add(delta);
  } else {
    orbitTurn.setFromUnitVectors(camera.up,worldUp);
    v.applyQuaternion(orbitTurn);
    const s = new T.Spherical().setFromVector3(v);
    if (key === 'ArrowLeft' || key === 'ArrowRight') s.theta += key === 'ArrowLeft' ? -.095 : .095;
    else s.phi = clamp(s.phi+(key === 'ArrowUp' ? -.095 : .095), .006, Math.PI-.006);
    v.setFromSpherical(s).applyQuaternion(orbitTurn.invert());
  }
  camera.position.copy(controls.target).add(v);
  controls.update();
}

function setPlaying(value) {
  if (playing === value) return;
  const range = wind.playbackRange;
  if (value && wind.mode === CME && !range) return;
  if (value && range && (time < range.first || time >= range.last)) setTime(range.first);
  playing = value;
  $('play').setAttribute('aria-pressed', String(playing));
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('play').innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`;
  wind.setPlaying(playing);
  refreshIcons();
}

function playToggle() { setPlaying(!playing); }

function bind() {
  $('search').addEventListener('input', catalogUI);
  $('search').addEventListener('keydown', e => {
    if (e.key === 'Enter') $('body-list').querySelector('.body-button')?.click();
  });
  $('fold').onclick = () => {
    $('objects').hidden = !$('objects').hidden;
    const expanded = !$('objects').hidden;
    $('fold').innerHTML = `<i data-lucide="${expanded ? 'panel-left-close' : 'panel-left-open'}"></i>`;
    $('fold').title = expanded ? 'Collapse objects' : 'Expand objects';
    $('fold').setAttribute('aria-label', $('fold').title);
    $('fold').setAttribute('aria-expanded', String(expanded));
    refreshIcons();
  };
  if (innerWidth <= 520) $('fold').click();
  $('system').onclick = () => choose(0);
  $('recenter').onclick = () => frameCamera();
  $('cme-follow').onclick = () => choose(selected === CME ? 0 : CME);
  $('frame-moons').onclick = () => {
    const system = activeSystem();
    if (!bodies.get(system)?.moons.length) return;
    if (system !== selected) choose(system);
    if (packs.get(`${system}-${chunkYear(time)}`)) frameCamera(false, true);
    else frameSystemWhenReady = true;
  };
  $('top').onclick = () => frameCamera(true);
  $('about').onclick = () => $('information').showModal();
  $('constellations').onclick = async e => {
    const button = e.currentTarget, on = button.getAttribute('aria-pressed') === 'false';
    button.setAttribute('aria-pressed',String(on));
    try {
      await constellations.setEnabled(on);
    } catch {
      button.setAttribute('aria-pressed','false');
      notice('Constellations could not be loaded. Try again.');
    }
  };
  $('play').onclick = playToggle;
  const step = dir => setTime(time+dir*Number($('rate').value)*DAY*1000);
  $('previous').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('today').onclick = () => setTime(Date.now());
  $('day').onchange = $('time').onchange = () => setTime(Date.parse(`${$('day').value}T${$('time').value || '00:00'}:00Z`));
  $('scrub').max = Math.round((END-START)/60000);
  $('scrub').oninput = e => setTime(START + Number(e.target.value)*60000);
  $('orbits').onclick = () => {
    orbitsOn = !orbitsOn;
    $('orbits').setAttribute('aria-pressed', String(orbitsOn));
  };
  $('axes').onclick = () => {
    axesOn = !axesOn;
    $('axes').setAttribute('aria-pressed', String(axesOn));
  };
  $('shadows').onclick = () => {
    shadowsOn = !shadowsOn;
    $('shadows').setAttribute('aria-pressed',String(shadowsOn));
  };
  $('magnetic').onclick = async () => {
    magneticOn = !magneticOn;
    $('magnetic').setAttribute('aria-pressed', String(magneticOn));
    updateFieldButton();
    if (!magneticOn) return;
    try {
      await magnetic.load();
      updateFieldButton();
    } catch (error) {
      magneticOn = false;
      $('magnetic').setAttribute('aria-pressed', 'false');
      updateFieldButton();
      notice(`Magnetic field model unavailable: ${error.message}`);
    }
  };
  $('parent-lock').onclick = () => {
    if (parentLocked) {
      parentLocked = lockReady = false;
      camera.up.copy(worldUp);
      controls.update();
    } else {
      const pack = packs.get(`${activeSystem()}-${chunkYear(time)}`);
      if (!orbitParent() || !updateOrbitFrame(views.get(selected),pack,epochSeconds(time,catalog.leap))) return;
      parentLocked = lockReady = true;
      lastOrbitFrame.copy(orbitFrame);
      lastOrbitDistance = orbitDistance;
      frameCamera();
    }
    updateLockButton();
  };
  for (const btn of document.querySelectorAll('[data-scale]')) btn.onclick = () => {
    const next = btn.dataset.scale === 'overview';
    if (next === overview) return;
    const view = views.get(selected);
    const before = displayScale();
    overview = next;
    if (view && !(parentLocked && view.body.parent === 10)) zoomScale *= displayScale()/before;
    for (const b of document.querySelectorAll('[data-scale]')) b.setAttribute('aria-pressed', String(b === btn));
    updateState();
  };
  window.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || $('information').open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (/^Arrow/.test(e.key) || ['+','=','-','_'].includes(e.key)) {
      e.preventDefault(); navigate(e.key, e.shiftKey);
    } else if (e.code === 'Space' && e.target.tagName !== 'BUTTON') {
      e.preventDefault(); playToggle();
    } else if (e.key === 'Home') {
      e.preventDefault(); frameCamera();
    } else if (e.key === '[' || e.key === ']') step(e.key === '[' ? -1 : 1);
  });
  let pointer;
  renderer.domElement.addEventListener('pointerdown', e => { pointer = [e.clientX,e.clientY]; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (e.button !== 0 || !pointer || Math.hypot(e.clientX-pointer[0],e.clientY-pointer[1]) > 5) return;
    const r = dom.getBoundingClientRect();
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2((e.clientX-r.left)/r.width*2-1, 1-(e.clientY-r.top)/r.height*2),camera);
    const hit = ray.intersectObjects([...views.values()].filter(v => v.group.visible)
      .flatMap(v => [v.mesh,...v.ring.children,...(v.marker.visible ? [v.marker] : [])]),false)[0];
    const disturbance = wind.hit(ray.ray);
    if (disturbance && disturbance.distance < (hit?.distance ?? Infinity)) choose(CME,disturbance.id);
    else if (hit) choose(hit.object.userData.bodyId);
    dom.focus({preventScroll:true});
  });
}

function updateProjection() {
  projectionDirty = false;
  const width = dom.clientWidth, height = dom.clientHeight;
  camera.aspect = width / height;
  if (selected !== 10 || width >= 620) {
    camera.clearViewOffset();
    return;
  }
  const bounds = dom.getBoundingClientRect();
  const hudEdge = (ids, edge) => ids.map(id => $(id)).filter(el => el.offsetHeight)
    .map(el => el.getBoundingClientRect()[edge] - bounds.top);
  const top = Math.max(0,...hudEdge(['scene-controls','inspector'],'bottom'));
  const bottom = Math.min(height,...hudEdge(['wind','timeline'],'top'));
  const center = bottom > top ? (top + bottom)*.5 : height*.5;
  camera.setViewOffset(width,height,0,height*.5-center,width,height);
}

async function main() {
  const response = await fetch('./data/catalog.json?v=pluto-1');
  if (!response.ok) throw new Error('Object catalog could not be loaded.');
  [catalog, planets] = await Promise.all([response.json(),loadPack('planets','?v=pluto-1')]);
  for (const b of catalog.bodies) {
    b.moons = catalog.bodies.filter(m => m.parent === b.id && b.id !== 10);
    bodies.set(b.id, b);
  }
  renderer = new T.WebGLRenderer({antialias:true, alpha:false, logarithmicDepthBuffer:true,
    preserveDrawingBuffer: query.has('qa')});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.65));
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.setClearColor(0x080a10);
  dom.prepend(renderer.domElement);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = .11;
  controls.minDistance = 1e-8;
  controls.maxDistance = 140;
  controls.zoomSpeed = .85;
  const ambient = new T.AmbientLight(0xf2f6ff, .32);
  const light = new T.DirectionalLight(0xfff1db, 2.65);
  scene.add(ambient, light, light.target);
  loadSky();
  const sphere = new T.SphereGeometry(1, 64, 40);
  sun = createSun(T);
  shadows = makeShadows(T,bodies.get(10).radii[0]/catalog.auKm);
  terrain = makeTerrain(T);
  constellations = createConstellations(T,scene,catalog.matrix);
  const markerCanvas = document.createElement('canvas');
  markerCanvas.width = markerCanvas.height = 32;
  const markerContext = markerCanvas.getContext('2d');
  markerContext.fillStyle = '#fff';
  markerContext.beginPath();
  markerContext.arc(16,16,14,0,2*Math.PI);
  markerContext.fill();
  markerMap = new T.CanvasTexture(markerCanvas);
  // The centered meridian of an east-positive map is +X; east lies toward -Z.
  for (const body of catalog.bodies) createBody(body, sphere);
  magnetic = makeMagneticFields(T, views);
  wind = makeWind(T, scene, catalog.auKm, (mode, enterEvent) => {
    if ((mode === 'cme' && (enterEvent || !selected)) || (mode !== 'cme' && selected === CME)) choose(0);
    stamp = null;
  }, {
    now: () => time,
    seek: setTime,
    pause: () => setPlaying(false),
    toggle: playToggle,
    earthAt(ms) {
      return toWorld(packPosition(planets, 399, epochSeconds(ms, catalog.leap)));
    },
  });
  bind();
  const resize = () => {
    camera.aspect = dom.clientWidth / dom.clientHeight;
    renderer.setSize(dom.clientWidth, dom.clientHeight, false);
    projectionDirty = true;
  };
  new ResizeObserver(resize).observe(dom);
  const hudObserver = new ResizeObserver(() => { projectionDirty = true; });
  for (const id of ['scene-controls','inspector','wind','timeline']) hudObserver.observe($(id));
  resize();
  notice('');
  choose(catalog.bodies.find(b => b.name.toLowerCase() === (query.get('body')||'').toLowerCase())?.id ?? 0);
  let past = performance.now(), readoutAt = 0;
  function animate(now) {
    const dt = Math.min(.25, (now-past)/1000);
    past = now;
    if (playing) {
      const next = time + Number($('rate').value)*DAY*1000*dt;
      const range = wind.playbackRange;
      const looped = range && next >= range.last;
      time = looped ? range.first + wrap(next-range.first, range.last-range.first) : clamp(next, START, END);
      if (looped || now > readoutAt) { setTime(time,true); readoutAt = now+140; }
      if (!range && time >= END) setPlaying(false);
    }
    updateState();
    followCME();
    if (projectionDirty) updateProjection();
    controls.update();
    constellations.update(camera,dom.clientHeight);
    terrain.update(views.get(selected),camera,dom.clientHeight,shadowsOn);
    const sunPixels = views.get(10).radius*dom.clientHeight /
      (2*Math.tan(camera.fov*DEG/2)*Math.max(camera.position.length(),camera.near));
    sun.tick(now,sunPixels);
    renderer.render(scene,camera);
    labels();
    requestAnimationFrame(animate);
  }
  if (query.has('qa')) window.solarQA = {
    setEarthDetail(visible) { views.get(399).setEarthDetail(visible); },
    earthView(day) {
      const v = views.get(399);
      const distance = camera.position.distanceTo(v.world);
      const direction = v.world.clone().normalize().multiplyScalar(day ? -1 : 1);
      if (!day) direction.addScaledVector(worldUp,.48).normalize();
      camera.position.copy(v.world).addScaledVector(direction,distance);
      controls.update();
    },
    setSky(visible) {
      scene.background = visible && milkyWay ? milkyWay : darkSky;
    },
    cmeScreen() {
      const point = wind.centre(cmePoint)?.project(camera);
      const box = dom.getBoundingClientRect();
      return point && [box.left+(point.x*.5+.5)*box.width,box.top+(1-point.y)*.5*box.height];
    },
    state: () => ({time, renderedTime, selected, overview, target:target.toArray(), camera:camera.position.toArray(),
      controlsTarget:controls.target.toArray(), count:views.size, orbitsOn, axesOn, playing,
      parentLocked, parentScreen:orbitParent()?.world.clone().project(camera).toArray() ?? null,
      sunScreen:views.get(10).world.clone().project(camera).toArray(),
      magneticOn, magnetic:magnetic.state(activeSystem()),
      renderer:renderer.info.render, wind:wind.mode, parker:wind.parkerState, shadowsOn,
      skyReady:!!milkyWay, skyWidth:milkyWay?.image.width,
      maxTextureSize:renderer.capabilities.maxTextureSize,
      constellations:constellations.visible(),
      earthDetail:['lights','clouds'].every(name=>views.get(399).earthDetail[name]),
      cme:{...wind.cmeState, centre:wind.centre(cmePoint)?.toArray() ?? null},
      bodies:[...views.values()].map(v => ({id:v.body.id, visible:v.group.visible,
        texture:v.mapReady ?? false, radius:v.radius, position:v.world.toArray(), marker:v.marker.visible,
        tilt:v.frame.quaternion.toArray(), frameScale:v.frame.scale.x, ringExtent:v.ringExtent,
        shadowCasters:shadows.casters(v.body.id),
        terrain:v.terrain ? {active:!!v.terrain.shadows.value,loaded:!!v.terrain.asset,
          source:v.terrain.asset?.source,error:v.terrain.error} : null,
        line:v.line?.visible ?? false,
        orbitCentre:v.line?.visible ? v.line.position.toArray() : null,
        orbitPath:v.body.id===selected && v.line?.visible ?
          Array.from(v.line.geometry.attributes.position.array.slice(0,3*v.line.geometry.drawRange.count)) : null,
        orbitSample:v.line?.visible
          ? Array.from(v.line.geometry.attributes.position.array.slice(0,3),n => n*v.line.scale.x) : null}))})
  };
  requestAnimationFrame(animate);
}

main().catch(error => { console.error(error); notice(`Viewer unavailable: ${error.message}`); });
