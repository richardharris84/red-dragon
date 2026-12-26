import * as THREE from 'three';
import { BUILDINGS } from '../shared/content.js';

const geometry = new THREE.ConeGeometry(0.55, 2, 5);
const outerMaterial = new THREE.MeshBasicMaterial({ color: '#ff6720', transparent: true, opacity: 0.82, depthWrite: false });
const innerMaterial = new THREE.MeshBasicMaterial({ color: '#ffcf58' });
const ignoreRaycast = () => {};

export function buildingFireLevel(entity) {
  if (entity.type !== 'building' || entity.remembered || !Number.isFinite(entity.hp) ||
      !Number.isFinite(entity.maxHp) || entity.maxHp <= 0) return 0;
  const duration = BUILDINGS[entity.kind].time;
  const remaining = THREE.MathUtils.clamp(entity.construction || 0, 0, duration);
  const expected = entity.maxHp * (1 - 0.9 * remaining / duration);
  const damage = expected - entity.hp;
  return damage <= entity.maxHp * 1e-9 ? 0 : THREE.MathUtils.clamp(damage / expected, 0, 1);
}

function createFire() {
  const group = new THREE.Group(), transform = new THREE.Object3D();
  for (const [material, scale] of [[outerMaterial, 1], [innerMaterial, 0.55]]) {
    const flames = new THREE.InstancedMesh(geometry, material, 3);
    flames.userData.decorative = true;
    flames.raycast = ignoreRaycast;
    for (let i = 0; i < 3; i++) {
      transform.position.set((i - 1) * 0.62, scale, i === 1 ? 0.3 : -0.15);
      transform.scale.set(scale, scale * (i === 1 ? 1.2 : 0.8), scale);
      transform.updateMatrix();
      flames.setMatrixAt(i, transform.matrix);
    }
    group.add(flames);
  }
  return group;
}

export function updateBuildingFire(model, entity) {
  const level = buildingFireLevel(entity);
  if (level && !model.userData.fire) {
    const group = createFire();
    group.position.y = entity.kind === 'tower' ? 6.1 : entity.kind === 'sanctuary' ? 5.8 : 4.6;
    model.userData.artwork.add(group);
    model.userData.fire = { group, level };
  }
  const fire = model.userData.fire;
  if (!fire) return;
  fire.level = level;
  fire.group.visible = level > 0;
  fire.group.scale.set(0.35 + level * 0.65, 0.35 + level * 1.3, 0.35 + level * 0.65);
}

export function animateBuildingFire(model, time, reducedMotion) {
  const fire = model.userData.fire;
  if (fire?.group.visible) fire.group.scale.y = (0.35 + fire.level * 1.3) *
    (reducedMotion ? 1 : 0.95 + 0.05 * Math.sin(time * 5 + model.userData.entity.id));
}

export function releaseBuildingFire(model) {
  const fire = model.userData.fire;
  if (!fire) return;
  fire.group.removeFromParent();
  for (const flames of fire.group.children) flames.dispose();
  delete model.userData.fire;
}
