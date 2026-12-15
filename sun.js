const noise = `
float hash(vec3 p) {
  p=fract(p*0.3183099+vec3(.11,.31,.47))*17.;
  return fract(p.x*p.y*p.z*(p.x+p.y+p.z));
}
float noise3(vec3 p) {
  vec3 i=floor(p),u=fract(p);
  u=u*u*(3.-2.*u);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),u.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),u.x),u.y),
    mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),u.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),u.x),u.y),u.z);
}
`;

export function createSun(T) {
  const age = {value:0};
  const surface = new T.ShaderMaterial({
    uniforms:{age},
    vertexShader:`
      varying vec3 p;
      varying float facing;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main() {
        p=position;
        vec4 mvPosition=modelViewMatrix*vec4(position,1.);
        facing=max(0.,dot(normalize(normalMatrix*normal),normalize(-mvPosition.xyz)));
        gl_Position=projectionMatrix*mvPosition;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      uniform float age;
      varying vec3 p;
      varying float facing;
      #include <logdepthbuf_pars_fragment>
      ${noise}
      void main() {
        #include <logdepthbuf_fragment>
        vec3 n=normalize(p);
        vec3 drift=vec3(0.,age*.023,-age*.018);
        vec3 warped=n+0.055*vec3(noise3(n*7.+drift),noise3(n*8.+13.-drift),noise3(n*8.+31.+drift));
        float cells=noise3(warped*20.+drift*.8)*0.58+noise3(warped*45.-drift)*0.29+noise3(n*92.+drift*2.)*.13;
        float granules=smoothstep(.28,.67,cells);
        float mottling=noise3(warped*5.+drift*.15);
        float brightPatch=smoothstep(.66,.83,mottling)*smoothstep(.46,.69,cells);
        float spots=smoothstep(.77,.89,noise3(n*7.+9.))*smoothstep(.45,.64,noise3(n*27.+drift*.15));
        vec3 dark=vec3(.80,.065,.008), hot=vec3(1.,.70,.18);
        vec3 col=mix(dark,hot,.27+.67*granules);
        col=mix(col,vec3(1.,.91,.55),brightPatch*.70);
        col*=mix(.61,1.,pow(facing,.56))*(1.-.60*spots);
        col+=vec3(1.,.18,.018)*.12*pow(1.-facing,7.);
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }`,
  });
  const effects = new T.Group();
  const corona = new T.Mesh(new T.PlaneGeometry(4.8,4.8),new T.ShaderMaterial({
    uniforms:{age},
    transparent:true, depthWrite:false, blending:T.AdditiveBlending,
    vertexShader:`
      varying vec2 q;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){
        q=position.xy;
        float radius=length(modelMatrix[0].xyz);
        vec4 mvPosition=modelViewMatrix*vec4(0.,0.,0.,1.);
        mvPosition.xy+=position.xy*radius;
        gl_Position=projectionMatrix*mvPosition;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      varying vec2 q;
      uniform float age;
      #include <logdepthbuf_pars_fragment>
      ${noise}
      void main(){
        #include <logdepthbuf_fragment>
        float r=length(q);
        if(r<.94 || r>=2.4) discard;
        vec2 n=q/max(r,.001);
        float stream=noise3(vec3(n*10.,age*.045+r*.9));
        float clump=noise3(vec3(n*4.,r*1.5-age*.035));
        float height=max(0.,r-1.);
        float edge=smoothstep(.94,1.04,r);
        float halo=exp(-height*11.)*.23+exp(-height*4.8)*.085;
        float spokes=pow(stream,.9)*pow(clump,2.)*exp(-height*5.8)*.38;
        float rim=exp(-abs(r-1.025)*45.)*.26;
        vec3 orange=mix(vec3(1.,.052,.004),vec3(1.,.48,.09),exp(-height*9.));
        gl_FragColor=vec4(orange,edge*(halo+rim+spokes)*(1.-smoothstep(1.75,2.4,r)));
        #include <colorspace_fragment>
      }`,
  }));
  corona.frustumCulled = false;
  effects.add(corona);

  const tubes = new T.Group();
  const fire = new T.ShaderMaterial({
    uniforms:{age},
    transparent:true, depthWrite:false, blending:T.AdditiveBlending,
    vertexShader:`
      uniform float age;
      varying vec2 filament;
      varying float pulse;
      #include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){
        filament=uv;
        float seed=dot(position,vec3(1.4,3.9,5.3));
        float live=.68+.32*sin(age*.46+seed*3.4);
        pulse=live;
        vec3 p=position+normalize(position)*max(0.,length(position)-1.)*.13*sin(age*.54+seed);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      uniform float age;
      varying vec2 filament;
      varying float pulse;
      #include <logdepthbuf_pars_fragment>
      void main(){
        #include <logdepthbuf_fragment>
        float wave=.56+.44*sin(filament.x*36.-age*3.+filament.y*3.);
        float ends=smoothstep(0.,.08,filament.x)*(1.-smoothstep(.90,1.,filament.x));
        vec3 hot=mix(vec3(1.,.031,.003),vec3(1.,.57,.10),wave*.72);
        gl_FragColor=vec4(hot,ends*pulse*(.30+.45*wave));
        #include <colorspace_fragment>
      }`,
  });
  let seed = 91334;
  const rand = () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for (let i=0;i<23;i++) {
    const y=rand()*1.70-.85, phi=i*2.399963;
    const r=Math.sqrt(1-y*y);
    const normal=new T.Vector3(r*Math.cos(phi),y,r*Math.sin(phi));
    const tangent=new T.Vector3().crossVectors(normal,new T.Vector3(.3,1,.1)).normalize();
    const binormal=new T.Vector3().crossVectors(normal,tangent).normalize();
    const width=.065+rand()*.14, height=.055+rand()*.15;
    for (let j=0;j<2;j++) {
      const points=[];
      for (let k=0;k<=12;k++) {
        const x=k/12, bell=Math.sin(Math.PI*x);
        points.push(normal.clone().addScaledVector(tangent,(2*x-1)*width)
          .addScaledVector(binormal,bell*(.045*Math.sin(x*6+phi)+(j-.5)*.023))
          .normalize().multiplyScalar(.994+bell*(height+j*.018)));
      }
      const path=new T.CatmullRomCurve3(points);
      tubes.add(new T.Mesh(new T.TubeGeometry(path,24,j ? .0037 : .0063,5,false),fire));
    }
  }
  effects.add(tubes);
  return {
    surface,effects,
    tick(now,screenRadius) {
      age.value=now*.001;
      tubes.visible=screenRadius>11;
      corona.visible=screenRadius>1.1;
    },
  };
}
