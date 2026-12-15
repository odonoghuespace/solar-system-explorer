const modelKeys = new Map([
  [399, 'earth'], [599, 'jupiter'], [699, 'saturn'],
  [799, 'uranus'], [899, 'neptune'],
]);

export function makeMagneticFields(T, views) {
  const groups = new Map();
  let request, visible = null;
  const line = new T.LineBasicMaterial({color:0x89cfff, transparent:true, opacity:.63, depthWrite:false});
  const arrow = new T.MeshBasicMaterial({color:0xd3edff, transparent:true, opacity:.85, depthWrite:false});
  const cone = new T.ConeGeometry(.026,.11,8);
  const up = new T.Vector3(0,1,0);

  function build(models) {
    for (const [id, key] of modelKeys) {
      const model = models[key];
      const group = new T.Group();
      group.visible = false;
      for (const path of model.paths) {
        // Model XYZ is prime meridian, east, north; the globe uses +X, -Z, +Y.
        const points = path.map(([x,y,z]) => new T.Vector3(x,z,-y));
        const trace = new T.Line(new T.BufferGeometry().setFromPoints(points),line);
        group.add(trace);
        const middle = Math.floor(points.length/2);
        const head = new T.Mesh(cone,arrow);
        head.position.copy(points[middle]);
        head.quaternion.setFromUnitVectors(up,points[middle+1].clone().sub(points[middle-1]).normalize());
        group.add(head);
      }
      views.get(id).frame.add(group);
      groups.set(id,{group,name:model.name,lines:model.paths.length});
    }
  }

  return {
    supports: id => modelKeys.has(id),
    load() {
      request ??= fetch('./data/magnetic-fields.json').then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }).then(build).catch(error => {
        request = null;
        throw error;
      });
      return request;
    },
    show(id) {
      const next = groups.get(id) ?? null;
      if (visible === next) return;
      if (visible) visible.group.visible = false;
      visible = next;
      if (visible) visible.group.visible = true;
    },
    state(id) {
      const model = groups.get(id);
      return model ? {id,visible:model.group.visible,name:model.name,lines:model.lines} : null;
    },
  };
}
