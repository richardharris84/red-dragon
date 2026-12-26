import * as THREE from 'three';

const ray = new THREE.Raycaster();
const target = new THREE.Vector3();
const direction = new THREE.Vector3();

function setFaded(model, faded) {
  if (Boolean(model.userData.occlusionMaterials) === faded) return;
  if (!faded) {
    for (const { mesh, original, copies } of model.userData.occlusionMaterials) {
      mesh.material = original;
      copies.forEach(material => material.dispose());
    }
    delete model.userData.occlusionMaterials;
    return;
  }
  const saved = [];
  model.traverse(mesh => {
    if (!mesh.isMesh || mesh.userData.decorative || mesh === model.userData.ring || mesh.parent === model.userData.health?.parent) return;
    const original = mesh.material;
    const copies = (Array.isArray(original) ? original : [original]).map(material => {
      const copy = material.clone();
      copy.onBeforeCompile = material.onBeforeCompile;
      copy.customProgramCacheKey = material.customProgramCacheKey;
      copy.transparent = true;
      copy.opacity *= 0.28;
      copy.depthWrite = false;
      return copy;
    });
    mesh.material = Array.isArray(original) ? copies : copies[0];
    saved.push({ mesh, original, copies });
  });
  model.userData.occlusionMaterials = saved;
}

export function updateBuildingOcclusion(camera, models) {
  models = [...models];
  const visible = models.filter(model => model.visible && model.userData.entity &&
    (model.userData.entity.type === 'building' || !model.userData.entity.remembered));
  const buildings = visible.filter(model => model.userData.entity.type === 'building');
  const faded = new Set();
  for (const model of visible) {
    if (model.userData.entity.type !== 'unit') continue;
    target.setFromMatrixPosition(model.matrixWorld);
    target.y += 1;
    const screen = target.clone().project(camera);
    if (Math.abs(screen.x) > 1.1 || Math.abs(screen.y) > 1.1 || screen.z < -1 || screen.z > 1) continue;
    direction.subVectors(target, camera.position);
    ray.set(camera.position, direction.clone().normalize());
    ray.far = direction.length() - 0.05;
    for (const hit of ray.intersectObjects(buildings, true)) {
      let node = hit.object;
      while (node && !node.userData.entity) node = node.parent;
      if (node && hit.object !== node.userData.ring && hit.object.parent !== node.userData.health?.parent)
        faded.add(node);
    }
  }
  for (const model of models) if (model.userData.entity?.type === 'building') setFaded(model, faded.has(model));
}

export function releaseBuildingOcclusion(model) {
  if (model.userData.occlusionMaterials) setFaded(model, false);
}
