export const terrainIds = new Set([301, 499, 401, 402, 601, 602, 607]);
const assetCache = new Map();
const SMALL_SHAPES = new Set([401,402,607]);

async function loadTerrain(T, id) {
  const response = await fetch(`./assets/terrain/${id}.bin.gz`);
  if (!response.ok) throw new Error(`Terrain file HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  // Some static servers send .gz with Content-Encoding; accept either form.
  const packed = new Uint8Array(bytes);
  const raw = packed[0] === 0x1f && packed[1] === 0x8b
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : bytes;
  const offset = new DataView(raw).getUint32(0,true);
  const info = JSON.parse(new TextDecoder().decode(new Uint8Array(raw,4,offset-4)));
  const {width,height,min,max} = info, size = width*height;
  if (width < 2 || height*2 !== width || raw.byteLength !== offset+2*size || !(min > 0 && max > min)) {
    throw new Error('Invalid terrain file');
  }
  const dx = new Uint8Array(raw,offset);
  const radii = new Uint8Array(2*size);
  for (let y=0, i=0; y<height; y++) {
    let radius = 0;
    for (let x=0; x<width; x++, i++) {
      radius = (radius + dx[i] + (dx[i+size]<<8)) & 65535;
      radii[2*i] = radius & 255;
      radii[2*i+1] = radius >> 8;
    }
  }
  const texture = new T.DataTexture(radii,width,height,T.RGFormat);
  texture.wrapS = T.RepeatWrapping;
  texture.needsUpdate = true;
  return {...info,texture};
}

function shapeGeometry(T, asset, view) {
  const geometry = new T.SphereGeometry(1,128,80);
  const points = geometry.attributes.position, {width,height} = asset;
  const heights = asset.texture.image.data;
  for (let i=0; i<points.count; i++) {
    const x = points.getX(i), y = points.getY(i), z = points.getZ(i);
    const u = .5+Math.atan2(-z,x)/(2*Math.PI);
    const v = .5-Math.asin(Math.max(-1,Math.min(1,y)))/Math.PI;
    const column = ((Math.floor(u*width)%width)+width)%width;
    const row = Math.min(height-1,Math.max(0,Math.floor(v*height)));
    const i2 = 2*(row*width+column);
    const r = (asset.min+(asset.max-asset.min)*(heights[i2]+256*heights[i2+1])/65535)
      /view.body.radii[0];
    points.setXYZ(i,x*r,y*r/view.mesh.scale.y,z*r/view.mesh.scale.z);
  }
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

export function makeTerrain(T) {
  let previous;
  function update(view, camera, viewportHeight, enabled) {
    const state = view?.terrain;
    if (previous && previous !== state) {
      previous.enabled.value = 0;
      previous.shadows.value = 0;
    }
    previous = state;
    if (!state) return;
    const pixels = view.radius*viewportHeight /
      (2*Math.tan(camera.fov*Math.PI/360)*camera.position.distanceTo(view.world));
    state.enabled.value = Number(!!state.asset && view.group.visible && pixels >= 95);
    state.shadows.value = Number(enabled && !!state.enabled.value);
    if (!enabled || !view.group.visible || pixels < 95 || state.requested) return;
    state.requested = true;
    const id = view.body.id;
    if (!assetCache.has(id)) assetCache.set(id,loadTerrain(T,id));
    assetCache.get(id).then(asset => {
      state.asset = asset;
      state.grid.value = asset.texture;
      const radius = view.body.radii[0];
      state.params.value.set(asset.width,asset.height,asset.min/radius,asset.max/radius);
      if (SMALL_SHAPES.has(id)) view.mesh.geometry = shapeGeometry(T,asset,view);
    }).catch(error => {
      state.error = error.message;
      console.warn(`Terrain unavailable for ${view.body.name}: ${error.message}`);
    });
  }
  return {update};
}

export function terrainUniforms(T) {
  return {
    enabled:{value:0}, shadows:{value:0}, grid:{value:null}, params:{value:new T.Vector4()},
    worldToBody:{value:new T.Matrix3()}, asset:null, requested:false,
  };
}

export const terrainCode = `
uniform float terrainEnabled;
uniform float terrainShadows;
uniform sampler2D terrainGrid;
uniform vec4 terrainParams;
uniform mat3 terrainWorldToBody;

float terrainRadius(vec3 unit) {
  vec2 uv=vec2(0.5+atan(-unit.z,unit.x)/(2.0*PI),
               0.5-asin(clamp(unit.y,-1.0,1.0))/PI);
  vec2 pixel=uv*terrainParams.xy-0.5;
  vec2 base=floor(pixel);
  vec2 f=fract(pixel);
  vec2 stepUV=1.0/terrainParams.xy;
  vec2 p=(base+0.5)*stepUV;
  vec2 a=texture2D(terrainGrid,p).rg, b=texture2D(terrainGrid,p+vec2(stepUV.x,0.0)).rg;
  vec2 c=texture2D(terrainGrid,p+vec2(0.0,stepUV.y)).rg, d=texture2D(terrainGrid,p+stepUV).rg;
  float relative=dot(mix(mix(a,b,f.x),mix(c,d,f.x),f.y),vec2(1.0,256.0)/257.0);
  return mix(terrainParams.z,terrainParams.w,relative);
}

// Derive the tilted surface normal from measured neighbouring radii.
vec3 terrainNormal(vec3 u, float r) {
  vec3 axis=abs(u.y)<0.99 ? vec3(0.0,1.0,0.0) : vec3(0.0,0.0,1.0);
  vec3 a=normalize(cross(axis,u));
  vec3 b=cross(u,a);
  float d=2.0*PI/terrainParams.x;
  float da=terrainRadius(normalize(u+a*d))-terrainRadius(normalize(u-a*d));
  float db=terrainRadius(normalize(u+b*d))-terrainRadius(normalize(u-b*d));
  return normalize(u-(da*a+db*b)/(2.0*d*r));
}

float terrainLight(vec3 u, float r, vec3 normalLocal, vec3 sunLocal) {
  if (dot(normalLocal,sunLocal)<=0.0) return 0.0;
  float spacing=2.0*PI/terrainParams.x;
  float distance=spacing*0.67;
  vec3 start=u*r;
  float clearance=1.0;
  for (int i=0; i<25; i++) {
    vec3 p=start+distance*sunLocal;
    float lengthP=length(p);
    if (lengthP>terrainParams.w && dot(p,sunLocal)>0.0) break;
    float altitude=lengthP-terrainRadius(p/lengthP);
    float bias=max(0.000002,spacing*0.002);
    clearance=min(clearance,smoothstep(-distance*solarAngle-bias,distance*solarAngle+bias,altitude+bias));
    if (clearance<0.01) break;
    distance*=1.24;
  }
  return clearance;
}
`;
