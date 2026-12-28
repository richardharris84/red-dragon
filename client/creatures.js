import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// These immutable meshes are shared by all creature instances, like the scene's
// other cached artwork; only the transform groups are owned by an individual unit.
const geometries = new Map(), materials = new Map();
const roles = { worker: '#edb75c', ranger: '#62be86', mender: '#b895e8', guard: '#dc695c', hero: '#72b8e4', campguard: '#905442' };

function geometry(type) {
  if (!geometries.has(type)) {
    const shape = type === 'box' ? new THREE.BoxGeometry(1, 1, 1) :
      type === 'cone' ? new THREE.ConeGeometry(0.5, 1, 6) :
        new THREE.IcosahedronGeometry(0.5, 1);
    geometries.set(type, shape);
  }
  return geometries.get(type);
}

function material(color, withVision) {
  if (!materials.has(color)) materials.set(color, withVision(new THREE.MeshStandardMaterial({
    color, roughness: 0.88, flatShading: true,
  })));
  return materials.get(color);
}

function part(parent, type, size, position, color, withVision) {
  const mesh = new THREE.Mesh(geometry(type), material(color, withVision));
  mesh.scale.set(...size); mesh.position.set(...position);
  mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh);
  return mesh;
}

function batchParts(parent, key, withVision) {
  const meshes = parent.children.filter(child => child.isMesh);
  if (!geometries.has(key)) {
    const parts = meshes.map(mesh => {
      mesh.updateMatrix();
      const shape = (mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()).applyMatrix4(mesh.matrix);
      const colors = new Float32Array(shape.attributes.position.count * 3);
      for (let i = 0; i < colors.length; i += 3) mesh.material.color.toArray(colors, i);
      shape.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      return shape;
    });
    const merged = mergeGeometries(parts);
    for (const shape of parts) shape.dispose();
    geometries.set(key, merged);
  }
  if (!materials.has('vertex')) materials.set('vertex', withVision(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.88, flatShading: true,
  })));
  const combined = new THREE.Mesh(geometries.get(key), materials.get('vertex'));
  combined.castShadow = true; combined.receiveShadow = true;
  parent.remove(...meshes); parent.add(combined);
}

export function creatureKind(entity, players) {
  if (entity.type === 'unit' && entity.owner < 0 && entity.kind === 'campguard') return 'bandit';
  if (entity.type !== 'unit' || entity.owner < 0 || !roles[entity.kind]) return null;
  const player = players?.find(candidate => candidate.id === entity.owner);
  if (player?.controller === 'human' && player.race === 'elf') return 'elf';
  if (player?.controller !== 'ai') return null;
  return entity.kind === 'guard' || entity.kind === 'hero' ? 'orc' : 'goblin';
}

export function attachCreature(group, entity, species, teamColor, withVision) {
  const orc = species === 'orc', elf = species === 'elf', bandit = species === 'bandit', hero = entity.kind === 'hero';
  const root = new THREE.Group(), body = new THREE.Group();
  root.name = species; root.add(body); group.add(root);
  const skin = elf || bandit ? '#dfbd9e' : orc ? '#78965b' : '#a2bb5e', dark = '#344837', leather = '#574331', bone = '#efe2b6';
  const cloth = elf ? '#497d61' : roles[entity.kind], width = orc ? 1.1 : 0.75;
  part(body, 'box', [width, 0.9, 0.55], [0, 1.18, 0], cloth, withVision);
  part(body, 'box', [width * 1.04, 0.18, 0.6], [0, 0.84, 0], teamColor, withVision);
  part(body, 'ball', [orc ? 0.88 : 0.75, orc ? 0.8 : 0.72, 0.7], [0, 1.96, 0.05], skin, withVision);
  if (!elf && !bandit) part(body, 'ball', [orc ? 0.68 : 0.44, 0.32, 0.4], [0, 1.78, 0.36], skin, withVision);
  if (elf || bandit) part(body, 'ball', [0.8, 0.48, 0.72], [0, 2.2, -0.08], bandit ? '#49382e' : '#6b4c32', withVision);
  for (const sign of [-1, 1]) {
    if (!bandit) {
      const ear = part(body, 'cone', [orc ? 0.28 : 0.3, orc ? 0.46 : 0.72, 0.18],
        [sign * (orc ? 0.52 : 0.55), 2.03, 0], skin, withVision);
      ear.rotation.z = -sign * 1.18;
    }
    part(body, 'ball', [0.11, 0.09, 0.08], [sign * 0.22, 2.04, 0.37], elf || bandit ? '#384b42' : '#f3d37a', withVision);
    if (orc) {
      const tusk = part(body, 'cone', [0.14, 0.36, 0.14], [sign * 0.25, 1.82, 0.48], bone, withVision);
      tusk.rotation.z = -sign * 0.2;
    }
  }
  const arms = [], legs = [];
  for (const sign of [-1, 1]) {
    const leg = new THREE.Group(); leg.position.set(sign * width * 0.27, 0.76, 0); body.add(leg); legs.push(leg);
    part(leg, 'box', [orc ? 0.34 : 0.24, 0.62, 0.32], [0, -0.31, 0], dark, withVision);
    part(leg, 'box', [orc ? 0.4 : 0.3, 0.2, 0.48], [0, -0.64, 0.08], leather, withVision);
    const arm = new THREE.Group(); arm.position.set(sign * (width / 2 + 0.13), 1.51, 0); body.add(arm); arms.push(arm);
    part(arm, 'box', [orc ? 0.36 : 0.23, 0.72, 0.3], [0, -0.33, 0], skin, withVision);
    part(arm, 'ball', [orc ? 0.48 : 0.32, 0.32, 0.4], [0, 0, 0], hero ? '#aa9871' : cloth, withVision);
  }
  const hand = arms[1];
  if (entity.kind === 'worker') {
    part(hand, 'box', [0.1, 1.2, 0.1], [0, -0.45, 0.3], '#a47a4f', withVision);
    part(hand, 'box', [0.65, 0.14, 0.18], [0, 0.1, 0.3], '#b6beba', withVision);
    part(body, 'box', [0.55, 0.6, 0.3], [0, 1.15, -0.4], leather, withVision);
  } else if (entity.kind === 'ranger') {
    const bow = part(hand, 'box', [0.12, 1.25, 0.12], [0, -0.35, 0.35], '#d7bd85', withVision);
    bow.rotation.z = 0.3;
    part(body, 'box', [0.22, 0.75, 0.23], [-0.3, 1.5, -0.38], leather, withVision);
  } else if (entity.kind === 'mender' || (hero && entity.archetype === 'mage')) {
    part(hand, 'box', [0.1, 1.6, 0.1], [0, -0.3, 0.3], '#ab895b', withVision);
    part(hand, 'ball', [0.35, 0.35, 0.35], [0, 0.55, 0.3], '#8ee2d0', withVision);
  } else {
    part(hand, 'box', [0.18, 1.1, 0.18], [0, -0.25, 0.35], '#c3c6b4', withVision);
    part(hand, 'box', [0.45, 0.12, 0.18], [0, -0.62, 0.35], '#c5a669', withVision);
    part(arms[0], 'box', [0.6, 0.75, 0.16], [0, -0.3, 0.27], teamColor, withVision);
  }
  if (hero) {
    part(body, 'box', [1.05, 0.92, 0.12], [0, 1.15, -0.38], teamColor, withVision);
    part(body, 'cone', [0.7, 0.45, 0.6], [0, 2.43, 0], '#c8aa65', withVision);
  }
  const key = `${species}:${entity.kind}:${entity.archetype || ''}:${teamColor}`;
  batchParts(body, `${key}:body`, withVision);
  arms.forEach((arm, i) => batchParts(arm, `${key}:arm:${i}`, withVision));
  legs.forEach((leg, i) => batchParts(leg, `${key}:leg:${i}`, withVision));
  root.scale.setScalar(hero ? 1.25 : orc || elf || bandit ? 1.05 : 0.9);
  group.remove(group.userData.placeholder);
  delete group.userData.placeholder; delete group.userData.limbs; delete group.userData.cape;
  group.userData.creature = { root, body, arms, legs, time: 0 };
}

export function animateCreature(group, dt, moving, entity) {
  const rig = group.userData.creature;
  rig.time += Math.max(0, dt);
  group.userData.castLeft = Math.max(0, (group.userData.castLeft || 0) - dt);
  group.userData.attackLeft = Math.max(0, (group.userData.attackLeft || 0) - dt);
  const acting = group.userData.castLeft > 0 || group.userData.attackLeft > 0 ||
    ['gather', 'construct', 'attack'].includes(entity?.order?.action);
  const swing = Math.sin(rig.time * (acting ? 8 : 9));
  rig.legs[0].rotation.x = moving ? swing * 0.55 : 0;
  rig.legs[1].rotation.x = -rig.legs[0].rotation.x;
  rig.arms[0].rotation.x = moving ? -swing * 0.4 : 0;
  rig.arms[1].rotation.x = acting ? -0.9 + swing * 0.55 : moving ? swing * 0.4 : 0;
  rig.body.position.y = moving ? Math.abs(swing) * 0.06 : 0;
}
