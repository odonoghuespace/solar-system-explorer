import { terrainCode, terrainIds, terrainUniforms } from './terrain.js';

const MAX_CASTERS = 8;

export const ringRanges = {
  599: [[122500, 129000, 0xa98b73, .29]],
  699: [[74658, 136775, 0xffffff, .95]],
  799: [[41837, 41887, 0x8a969c, .55], [44702, 44758, 0x9a969c, .62],
    [47572, 47628, 0x9baab0, .62], [51120, 51290, 0xbec7cb, .78]],
  899: [[41900, 42000, 0x847d74, .21], [53200, 53300, 0xa9937d, .25],
    [62900, 63000, 0xbda68a, .35]],
};

// Shadow opacities are illustrative, with separate Saturn C, B and A bands.
const ringOpacity = {
  599: [[122500,129000,.015]],
  699: [[74658,92000,.28],[92000,117580,.88],[122170,136775,.64]],
  799: ringRanges[799].map(([a,b]) => [a,b,.45]),
  899: ringRanges[899].map(([a,b]) => [a,b,.10]),
};

const shadowCode = `
varying vec3 shadowPoint;
uniform vec3 toSun;
uniform float solarAngle;
uniform vec4 shadowBodies[${MAX_CASTERS}];
uniform int shadowCount;
uniform vec3 ringNormal;
uniform vec4 globeBlocker;
uniform vec3 ringBands[4];

float diskCoverage(float d,float a,float b) {
  if (d >= a+b) return 0.0;
  if (d <= abs(a-b)) return min(1.0,b*b/(a*a));
  float a2=a*a, b2=b*b, d2=d*d;
  float x=clamp((d2+a2-b2)/(2.0*d*a),-1.0,1.0);
  float y=clamp((d2+b2-a2)/(2.0*d*b),-1.0,1.0);
  float k=max(0.0,(-d+a+b)*(d+a-b)*(d-a+b)*(d+a+b));
  return clamp((a2*acos(x)+b2*acos(y)-0.5*sqrt(k))/(PI*a2),0.0,1.0);
}

// Projection onto the occluder's plane; source size grows with ray length.
float bodyShadow(vec3 ray, vec3 delta, float radius) {
  float lengthAlong=dot(delta,ray);
  if (lengthAlong<=0.0) return 1.0;
  float distance=length(delta-ray*lengthAlong);
  return 1.0-diskCoverage(distance,max(1e-6,lengthAlong*solarAngle),radius);
}

vec3 flatten(vec3 p) {
  return p+ringNormal*dot(p,ringNormal)*globeBlocker.x;
}

float ringLight(vec3 point,vec3 ray) {
  float denom=dot(ray,ringNormal);
  if (abs(denom)<1e-7) return 1.0;
  float hit=-dot(point,ringNormal)/denom;
  if (hit<=0.0 || hit>8.0) return 1.0;
  float r=length(point+hit*ray);
  float w=max(0.00008,hit*solarAngle*0.22/max(0.08,abs(denom)));
  float transmission=1.0;
  for (int i=0;i<4;i++) {
    vec3 band=ringBands[i];
    float edge=smoothstep(band.x-w,band.x+w,r)*(1.0-smoothstep(band.y-w,band.y+w,r));
    transmission*=1.0-band.z*edge;
  }
  return transmission;
}

float sunlightAt(vec3 point) {
  float light=1.0;
  for (int i=0;i<${MAX_CASTERS};i++) {
    if (i>=shadowCount) break;
    vec4 body=shadowBodies[i];
    light*=bodyShadow(toSun,body.xyz-point,body.w);
  }
  #ifdef SHADOW_RING_RECEIVER
    if (globeBlocker.w>0.0) light*=bodyShadow(normalize(flatten(toSun)),flatten(-point),1.0);
  #endif
  #ifdef SHADOW_RING_CASTER
    if (ringBands[0].z>0.0) {
      vec3 crossAxis=normalize(cross(toSun,abs(toSun.y)>0.9 ? vec3(1.,0.,0.) : vec3(0.,1.,0.)));
      vec3 across=cross(toSun,crossAxis);
      light*=0.2*(ringLight(point,toSun)
        +ringLight(point,normalize(toSun+0.67*solarAngle*crossAxis))
        +ringLight(point,normalize(toSun-0.67*solarAngle*crossAxis))
        +ringLight(point,normalize(toSun+0.67*solarAngle*across))
        +ringLight(point,normalize(toSun-0.67*solarAngle*across)));
    }
  #endif
  return light;
}
`;

export function makeShadows(T, solarRadiusAU) {
  const records = new Map();
  const rotation = new T.Matrix4();
  const delta = new T.Vector3(), offset = new T.Vector3(), ray = new T.Vector3();
  const darkGlobe = T.ShaderChunk.lights_fragment_begin.replace(
    'getDirectionalLightInfo( directionalLight, directLight );',
    `getDirectionalLightInfo( directionalLight, directLight );
     directLight.direction = normalize(mat3(viewMatrix) * toSun);
     directLight.color *= sunlightAt(shadowPoint);`);

  function attach(material, view, isRing=false) {
    const body = view.body;
    const data = records.get(body.id) ?? {
      casters: [], toSun:{value:new T.Vector3()}, solarAngle:{value:0},
      shadowBodies:{value:Array.from({length:MAX_CASTERS},() => new T.Vector4())},
      shadowCount:{value:0}, ringNormal:{value:new T.Vector3(0,1,0)},
      globeBlocker:{value:new T.Vector4(body.radii[0]/body.radii[2]-1,0,0,0)},
      ringBands:{value:Array.from({length:4},() => new T.Vector3())},
    };
    records.set(body.id,data);
    const hasRings = !!ringOpacity[body.id];
    const terrain = !isRing && terrainIds.has(body.id) ? terrainUniforms(T) : null;
    if (terrain) view.terrain = terrain;
    material.customProgramCacheKey = () => `solar-shadows-${isRing}-${hasRings}-${!!terrain}`;
    material.onBeforeCompile = shader => {
      const {casters,...uniforms} = data;
      Object.assign(shader.uniforms,uniforms,{physicalScale:view.physicalScale});
      shader.vertexShader = 'varying vec3 shadowPoint;\nuniform float physicalScale;\n'+
        shader.vertexShader.replace('#include <project_vertex>',
          '#include <project_vertex>\nshadowPoint = (mat3(modelMatrix) * transformed) * physicalScale;');
      const define = isRing ? '#define SHADOW_RING_RECEIVER\n' : hasRings ? '#define SHADOW_RING_CASTER\n' : '';
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
        '#include <common>\n'+define+shadowCode+(terrain ? terrainCode : ''));
      if (terrain) Object.assign(shader.uniforms,{
        terrainEnabled:terrain.enabled, terrainShadows:terrain.shadows, terrainGrid:terrain.grid,
        terrainParams:terrain.params, terrainWorldToBody:terrain.worldToBody,
      });
      const terrainLight = terrain ? `
        float localLight=1.0;
        if (terrainEnabled>0.0) {
          vec3 terrainUnit=normalize(terrainWorldToBody*shadowPoint);
          float radius=terrainRadius(terrainUnit);
          vec3 localNormal=terrainNormal(terrainUnit,radius);
          if (terrainShadows>0.0) {
            vec3 sunLocal=normalize(terrainWorldToBody*toSun);
            localLight=terrainLight(terrainUnit,radius,localNormal,sunLocal);
          }
          normal=normalize(mat3(viewMatrix)*transpose(terrainWorldToBody)*localNormal);
        }
      `+darkGlobe.replace('sunlightAt(shadowPoint)','sunlightAt(shadowPoint)*localLight') : darkGlobe;
      shader.fragmentShader = isRing
        ? shader.fragmentShader.replace('#include <opaque_fragment>',
          'outgoingLight *= 0.08 + 0.92*sunlightAt(shadowPoint);\n#include <opaque_fragment>')
        : shader.fragmentShader.replace('#include <lights_fragment_begin>',terrainLight);
    };
  }

  function update(views, enabled) {
    const visible = [...views.values()].filter(v => v.group.visible && v.body.id !== 10);
    for (const view of visible) {
      const {body,physical,frame,physicalRadius,ringExtent} = view;
      const data = records.get(body.id);
      if (!data) continue;
      const {toSun,solarAngle,shadowCount,shadowBodies,ringNormal,globeBlocker,ringBands} = data;
      const distance = physical.length();
      ray.copy(physical).divideScalar(-distance);
      toSun.value.copy(ray);
      solarAngle.value = solarRadiusAU/distance;
      ringNormal.value.set(0,1,0).applyQuaternion(frame.quaternion);
      if (view.terrain) {
        view.terrain.worldToBody.value
          .setFromMatrix4(rotation.makeRotationFromQuaternion(frame.quaternion)).transpose();
      }
      globeBlocker.value.w = Number(enabled);
      const bands = enabled ? ringOpacity[body.id] ?? [] : [];
      ringBands.value.forEach((vec,i) => {
        const [a,b,opacity] = bands[i] ?? [0,0,0];
        vec.set(a/body.radii[0],b/body.radii[0],opacity);
      });
      const casters = [];
      if (enabled) for (const other of visible) {
        if (other === view) continue;
        delta.subVectors(other.physical,physical);
        const along = delta.dot(ray);
        if (along <= 0 || along >= distance) continue;
        const miss = offset.copy(delta).addScaledVector(ray,-along).length();
        const cone = along*solarAngle.value;
        if (miss <= view.physicalRadius*ringExtent + other.physicalRadius + cone) {
          casters.push({id:other.body.id,x:delta.x,y:delta.y,z:delta.z,r:other.physicalRadius,miss});
        }
      }
      casters.sort((a,b) => a.miss-b.miss);
      shadowCount.value = Math.min(MAX_CASTERS,casters.length);
      data.casters = casters.slice(0,shadowCount.value).map(c => c.id);
      for (let i = 0; i < shadowCount.value; i++) {
        const c = casters[i];
        shadowBodies.value[i].set(c.x,c.y,c.z,c.r).multiplyScalar(1/physicalRadius);
      }
    }
  }
  return {attach,update,casters:id => records.get(id)?.casters ?? []};
}
