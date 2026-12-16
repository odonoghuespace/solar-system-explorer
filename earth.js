// Layer clouds and city lights on the globe without changing eclipse shading.
export function addEarthDetail(T, view, loader) {
  const material = view.mesh.material;
  const baseCompile = material.onBeforeCompile;
  const empty = new T.DataTexture(new Uint8Array([0,0,0,255]),1,1);
  empty.needsUpdate = true;
  const lights = {value:empty}, clouds = {value:empty};
  view.earthDetail = {lights:false, clouds:false};
  for (const [name, uniform] of [['lights',lights],['clouds',clouds]]) {
    loader.load(`./assets/maps/earth-${name}.webp`, map => {
      map.wrapS = T.RepeatWrapping;
      uniform.value = map;
      view.earthDetail[name] = true;
      view.earthDetail[name+'Map'] = map;
    });
  }
  const baseCacheKey = material.customProgramCacheKey();
  material.customProgramCacheKey = () => baseCacheKey + '-earth-detail';
  material.onBeforeCompile = shader => {
    baseCompile(shader);
    Object.assign(shader.uniforms,{earthLights:lights,earthClouds:clouds});
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D earthLights;
        uniform sampler2D earthClouds;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float cloud = 0.0;
        #ifdef USE_MAP
          cloud = 0.90 * smoothstep(0.08, 0.95, texture2D(earthClouds,vMapUv).r);
          diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.76,0.82,0.90),cloud);
        #endif`)
      .replace('#include <opaque_fragment>', `
        float solarZenith = dot(normalize(shadowPoint),toSun);
        float daylight = smoothstep(-0.14,0.10,solarZenith);
        outgoingLight *= mix(0.115,1.0,daylight);
        #ifdef USE_MAP
          float city = texture2D(earthLights,vMapUv).r;
          outgoingLight += vec3(1.0,0.68,0.34)*city*0.82*(1.0-daylight)*(1.0-0.82*cloud);
        #endif
        float rim = pow(1.0 - clamp(dot(normal,normalize(vViewPosition)),0.0,1.0),4.0);
        outgoingLight += rim * smoothstep(-0.24,0.58,solarZenith) * vec3(0.025,0.085,0.19);
        #include <opaque_fragment>`);
  };
  return visible => {
    lights.value = visible ? view.earthDetail.lightsMap ?? empty : empty;
    clouds.value = visible ? view.earthDetail.cloudsMap ?? empty : empty;
  };
}
