import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { releaseBuildingOcclusion, updateBuildingOcclusion } from '../client/occlusion.js';

describe('building occlusion', () => {
  it('fades only an occluding building and restores its shared material', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 5, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const material = new THREE.MeshStandardMaterial();
    const building = new THREE.Group();
    building.userData.entity = { type: 'building' };
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(3, 5, 3), material);
    mesh.position.y = 2.5; building.position.z = 3; building.add(mesh);
    const other = new THREE.Group();
    other.userData.entity = { type: 'building' };
    const otherMesh = new THREE.Mesh(mesh.geometry, material);
    other.position.x = 8; other.add(otherMesh);
    const unit = new THREE.Group();
    unit.userData.entity = { type: 'unit' };
    const scene = new THREE.Scene(); scene.add(building, other, unit); scene.updateMatrixWorld(true);

    updateBuildingOcclusion(camera, [building, other, unit].values());
    expect(mesh.material).not.toBe(material);
    expect(mesh.material.opacity).toBeLessThan(1);
    expect(otherMesh.material).toBe(material);
    expect(material.opacity).toBe(1);

    unit.visible = false;
    updateBuildingOcclusion(camera, [building, other, unit].values());
    expect(mesh.material).toBe(material);
    unit.visible = true;
    updateBuildingOcclusion(camera, [building, other, unit].values());
    releaseBuildingOcclusion(building);
    expect(mesh.material).toBe(material);
  });
});
