import * as THREE from 'three';

export function updateResourceBatches(scene) {
  const groups = new Map();
  for (const model of scene.models.values()) {
    model.userData.resourceParts = [];
    if (!model.visible || !model.userData.batchResource) continue;
    if (!model.userData.resourceArtwork) {
      model.userData.resourceArtwork = model.children.filter(mesh => mesh.isMesh && mesh !== model.userData.ring);
      model.remove(...model.userData.resourceArtwork);
    }
    for (const mesh of model.userData.resourceArtwork) {
      const key = `${mesh.geometry.uuid}:${mesh.material.uuid}:${Math.floor(model.position.x / 32)}:${Math.floor(model.position.z / 32)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ model, mesh });
      mesh.visible = false;
    }
  }
  for (const [key, entries] of groups) {
    let batch = scene.resourceBatches.get(key);
    if (!batch || batch.instanceMatrix.count < entries.length) {
      const capacity = 2 ** Math.ceil(Math.log2(Math.max(8, entries.length)));
      const replacement = new THREE.InstancedMesh(entries[0].mesh.geometry, entries[0].mesh.material, capacity);
      replacement.castShadow = entries[0].mesh.castShadow;
      replacement.receiveShadow = entries[0].mesh.receiveShadow;
      if (batch) { scene.entityRoot.remove(batch); batch.dispose(); }
      batch = replacement;
      scene.resourceBatches.set(key, batch);
      scene.entityRoot.add(batch);
    }
    batch.count = entries.length;
    batch.userData.resources = entries.map(({ model }) => model);
    entries.forEach(({ model, mesh }, index) => {
      model.updateMatrix(); mesh.updateMatrix();
      batch.setMatrixAt(index, scene.resourceMatrix.multiplyMatrices(model.matrix, mesh.matrix));
      model.userData.resourceParts.push({ batch, mesh, index });
    });
    batch.instanceMatrix.needsUpdate = true;
    batch.computeBoundingSphere();
  }
  for (const [key, batch] of scene.resourceBatches) if (!groups.has(key)) {
    batch.count = 0; batch.userData.resources = [];
  }
  scene.resourceBatchesDirty = false;
}
