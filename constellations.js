import { DEG, toWorld } from './ephemeris.js';

export function createConstellations(T, scene, matrix) {
  const sky = new T.Group(), radius = 100;
  scene.add(sky);
  sky.visible = false;
  let loading, enabled = false;
  const labels = [];
  // Alpha blend in the opaque pass before any foreground bodies draw.
  const backdrop = {
    transparent:false, depthTest:false, depthWrite:false, toneMapped:false,
    blending:T.CustomBlending, blendSrc:T.SrcAlphaFactor, blendDst:T.OneMinusSrcAlphaFactor,
  };
  function direction([ra, dec]) {
    const lon = ra*DEG, lat = dec*DEG;
    const v = [Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat)];
    return new T.Vector3(...toWorld(matrix.map(row => row.reduce((s,m,i) => s+m*v[i],0))));
  }
  async function load() {
    const response = await fetch('./data/constellations.json');
    if (!response.ok) throw new Error('Could not load constellations');
    const {names, lines} = await response.json();
    const points = [];
    for (const line of lines) {
      for (let i=1; i<line.length; i++) {
        const a = direction(line[i-1]), b = direction(line[i]);
        const steps = Math.ceil(a.angleTo(b)/(1.25*DEG));
        let previous = a.clone().multiplyScalar(radius);
        for (let j=1; j<=steps; j++) {
          const next = a.clone().lerp(b,j/steps).normalize().multiplyScalar(radius);
          points.push(previous,next);
          previous = next;
        }
      }
    }
    const strokes = new T.LineSegments(new T.BufferGeometry().setFromPoints(points),
      new T.LineBasicMaterial({...backdrop,color:0x9baec8,opacity:.30}));
    strokes.renderOrder = -20;
    sky.add(strokes);
    for (const [name,ra,dec] of names) {
      const texture = document.createElement('canvas'), ctx = texture.getContext('2d');
      ctx.font = '26px Segoe UI, system-ui, sans-serif';
      texture.width = Math.ceil(ctx.measureText(name).width) + 12;
      texture.height = 42;
      ctx.font = '26px Segoe UI, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#cbd7e9';
      ctx.shadowColor = '#000';
      ctx.shadowBlur = 5;
      ctx.fillText(name,6,22);
      const map = new T.CanvasTexture(texture);
      map.colorSpace = T.SRGBColorSpace;
      const label = new T.Sprite(new T.SpriteMaterial({
        ...backdrop,map,opacity:.70,sizeAttenuation:false,
      }));
      label.position.copy(direction([ra,dec])).multiplyScalar(radius);
      label.renderOrder = -19;
      sky.add(label);
      labels.push(label);
    }
  }
  return {
    async setEnabled(on) {
      enabled = on;
      if (on && !loading) loading = load().catch(error => { loading = null; throw error; });
      sky.visible = false;
      if (on) {
        await loading;
        sky.visible = enabled;
      }
    },
    update(camera,height) {
      if (!sky.visible) return;
      sky.position.copy(camera.position);
      const pixelScale = Math.tan(camera.fov*DEG/2) / height;
      for (const label of labels) {
        const {width,height} = label.material.map.image;
        label.scale.set(width*pixelScale,height*pixelScale,1);
      }
    },
    visible: () => sky.visible,
  };
}
