import { parkerAzimuth } from './ephemeris.js';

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

  function colorAt(value) {
    const coord = Math.max(0, Math.min(3, (value-250)*3/500));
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

  async function prepare() {
    const [a,b] = await Promise.all([fetch('./data/surf.json'),fetch('./data/surf.bin')]);
    if (!a.ok || !b.ok) throw new Error('SURF run data could not be loaded.');
    const [metadata, binary] = await Promise.all([a.json(),b.arrayBuffer()]);
    const ni = metadata.r.length,nj = metadata.lon.length;
    if (binary.byteLength !== 2*ni*nj*metadata.days.length) throw new Error('SURF data are incomplete.');
    data = new Uint16Array(binary);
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
    mesh = new T.Mesh(geometry,new T.MeshBasicMaterial({vertexColors:true, side:T.DoubleSide,
      transparent:true, opacity:.68, depthWrite:false}));
    mesh.visible = false;
    mesh.renderOrder = -1;
    group.add(mesh);
    $('run-frame').max = metadata.days.length-1;
    $('run-note').textContent = `SURF ${metadata.version} · synthetic boundary`;
    meta = metadata;
    drawSurf();
  }

  $('wind-speed').oninput = drawParker;
  $('run-frame').oninput = drawSurf;
  $('wind-mode').onchange = async e => {
    mode = e.currentTarget.value;
    $('parker-pane').hidden = mode !== 'parker';
    $('surf-pane').hidden = mode !== 'surf';
    guides.visible = mode === 'parker';
    group.visible = mode !== 'off';
    if (mesh) mesh.visible = mode === 'surf';
    if (mode === 'parker') drawParker();
    if (mode === 'surf' && !meta) {
      $('run-note').textContent = 'Loading SURF example...';
      try {
        loading ??= prepare();
        await loading;
        mesh.visible = mode === 'surf';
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
    update(_et, sun) {
      if (mode === 'off' || !sun) return;
      group.quaternion.setFromUnitVectors(new T.Vector3(0,1,0), new T.Vector3(...sun.north));
    }
  };
}
