import * as THREE from 'three';
import { SIZE, CELL, STARTS, TRADER, COLORS, BUILDINGS, UNITS, HEROES, land } from '../shared/content.js';
import { paintedGround, paintedWater } from './textures.js';
import dragonSkinUrl from './assets/dragon-scales.jpg';
import { attachCharacter, animateCharacter, releaseCharacter } from './characters.js';
import { attachCreature, creatureKind } from './creatures.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { surfaceHeight } from './terrain.js';
import { updateBuildingOcclusion, releaseBuildingOcclusion } from './occlusion.js';
import { updateBuildingFire, animateBuildingFire, releaseBuildingFire } from './building-fire.js';
import { mapLand } from '../shared/islands.js';
import { loadHostedArt, attachLocalGuard, attachLocalProp, attachLocalCamp } from './local-art.js';
import { edgePanDistance } from './input.js';
import { SnapshotBuffer } from './interpolation.js';
import { commandPoint, feedbackLifetime } from './command-feedback.js';
import { updateResourceBatches } from './resource-batches.js';
import { classifyCombat, combatFeedbackDurations, healthBarPopScale, knockbackOffset } from './combat-feedback.js';

export const OPENING_DURATION_MS = 10000;
const materials = new Map(), geometries = new Map();
const emptyList = [];
let dragonSkin;
const vision = { texture: { value: null }, enabled: { value: 0 }, size: { value: new THREE.Vector2(SIZE, SIZE) } };
const atmosphere = { time: { value: 0 }, strength: { value: 0.12 } };
function withVision(material) {
  material.onBeforeCompile = shader => {
    shader.uniforms.islandVision = vision.texture; shader.uniforms.islandFogEnabled = vision.enabled;
    shader.uniforms.islandMapSize = vision.size;
    shader.uniforms.islandMistTime = atmosphere.time; shader.uniforms.islandMistStrength = atmosphere.strength;
    shader.vertexShader = `uniform float islandMistTime;\nvarying vec3 vIslandPosition;\nvarying float vIslandMist;\n${shader.vertexShader}`.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 islandWorld = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        islandWorld = instanceMatrix * islandWorld;
      #endif
      vIslandPosition = (modelMatrix * islandWorld).xyz;
      float mistBand = 1.0 - smoothstep(0.0, 7.0, vIslandPosition.y);
      float mistNoise = 0.65 + 0.2 * sin(vIslandPosition.x * 0.18 + islandMistTime * 0.12)
        + 0.15 * sin(vIslandPosition.z * 0.23 - islandMistTime * 0.08);
      float mistDistance = smoothstep(8.0, 60.0, distance(cameraPosition, vIslandPosition));
      vIslandMist = mistBand * mistNoise * mistDistance;`);
    shader.fragmentShader = `uniform sampler2D islandVision;\nuniform float islandFogEnabled;\nuniform vec2 islandMapSize;\nuniform float islandMistStrength;\nvarying vec3 vIslandPosition;\nvarying float vIslandMist;\n${shader.fragmentShader}`.replace('#include <dithering_fragment>', `
      #include <dithering_fragment>
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.45, 0.61, 0.65), vIslandMist * islandMistStrength);
      vec2 islandUV = vec2(vIslandPosition.x / islandMapSize.x, 1.0 - vIslandPosition.z / islandMapSize.y);
      float shade = texture2D(islandVision, clamp(islandUV, 0.0, 1.0)).a * islandFogEnabled;
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.035, 0.085, 0.09), shade * 0.94);
    `);
  };
  material.customProgramCacheKey = () => 'island-vision-4';
  return material;
}
function material(color, options = {}) {
  const key = `${color}:${JSON.stringify(options)}`;
  if (!materials.has(key)) materials.set(key, withVision(new THREE.MeshStandardMaterial({ color, roughness: 0.88, flatShading: true, ...options })));
  return materials.get(key);
}
function geometry(key, make) { if (!geometries.has(key)) geometries.set(key, make()); return geometries.get(key); }
function geometryForTransientRing(radius) {
  return geometry(`transient:ring:${radius}`, () =>
    new THREE.RingGeometry(Math.max(0.1, radius - 0.2), radius, 36));
}
function geometryForTransientRam() { return geometry('transient:ram', () => new THREE.IcosahedronGeometry(1, 0)); }
function geometryForTransientSphere() { return geometry('transient:sphere', () => new THREE.SphereGeometry(1, 6, 4)); }
function transientMaterial(color, options = {}) {
  const key = `${color}:${JSON.stringify(options)}`;
  if (!materials.has(`transient:${key}`))
    materials.set(`transient:${key}`, new THREE.MeshBasicMaterial({ color, ...options }));
  return materials.get(`transient:${key}`);
}
function batchStaticMeshes(group, key) {
  const batches = new Map();
  for (const mesh of group.children) {
    if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || mesh === group.userData.banner) continue;
    const batch = batches.get(mesh.material) || [];
    batch.push(mesh); batches.set(mesh.material, batch);
  }
  for (const [material, meshes] of batches) {
    if (meshes.length < 2) continue;
    const merged = geometry(`${key}:${material.uuid}`, () => {
      const parts = meshes.map(mesh => {
        mesh.updateMatrix();
        return (mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()).applyMatrix4(mesh.matrix);
      });
      const result = mergeGeometries(parts);
      for (const part of parts) part.dispose();
      if (!result) throw new Error('Static artwork geometry could not be combined.');
      return result;
    });
    const combined = new THREE.Mesh(merged, material);
    combined.castShadow = meshes.some(mesh => mesh.castShadow);
    combined.receiveShadow = meshes.some(mesh => mesh.receiveShadow);
    group.remove(...meshes); group.add(combined);
  }
}
function box(group, size, point, color, options) {
  const mesh = new THREE.Mesh(geometry(`box${size}`, () => new THREE.BoxGeometry(...size)), material(color, options));
  mesh.position.set(...point); mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); return mesh;
}
function cone(group, radius, height, point, color, segments = 5) {
  const mesh = new THREE.Mesh(geometry(`cone${radius},${height},${segments}`, () => new THREE.ConeGeometry(radius, height, segments)), material(color));
  mesh.position.set(...point); mesh.castShadow = true; group.add(mesh); return mesh;
}
function sphere(group, radius, point, color) {
  const mesh = new THREE.Mesh(geometry(`sphere${radius}`, () => new THREE.IcosahedronGeometry(radius, 0)), material(color));
  mesh.position.set(...point); mesh.castShadow = true; group.add(mesh); return mesh;
}
function aimAt(pivot, source, entities, range, dt) {
  let target, nearest = Infinity;
  for (const entity of entities) {
    if ((entity.type !== 'unit' && entity.type !== 'building') || entity.team === source.team || entity.hp <= 0 || entity.remembered) continue;
    const distance = Math.hypot(entity.x - source.x, entity.z - source.z);
    if (distance <= range + entity.radius && distance < nearest) { target = entity; nearest = distance; }
  }
  if (!target) return;
  const desired = Math.atan2(target.x - source.x, target.z - source.z) - pivot.parent.rotation.y;
  const delta = ((desired - pivot.rotation.y + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  pivot.rotation.y += delta * Math.min(1, dt * 6);
}
function blocks(group, entries, color, options) {
  const mesh = new THREE.InstancedMesh(geometry('detailCube', () => new THREE.BoxGeometry(1, 1, 1)), material(color, options), entries.length);
  const transform = new THREE.Object3D();
  entries.forEach(([size, point], i) => {
    transform.position.set(...point); transform.scale.set(...size); transform.updateMatrix(); mesh.setMatrixAt(i, transform.matrix);
  });
  mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh);
  return mesh;
}
function architecture(group, radius, kind, color) {
  const timber = [], masonry = [], windows = [];
  for (const sign of [-1, 1]) {
    for (const x of [-0.73, 0, 0.73]) timber.push([[0.15, 2.4, 0.16], [x * radius, 1.75, sign * radius * 0.76]]);
    for (const y of [0.8, 2.8]) timber.push([[radius * 1.65, 0.14, 0.16], [0, y, sign * radius * 0.76]]);
    for (const x of [-0.45, 0.45]) {
      windows.push([[0.38, 0.52, 0.08], [x * radius, 1.85, sign * radius * 0.78]]);
      masonry.push([[0.57, 0.12, 0.22], [x * radius, 1.55, sign * radius * 0.79]]);
    }
    for (const x of [-0.9, 0.9]) for (let y = 0; y < 3; y++)
      masonry.push([[0.5, 0.35, 0.45], [x * radius, 0.75 + y * 0.39, sign * radius * 0.65]]);
  }
  timber.push([[0.2, 1.6, 0.2], [-0.5, 1.15, radius * 0.8]], [[0.2, 1.6, 0.2], [0.5, 1.15, radius * 0.8]], [[1.2, 0.2, 0.2], [0, 2, radius * 0.8]]);
  blocks(group, timber, kind === 'sanctuary' ? '#9a9885' : '#534337');
  blocks(group, masonry, '#858979');
  blocks(group, windows, '#ffd28b', { emissive: '#e89740', emissiveIntensity: 0.45, roughness: 0.35 });
  box(group, [radius * 1.9, 0.12, 0.2], [0, 3.08, radius * 0.86], color);
}

function heartlandsCottage(x, roofColor) {
  const house = new THREE.Group();
  house.name = 'heartlands-cottage';
  house.position.set(x, 0, -2);
  box(house, [3.4, 2.4, 2.8], [0, 1.2, 0], '#f3dfb2');
  const roof = cone(house, 2.65, 1.75, [0, 3.25, 0], roofColor, 4);
  roof.rotation.y = Math.PI / 4;
  box(house, [0.7, 1.35, 0.12], [0, 0.68, 1.45], '#805543');
  box(house, [1.05, 0.16, 0.55], [0, 0.08, 1.65], '#b6a58c');
  box(house, [3.4, 0.12, 0.12], [0, 2.25, 1.46], '#805543');
  for (const side of [-1, 1]) {
    box(house, [0.55, 0.55, 0.12], [side * 1.05, 1.45, 1.45], '#ffe493',
      { emissive: '#e89740', emissiveIntensity: 0.3 });
    box(house, [0.7, 0.12, 0.2], [side * 1.05, 1.1, 1.5], '#805543');
    box(house, [0.12, 2.4, 0.12], [side * 1.62, 1.2, 1.45], '#805543');
  }
  box(house, [0.45, 1.1, 0.45], [-0.8, 3.3, -0.5], '#9b7a66');
  batchStaticMeshes(house, `heartlands-cottage:${roofColor}`);
  return house;
}

function heartlandsSettlement(group) {
  group.add(heartlandsCottage(-7, '#c66878'), heartlandsCottage(7, '#688fc5'));
  for (const [x, color] of [[-8.6, '#ffd57b'], [8.6, '#d7b6f3']]) {
    box(group, [0.1, 2.6, 0.1], [x, 1.3, 0], '#805543');
    box(group, [0.65, 0.45, 0.06], [x + 0.32, 2.25, 0], color);
  }
  const flowers = [
    [-8, 5, '#f4b7ce'], [-9, 6, '#ffd57b'], [-7.4, 6.4, '#d7b6f3'],
    [8, 5, '#d7b6f3'], [9, 6, '#f4b7ce'], [7.4, 6.4, '#ffd57b'],
  ];
  for (const [x, z, color] of flowers) {
    box(group, [0.07, 0.45, 0.07], [x, 0.23, z], '#689b53');
    sphere(group, 0.2, [x, 0.49, z], color);
  }
}

function dragon(group, elder) {
  const red = elder ? '#922d29' : '#bf4636', scale = elder ? 1.35 : 1;
  const body = new THREE.Group(); group.add(body); body.scale.setScalar(scale);
  const key = `dragonSkin:${elder}`;
  if (!materials.has(key)) materials.set(key, withVision(new THREE.MeshStandardMaterial({
    map: dragonSkin, color: elder ? '#d79785' : '#fff1db', roughness: 0.74, metalness: 0.04,
  })));
  const skinMaterial = materials.get(key);
  const skin = (point, size) => {
    const mesh = new THREE.Mesh(geometry('dragonSphere', () => new THREE.SphereGeometry(1, 16, 10)), skinMaterial);
    mesh.position.set(...point); mesh.scale.set(...size); mesh.castShadow = true; mesh.receiveShadow = true; body.add(mesh);
    return mesh;
  };
  skin([0, 1.6, 0], [1.2, 1.25, 1.8]);
  const neck = new THREE.Mesh(geometry('dragonNeck', () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 1.9, 1), new THREE.Vector3(0, 2.8, 1.8), new THREE.Vector3(0, 3.05, 2.7), new THREE.Vector3(0, 2.55, 3.5),
  ]), 10, 0.5, 8, false)), skinMaterial);
  neck.castShadow = true; body.add(neck);
  skin([0, 2.6, 3.4], [0.73, 0.65, 0.95]);
  skin([0, 2.35, 4.15], [0.55, 0.34, 0.8]);
  box(body, [0.88, 0.12, 1.1], [0, 2.1, 4.15], '#391d1b');
  box(body, [1, 0.2, 1.25], [0, 1.98, 4.05], red);
  for (const sign of [-1, 1]) {
    const eye = new THREE.Mesh(geometry('dragonEye', () => new THREE.SphereGeometry(0.14, 8, 6)),
      material('#ffdf69', { emissive: '#ff751b', emissiveIntensity: 1.5, flatShading: false }));
    eye.position.set(sign * 0.61, 2.73, 3.85); body.add(eye);
    box(body, [0.04, 0.19, 0.08], [sign * 0.63, 2.74, 3.95], '#211411');
    skin([sign * 0.56, 2.9, 3.67], [0.24, 0.16, 0.55]);
    sphere(body, 0.085, [sign * 0.27, 2.51, 4.8], '#48231c');
    const horn = cone(body, 0.23, elder ? 1.7 : 1.3, [sign * 0.57, 3.35, 2.92], '#e5c789', 8);
    horn.rotation.set(-0.55, 0, sign * -0.4);
    for (const z of [-0.9, 0.9]) {
      skin([sign * 0.95, 0.75, z], [0.34, 0.7, 0.45]);
      skin([sign * 1.03, 0.22, z + 0.3], [0.43, 0.22, 0.64]);
      const claw = cone(body, 0.12, 0.65, [sign * 1.03, 0.2, z + 0.92], '#e5c789', 6); claw.rotation.x = Math.PI / 2;
    }
    for (const z of [3.95, 4.4]) {
      const tooth = cone(body, 0.08, 0.28, [sign * 0.39, 2.1, z], '#f0dcb0', 5); tooth.rotation.x = Math.PI;
    }
    const wing = new THREE.Group();
    wing.position.set(sign * 0.9, 2.2, -0.5);
    const shape = new THREE.Shape();
    shape.moveTo(0, 0); shape.lineTo(sign * 2.5, 1.5); shape.lineTo(sign * 4.8, 1.2);
    shape.quadraticCurveTo(sign * 3.2, 0.3, sign * 3.2, -1.6);
    shape.quadraticCurveTo(sign * 2.4, -0.65, sign * 2.05, -2.05);
    shape.quadraticCurveTo(sign * 1.35, -0.8, sign * 0.7, -1.5); shape.closePath();
    const membrane = new THREE.Mesh(geometry(`dragonWing:${sign}`, () => new THREE.ShapeGeometry(shape, 8)), material(elder ? '#bf593e' : '#d66c46', { side: THREE.DoubleSide }));
    membrane.rotation.x = -Math.PI / 2; wing.add(membrane);
    for (const end of [[sign * 4.8, 0, -1.2], [sign * 3.2, 0, 1.6], [sign * 2.05, 0, 2.05]]) {
      const vector = new THREE.Vector3(...end);
      const bone = new THREE.Mesh(geometry('dragonWingBone', () => new THREE.CylinderGeometry(0.045, 0.16, 1, 6)), skinMaterial);
      bone.position.copy(vector).multiplyScalar(0.5); bone.scale.y = vector.length();
      bone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vector.normalize()); wing.add(bone);
    }
    batchStaticMeshes(wing, `dragon:${elder}:wing:${sign}`);
    body.add(wing); wing.userData.wing = sign;
    (group.userData.wings ||= []).push(wing);
  }
  const tail = new THREE.Mesh(geometry('dragonTail', () => new THREE.ConeGeometry(0.65, 4.2, 10)), skinMaterial);
  tail.position.set(0, 1.3, -3); tail.rotation.x = -Math.PI / 2; tail.castShadow = true; body.add(tail);
  for (let i = 0; i < 6; i++) cone(body, 0.22, elder ? 0.95 : 0.7, [0, 2.95 - i * 0.12, 1 - i * 0.65], '#eab675');
  batchStaticMeshes(body, `dragon:${elder}:body`);
}
function makeEntity(e, onError, species = null, localArt = null) {
  const group = new THREE.Group(), color = e.owner < 0 ? '#c87853' : COLORS[e.owner];
  if (e.type === 'resource') {
    if (e.kind === 'gold') {
      const rocks = ['SM_Rock_Medium_A', 'SM_Rock_Medium_B', 'SM_Rock_Medium_C'].filter(name => localArt?.props[name]);
      if (rocks.length) attachLocalProp(group, localArt.props[rocks[e.id % rocks.length]], { span: 2.7 });
      for (let i = 0; i < 4; i++) {
        const rock = sphere(group, 1.1, [Math.cos(i * 2) * 0.7, 0.6, Math.sin(i * 2) * 0.7], i % 2 ? '#f0ce76' : '#9d8b63');
        rock.scale.y = 0.9 + i * 0.3;
      }
    } else if (['SM_Tree_A_Full', 'SM_Tree_B_Full', 'SM_Tree_C_Full'].some(name => localArt?.props[name])) {
      const trees = ['SM_Tree_A_Full', 'SM_Tree_B_Full', 'SM_Tree_C_Full'].filter(name => localArt?.props[name]);
      attachLocalProp(group, localArt.props[trees[e.id % trees.length]], {
        height: 4.7 + e.id % 5 * 0.3, rotation: e.id % 8 * Math.PI / 4, foliage: Math.floor(e.id / trees.length),
      });
    } else {
      box(group, [0.45, 2.5, 0.45], [0, 1.2, 0], '#655140');
      if (e.id % 3) {
        cone(group, 1.7, 3.4, [0, 3.1, 0], '#426c54');
        cone(group, 1.3, 2.7, [0, 4.2, 0], '#608566');
      } else {
        sphere(group, 1.7, [-0.5, 3.3, 0], '#69875b');
        sphere(group, 1.5, [0.7, 4.1, 0.2], '#87a36b');
        sphere(group, 1.3, [-0.3, 4.7, -0.3], '#9cb878');
      }
      const scale = 0.83 + (e.id % 5) * 0.07; group.scale.setScalar(scale);
    }
  } else if (e.type === 'building') {
    const scaled = ['keep', 'barracks', 'sanctuary'].includes(e.kind);
    const r = BUILDINGS[e.kind].radius / (scaled ? 2 : 1);
    const size = e.radius / r;
    box(group, [r * 2, 0.6, r * 2], [0, 0.3, 0], '#666c62');
    box(group, [r * 1.6, 2.5, r * 1.5], [0, 1.8, 0], '#cfb99a');
    box(group, [0.8, 1.4, 0.12], [0, 1, r * 0.77], '#423f37');
    if (e.kind === 'tower') {
      const turret = new THREE.Group(); turret.position.y = 4.3; group.add(turret);
      box(turret, [1.7, 1.3, 1.7], [0, 0, 0], '#9a9b88');
      cone(turret, 1.8, 1.5, [0, 1.3, 0], color, 4);
      const bow = new THREE.Group(); bow.position.set(0, 0.1, 0.15); turret.add(bow);
      box(bow, [0.32, 0.32, 1.7], [0, 0.15, 0.55], '#634934');
      box(bow, [1.55, 0.14, 0.16], [0, 0.35, 0.05], '#c3a36a');
      box(bow, [0.12, 0.15, 1.3], [0, 0.28, 0.65], '#d7c18b');
      group.userData.tower = { turret, bow };
    } else {
      const roof = cone(group, r * 1.5, 2.1, [0, 3.9, 0], '#854b3d', 4); roof.rotation.y = Math.PI / 4;
      box(group, [r * 1.7, 0.35, 0.15], [0, 2.9, r * 0.8], color);
      if (e.kind === 'keep') {
        box(group, [1.6, 4.2, 1.6], [-r * 0.7, 2.4, -r * 0.5], '#b6ac8c');
        cone(group, 1.5, 2, [-r * 0.7, 5.5, -r * 0.5], color, 4);
        for (const x of [-r, r]) box(group, [0.7, 3.2, 0.7], [x, 1.9, r * 0.6], '#a8a38e');
      }
      if (e.kind === 'lodge') {
        const awning = box(group, [r * 1.5, 0.15, 1.7], [0, 2.1, r * 1.05], color);
        awning.rotation.x = 0.2;
        for (const x of [-r * 0.65, r * 0.65]) box(group, [0.14, 1.7, 0.14], [x, 1, r * 1.35], '#74583e');
      }
      if (e.kind === 'sanctuary') {
        sphere(group, 0.7, [0, 5.3, 0], '#b3e4db');
        for (const x of [-r * 0.65, r * 0.65]) cone(group, 0.5, 2.6, [x, 4.3, 0], '#d6d5bd', 6);
      }
      if (e.kind === 'barracks') {
        box(group, [0.8, 2.4, 0.8], [r * 0.65, 4, -r * 0.5], '#5d5c53');
        box(group, [1.1, 0.8, 0.15], [r * 0.45, 1.2, r * 0.77], '#f19a47', { emissive: '#e65c20', emissiveIntensity: 0.65 });
      }
    }
    box(group, [0.13, 2.2, 0.13], [r * 0.8, 4, r * 0.6], '#cfb780');
    group.userData.banner = box(group, [1.1, 0.65, 0.1], [r * 0.8 + 0.5, 4.6, r * 0.6], color);
    architecture(group, r, e.kind, color);
    batchStaticMeshes(group, `building:${e.kind}:${color}`);
    const bounds = new THREE.Box3().setFromObject(group);
    const extent = Math.hypot(Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x)),
      Math.max(Math.abs(bounds.min.z), Math.abs(bounds.max.z)));
    const artwork = new THREE.Group();
    artwork.add(...group.children.slice());
    artwork.scale.set(size * Math.min(1, r / extent), size, size * Math.min(1, r / extent));
    group.add(artwork); group.userData.artwork = artwork;
  } else if (e.kind === 'dragon' || e.kind === 'elder') dragon(group, e.kind === 'elder');
  else if (e.kind === 'prowler') {
    const body = sphere(group, 0.8, [0, 0.9, 0], '#9a8772'); body.scale.z = 1.5;
    sphere(group, 0.55, [0, 1.3, 1], '#b8a382');
    for (const x of [-0.4, 0.4]) for (const z of [-0.6, 0.6]) box(group, [0.2, 0.8, 0.2], [x, 0.4, z], '#655345');
  } else if (e.kind === 'ram') {
    box(group, [2.4, 0.48, 3.3], [0, 0.85, 0], '#765237');
    const wheels = [];
    for (const x of [-1.1, 1.1]) for (const z of [-0.95, 0.95]) {
      const wheel = new THREE.Group(); wheel.position.set(x, 0.48, z);
      const rim = new THREE.Mesh(geometry('catapultWheel', () => new THREE.CylinderGeometry(0.44, 0.44, 0.28, 8)), material('#454a46'));
      rim.rotation.z = Math.PI / 2; rim.castShadow = true; wheel.add(rim); group.add(wheel); wheels.push(wheel);
    }
    const swivel = new THREE.Group(); swivel.position.y = 1.1; group.add(swivel);
    for (const sign of [-1, 1]) {
      const support = box(swivel, [0.18, 2.05, 0.18], [sign * 0.62, 0.9, 0.05], '#61462f');
      support.rotation.z = sign * 0.28;
    }
    const arm = new THREE.Group(); arm.position.set(0, 1.85, 0); swivel.add(arm);
    box(arm, [0.22, 0.22, 3.35], [0, 0, 0.2], '#a17a4c');
    box(arm, [0.62, 0.16, 0.5], [0, 0.15, 1.42], '#5a4940');
    sphere(arm, 0.27, [0, 0.35, 1.55], '#747b76');
    box(arm, [0.65, 0.5, 0.42], [0, -0.42, -1.25], '#6b5140');
    arm.rotation.x = -0.45;
    group.userData.catapult = { swivel, arm, wheels };
  } else {
    const hero = e.kind === 'hero', scale = hero ? 1.3 : 1;
    const body = new THREE.Group(); body.scale.setScalar(scale); group.add(body);
    group.userData.placeholder = body;
    box(body, [0.75, 0.9, 0.5], [0, 1.1, 0], color);
    sphere(body, 0.36, [0, 1.85, 0], '#e1c59e');
    const legs = [], arms = [];
    for (const x of [-0.22, 0.22]) {
      const leg = new THREE.Group(); leg.position.set(x, 0.7, 0); body.add(leg);
      box(leg, [0.25, 0.7, 0.28], [0, -0.35, 0], '#4a5351'); legs.push(leg);
    }
    if (!species && e.owner >= 0 && e.type === 'unit' && e.kind !== 'ram') attachCharacter(group, e, withVision, onError);
    for (const x of [-0.52, 0.52]) {
      const arm = new THREE.Group(); arm.position.set(x, 1.5, 0); body.add(arm);
      box(arm, [0.22, 0.8, 0.24], [0, -0.4, 0.1], '#d7bd99'); arms.push(arm);
    }
    group.userData.limbs = { legs, arms };
    const weapon = arms[1], armored = e.kind === 'guard' || (hero && e.archetype === 'warden');
    if (armored) {
      const helmet = sphere(body, 0.41, [0, 2, -0.03], '#aabac0'); helmet.scale.y = 0.75;
      box(body, [0.7, 0.13, 0.12], [0, 1.96, 0.33], '#354950');
      for (const arm of arms) sphere(arm, 0.28, [0, -0.03, 0], '#afbec0');
    }
    if (hero) {
      const cape = box(body, [0.9, 1.25, 0.1], [0, 1.1, -0.35], HEROES[e.archetype].color); cape.rotation.x = -0.2;
      group.userData.cape = cape;
      if (e.archetype === 'mage') cone(body, 0.52, 1, [0, 2.35, 0], HEROES.mage.color, 7);
      else cone(body, 0.5, 0.7, [0, 2.2, 0], '#d7ba70', 5);
    }
    if (e.kind === 'ranger') {
      const hood = sphere(body, 0.43, [0, 1.98, -0.12], '#476f56'); hood.scale.z = 0.85;
      cone(body, 0.25, 1, [-0.3, 1.3, -0.45], '#826244', 6);
      const bow = new THREE.Mesh(geometry('bow', () => new THREE.TorusGeometry(0.55, 0.07, 4, 8, Math.PI)), material('#e0c591'));
      bow.position.set(0.15, -0.3, 0.25); weapon.add(bow);
    } else if (e.kind === 'worker') {
      cone(body, 0.52, 0.32, [0, 2.05, 0], '#b8975e', 7);
      box(body, [0.5, 0.6, 0.35], [0, 1, -0.4], '#826244');
      box(weapon, [0.12, 1.5, 0.12], [0.15, -0.2, 0.25], '#b99864');
      box(weapon, [0.8, 0.16, 0.2], [0.15, 0.5, 0.25], '#a7b3b0');
    } else if (e.kind === 'mender' || (hero && e.archetype !== 'warden')) {
      cone(body, 0.55, 1.4, [0, 0.9, 0], e.kind === 'mender' ? '#d5e4d3' : HEROES[e.archetype].color, 7);
      box(weapon, [0.12, 2.1, 0.12], [0.18, -0.4, 0.2], '#c3a97a');
      sphere(weapon, 0.3, [0.18, 0.65, 0.2], hero && e.archetype === 'mage' ? '#ffae65' : '#83ddcf');
    } else {
      box(weapon, [0.15, 1.2, 0.15], [0.18, -0.1, 0.4], '#d9e0d5');
      box(weapon, [0.45, 0.12, 0.2], [0.18, -0.45, 0.4], '#d7ba70');
      box(arms[0], [0.6, 0.85, 0.22], [-0.13, -0.3, 0.3], color);
    }
  }
  if (species === 'bandit' && localArt?.guards.length) attachLocalGuard(group, localArt.guards[e.id % localArt.guards.length]);
  else if (species) attachCreature(group, e, species, color, withVision);
  if (e.owner >= 0 && e.type === 'unit') {
    const teamRing = new THREE.Mesh(geometry(`teamRing:${e.radius}`, () => new THREE.RingGeometry(e.radius * 0.7, e.radius * 0.95, 20)),
      material(color, { emissive: color, emissiveIntensity: 0.15, side: THREE.DoubleSide }));
    teamRing.rotation.x = -Math.PI / 2; teamRing.position.y = 0.14; group.add(teamRing);
  }
  const ring = new THREE.Mesh(geometry(`ring${e.radius}`, () => new THREE.RingGeometry(e.radius + 0.25, e.radius + 0.4, 32)), new THREE.MeshBasicMaterial({ color: '#b2ecb6', side: THREE.DoubleSide }));
  if (e.type === 'resource') ring.material.color.set(e.kind === 'gold' ? '#f5cb68' : '#71dba6');
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.12; ring.visible = false; group.add(ring); group.userData.ring = ring;
  if (e.type !== 'resource') {
    const bar = new THREE.Group();
    const height = e.type === 'building' ? 7 : e.kind === 'elder' ? 7.2 : e.kind === 'dragon' ? 5.3 : e.kind === 'hero' ? 4.2 : 3.3;
    bar.position.y = height;
    box(bar, [1.7, 0.13, 0.12], [0, 0, 0], '#253e36');
    const fill = box(bar, [1.6, 0.1, 0.15], [0, 0.02, 0.03], e.owner < 0 ? '#dc7862' : '#a2d4a0');
    group.add(bar); group.userData.health = fill;
  }
  return group;
}

export class Battlefield {
  constructor(container, onError, { cinematic = false, quality = 'medium' } = {}) {
    this.onError = onError; this.cinematic = cinematic; this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.qualityLevel = matchMedia('(pointer: coarse)').matches ? 'low' : quality;
    this.lowQuality = this.qualityLevel === 'low';
    this.container = container; this.models = new Map(); this.loot = new Map(); this.selected = new Set(); this.view = null; this.localArt = null;
    this.interpolation = new SnapshotBuffer();
    this.orderMarkers = new Map();
    this.combatHitStop = 0;
    this.effectBatches = new Map(); this.effectTransform = new THREE.Object3D();
    this.resourceBatches = new Map(); this.resourceMatrix = new THREE.Matrix4(); this.resourceBatchesDirty = true;
    this.target = new THREE.Vector3(48, 0, 48); this.zoom = 42; this.keys = new Set(); this.edge = { x: 0, z: 0 }; this.frameTimes = [];
    this.scene = new THREE.Scene(); this.scene.background = new THREE.Color('#24494f');
    this.scene.fog = new THREE.Fog('#24494f', 100, 230);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 350);
    try { this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); }
    catch (error) { onError(`WebGL could not start: ${error.message}`); throw error; }
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.15;
    if (!dragonSkin) {
      dragonSkin = new THREE.TextureLoader().load(dragonSkinUrl, undefined, undefined, error => {
        console.error('Dragon texture failed to load:', error); onError('Dragon artwork could not load. Reload the page to retry.');
      });
      dragonSkin.colorSpace = THREE.SRGBColorSpace; dragonSkin.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    }
    container.append(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight('#d5e5de', '#4b5c42', 2.4));
    const sun = new THREE.DirectionalLight('#ffe4b9', 3.3);
    sun.position.set(15, 70, 30); sun.target.position.set(48, 0, 48);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 180 });
    sun.shadow.bias = -0.001; this.sun = sun; this.scene.add(sun, sun.target);
    this.terrain();
    this.entityRoot = new THREE.Group(); this.scene.add(this.entityRoot);
    this.effectRoot = new THREE.Group(); this.scene.add(this.effectRoot);
    if (cinematic) this.cinematicSet();
    this.ray = new THREE.Raycaster(); this.pointer = new THREE.Vector2(); this.ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.ghost = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color: '#e5c084', side: THREE.DoubleSide, transparent: true, opacity: 0.45, depthWrite: false }));
    this.ghost.rotation.x = -Math.PI / 2; this.ghost.position.y = 0.45; this.ghost.visible = false; this.scene.add(this.ghost);
    this.clock = new THREE.Clock();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.preview();
    this.quality(this.qualityLevel);
    this.renderer.setAnimationLoop(() => this.render());
  }
  terrain() {
    const map = this.map, width = map?.width || SIZE, height = map?.height || SIZE;
    const gridWidth = width / CELL, gridHeight = height / CELL;
    const ground = (x, z) => map ? mapLand(map, x, z) : land(x, z);
    const root = new THREE.Group();
    this.terrainRoot = root; this.scene.add(root);
    vision.size.value.set(width, height);
    this.landCells = new Uint8Array(gridWidth * gridHeight);
    for (let z = 0; z < gridHeight; z++) for (let x = 0; x < gridWidth; x++)
      this.landCells[z * gridWidth + x] = ground(x * CELL + 1, z * CELL + 1) ? 1 : 0;
    this.waterTexture = paintedWater();
    const seaMaterial = withVision(new THREE.MeshStandardMaterial({ map: this.waterTexture, color: '#6faaaa', roughness: 0.28, metalness: 0.18 }));
    const visionShader = seaMaterial.onBeforeCompile;
    seaMaterial.onBeforeCompile = shader => {
      visionShader(shader); shader.uniforms.islandSeaTime = atmosphere.time;
      shader.vertexShader = `uniform float islandSeaTime;\n${shader.vertexShader}`
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          transformed.y += 0.11 * sin(position.x * 0.19 + islandSeaTime * 0.7)
            + 0.07 * sin(position.z * 0.31 - islandSeaTime * 0.5);`)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
          objectNormal = normalize(vec3(-0.0209 * cos(position.x * 0.19 + islandSeaTime * 0.7), 1.0,
            -0.0217 * cos(position.z * 0.31 - islandSeaTime * 0.5)));`);
    };
    seaMaterial.customProgramCacheKey = () => 'island-sea-1';
    const seaGeometry = new THREE.PlaneGeometry(Math.max(450, width + 200), Math.max(450, height + 200), 64, 64); seaGeometry.rotateX(-Math.PI / 2);
    const sea = new THREE.Mesh(seaGeometry, seaMaterial);
    sea.position.set(width / 2, -0.3, height / 2); root.add(sea);
    const positions = [], uvs = [];
    for (let wz = 0; wz < height; wz++) for (let wx = 0; wx < width; wx++) {
      if (!ground(wx + 0.5, wz + 0.5)) continue;
      for (const [dx, dz] of [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]]) {
        positions.push(wx + dx, map ? 0.15 : surfaceHeight(wx + dx, wz + dz), wz + dz); uvs.push((wx + dx) / width, 1 - (wz + dz) / height);
      }
    }
    const terrainGeometry = new THREE.BufferGeometry();
    terrainGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    terrainGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2)); terrainGeometry.computeVertexNormals();
    const groundTexture = paintedGround(map);
    const terrainMaterial = withVision(new THREE.MeshStandardMaterial({ map: groundTexture, roughness: 1, side: THREE.DoubleSide }));
    const terrain = new THREE.Mesh(terrainGeometry, terrainMaterial);
    terrain.receiveShadow = true; root.add(terrain);
    const rocks = new THREE.InstancedMesh(geometry('coastalRock', () => new THREE.IcosahedronGeometry(1, 0)), material('#7a8a7b'), 85);
    const rockTransform = new THREE.Object3D();
    for (let i = 0; i < 85; i++) {
      const a = i * 2.39996, r = 43 + Math.sin(a * 5) * 2;
      const size = 0.7 + (i % 4) * 0.3;
      rockTransform.position.set(48 + Math.cos(a) * r, 0.2, 48 + Math.sin(a) * r);
      rockTransform.scale.set(1.3 * size, 0.8 * size, 0.8 * size); rockTransform.updateMatrix();
      rocks.setMatrixAt(i, rockTransform.matrix);
    }
    rocks.castShadow = true; if (!map) root.add(rocks);
    this.traderStalls = [];
    for (const point of this.mapTraders || [TRADER]) {
      const trader = new THREE.Group();
      box(trader, [3, 0.6, 2.4], [0, 0.5, 0], '#7c6244');
      for (const x of [-1.4, 1.4]) for (const z of [-1, 1]) box(trader, [0.12, 2.3, 0.12], [x, 1.6, z], '#9b7a50');
      const tent = cone(trader, 2.4, 1.2, [0, 3, 0], '#d8ae6d', 4); tent.rotation.y = Math.PI / 4;
      sphere(trader, 0.45, [0, 1.4, 0], '#69d3cb');
      trader.position.set(point.x, surfaceHeight(point.x, point.z, map) + 0.05, point.z); root.add(trader);
      this.traderStalls.push(trader);
    }
    if (map && map.kind !== 'fantasy') for (const bridge of map.bridges) {
      const a = map.islands[bridge.from - 1], b = map.islands[bridge.to - 1];
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz) - 128;
      if (length <= 0) continue;
      const deck = box(root, [length, 0.25, bridge.width], [(a.x + b.x) / 2, 0.23, (a.z + b.z) / 2], '#9b7955');
      deck.rotation.y = -Math.atan2(dz, dx); deck.receiveShadow = true;
    }
    this.campDecorations = [];
    if (map?.kind === 'fantasy') for (const region of map.islands) {
      const fire = new THREE.Group();
      fire.position.set(region.x, 0.15, region.z - 13);
      for (let i = 0; i < 7; i++) {
        const angle = i * Math.PI * 2 / 7;
        const stone = sphere(fire, 0.3, [Math.cos(angle) * 0.75, 0.18, Math.sin(angle) * 0.75], '#85877b');
        stone.scale.set(1.2, 0.65, 0.8);
      }
      for (const angle of [-0.65, 0.65]) {
        const log = box(fire, [1.35, 0.18, 0.2], [0, 0.16, 0], '#674533');
        log.rotation.y = angle;
      }
      const flame = cone(fire, 0.5, 0.85, [0, 0.65, 0], '#ffb650', 6);
      flame.material = material('#ffb650', { emissive: '#ef601f', emissiveIntensity: 0.5 });
      heartlandsSettlement(fire);
      batchStaticMeshes(fire, 'heartlands-campfire');
      if (this.localArt) attachLocalCamp(fire, this.localArt);
      fire.visible = false; root.add(fire); this.campDecorations.push(fire);
    }
    this.fogData = new Uint8Array(gridWidth * gridHeight * 4);
    this.fogTexture = new THREE.DataTexture(this.fogData, gridWidth, gridHeight, THREE.RGBAFormat);
    this.fogTexture.magFilter = THREE.LinearFilter; this.fogTexture.minFilter = THREE.LinearFilter;
    vision.texture.value = this.fogTexture;
    const fogGeometry = new THREE.PlaneGeometry(width, height), fogMaterial = new THREE.MeshBasicMaterial({ map: this.fogTexture, transparent: true, depthWrite: false });
    this.fog = new THREE.Mesh(fogGeometry, fogMaterial);
    this.fog.rotation.x = -Math.PI / 2; this.fog.position.set(width / 2, 0.3, height / 2); this.fog.renderOrder = 1; this.fog.visible = false; root.add(this.fog);
    this.terrainResources = [this.waterTexture, seaMaterial, seaGeometry, groundTexture, terrainMaterial, terrainGeometry, this.fogTexture, fogGeometry, fogMaterial];
  }
  replaceTerrain(map, traders) {
    this.scene.remove(this.terrainRoot);
    for (const resource of this.terrainResources) resource.dispose();
    this.map = map || null; this.mapTraders = traders || null;
    this.terrain();
  }
  preview() {
    if (this.cinematic) {
      this.entityRoot.visible = false; this.introRoot.visible = true;
    } else {
      const examples = [
        ...STARTS.map((p, i) => ({ id: -i - 1, type: 'building', kind: 'keep', owner: i, ...p, radius: 3 })),
        { id: -10, type: 'unit', kind: 'elder', owner: -1, x: 48, z: 39, radius: 3 },
      ];
      for (let i = 0; i < 40; i++) {
        const a = i * 2.3999, r = 23 + i % 3 * 5;
        examples.push({ id: -20 - i, type: 'resource', kind: 'lumber', owner: -1, radius: 0.8, x: 48 + Math.cos(a) * r, z: 48 + Math.sin(a) * r });
      }
      for (const e of examples) { const model = makeEntity(e, this.onError); model.position.set(e.x, surfaceHeight(e.x, e.z) + 0.05, e.z); this.entityRoot.add(model); this.models.set(e.id, model); }
    }
    this.target.set(48, 0, 42); this.zoom = 77;
  }
  cinematicSet() {
    const root = new THREE.Group(); this.introRoot = root; this.scene.add(root);
    const podiumTop = 1.85;
    const hero = { id: -100, type: 'unit', kind: 'hero', archetype: 'warden', owner: 0, x: 43, z: 50, radius: 0.85 };
    const worker = { id: -101, type: 'unit', kind: 'worker', owner: 0, x: 47, z: 51, radius: 0.55 };
    const drake = { id: -102, type: 'unit', kind: 'elder', owner: -1, x: 47, z: 39, radius: 3 };
    const keep = { id: -103, type: 'building', kind: 'keep', owner: 0, x: 35, z: 38, radius: 3 };
    this.showcaseModels = [hero, worker, drake, keep].map(entity => {
      const model = makeEntity(entity, this.onError);
      model.position.set(entity.x, surfaceHeight(entity.x, entity.z) + 0.05, entity.z); model.userData.entity = entity;
      if (entity.kind === 'hero' || entity.kind === 'worker') model.position.y = podiumTop + 0.05;
      if (model.userData.health) model.userData.health.parent.visible = false;
      if (entity.kind === 'hero') model.rotation.y = 0.4;
      if (entity.kind === 'elder') model.rotation.y = 0.15;
      root.add(model); return model;
    });
    const podium = new THREE.Mesh(geometry('introPodium', () => new THREE.CylinderGeometry(4.5, 5, 1.2, 10)), material('#54636a', { roughness: 0.2, metalness: 0.45 }));
    podium.position.set(44, podiumTop - 0.6, 51); podium.receiveShadow = true; root.add(podium);
    const trunks = new THREE.InstancedMesh(geometry('introTrunk', () => new THREE.CylinderGeometry(0.13, 0.28, 2.4, 5)), material('#68523d'), 320);
    const crowns = new THREE.InstancedMesh(geometry('introFir', () => new THREE.ConeGeometry(1.3, 5.2, 6)), material('#4f745b'), 320);
    const transform = new THREE.Object3D();
    for (let i = 0; i < 320; i++) {
      const angle = i * 2.399963, radius = 16 + (i * 13.37 % 17);
      const x = 48 + Math.cos(angle) * radius;
      let z = 42 + Math.sin(angle) * radius;
      if (z > 48 && x > 30 && x < 70) z = 32 - (z - 48);
      const scale = 0.65 + (i * 0.373 % 0.9);
      transform.position.set(x, surfaceHeight(x, z) + 1.2 * scale, z); transform.scale.setScalar(scale); transform.updateMatrix(); trunks.setMatrixAt(i, transform.matrix);
      transform.position.y = surfaceHeight(x, z) + 3.8 * scale; transform.updateMatrix(); crowns.setMatrixAt(i, transform.matrix);
      crowns.setColorAt(i, new THREE.Color().setHSL(0.32 + (i % 5) * 0.012, 0.2, 0.2 + (i % 7) * 0.027));
    }
    trunks.castShadow = true; crowns.castShadow = true; root.add(trunks, crowns); this.introForest = [trunks, crowns];
    for (let i = 0; i < 12; i++) {
      const mountain = cone(root, 9 + i % 4, 15 + i % 3 * 5, [i * 10 - 10, 4, -10 - i % 3 * 8], i % 2 ? '#4f6868' : '#6a7b72', 7);
      mountain.scale.z = 1.4;
    }
    const key = new THREE.SpotLight('#ffc27e', 220, 55, 0.6, 0.9, 1.6);
    key.position.set(34, 16, 57); key.target.position.set(44, 1.5, 49); root.add(key, key.target);
    const rim = new THREE.PointLight('#72c5dd', 45, 28, 1.5);
    rim.position.set(54, 7, 42); root.add(rim);
    const sky = new THREE.Mesh(new THREE.SphereGeometry(220, 24, 12), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 skyDirection; void main(){skyDirection=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying vec3 skyDirection; void main(){float h=clamp(normalize(skyDirection).y*2.0,0.0,1.0); gl_FragColor=vec4(mix(vec3(0.48,0.61,0.63),vec3(0.08,0.17,0.25),h),1.0);}',
    }));
    sky.position.set(48, 0, 48); root.add(sky);
  }
  beginOpening() {
    if (!this.cinematic || this.reducedMotion.matches || this.view || this.opening) return false;
    const root = new THREE.Group(), models = [], arrows = [];
    for (const [team, start] of [[0, 37], [1, 57]]) {
      const direction = team === 0 ? 1 : -1;
      const formation = [
        ...[40, 44, 48, 52, 56].map(x => ({ x, kind: 'guard', z: start })),
        { x: 42, kind: 'ranger', z: start - direction * 4 },
        { x: 48, kind: 'hero', archetype: 'mage', z: start - direction * 4 },
        { x: 54, kind: 'ranger', z: start - direction * 4 },
      ];
      for (const [index, unit] of formation.entries()) {
        const entity = { id: -200 - team * formation.length - index, type: 'unit', owner: team, team, radius: 0.7, ...unit };
        const model = makeEntity(entity, this.onError);
        model.position.set(entity.x, surfaceHeight(entity.x, entity.z), entity.z);
        model.rotation.y = team === 0 ? 0 : Math.PI;
        model.userData.entity = entity;
        model.userData.health.parent.visible = false;
        root.add(model); models.push(model);
        if (entity.kind === 'ranger') {
          const arrow = new THREE.Group();
          box(arrow, [0.09, 0.09, 1.3], [0, 0, 0], '#b99b6d');
          const tip = cone(arrow, 0.16, 0.35, [0, 0, 0.75], '#d4ded8', 4);
          tip.rotation.x = Math.PI / 2;
          arrow.rotation.y = team === 0 ? 0 : Math.PI;
          arrow.visible = false; root.add(arrow);
          arrows.push({ mesh: arrow, shooter: model, direction, offset: arrows.length * 350 });
        }
      }
    }
    this.opening = { root, models, arrows, started: performance.now() };
    for (const trader of this.traderStalls) trader.visible = false;
    this.introRoot.visible = false;
    this.scene.add(root);
    return true;
  }
  endOpening() {
    if (!this.opening) return;
    for (const model of this.opening.models) {
      releaseCharacter(model);
      model.userData.ring.material.dispose();
    }
    this.scene.remove(this.opening.root);
    this.opening = null;
    for (const trader of this.traderStalls) trader.visible = true;
    this.introRoot.visible = !this.view || this.celebrating;
  }
  celebrate(value) {
    if (!this.introRoot) return;
    this.celebrating = Boolean(value && this.cinematic);
    this.introRoot.visible = this.celebrating || !this.view;
    this.entityRoot.visible = !this.celebrating && Boolean(this.view);
    this.effectRoot.visible = !this.celebrating;
  }
  async useHostedArt() {
    this.localArt = await loadHostedArt(withVision);
    for (const camp of this.campDecorations) attachLocalCamp(camp, this.localArt);
  }
  anticipateOrder(seq, command) {
    if (!Number.isInteger(seq)) return;
    const point = commandPoint(command, this.view?.entities, this.view?.items);
    if (!point) return;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.65, 0.9, 24),
      new THREE.MeshBasicMaterial({ color: command.action === 'attack' ? '#f05b53' : '#b2ecb6', transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(point.x, surfaceHeight(point.x, point.z, this.map) + 0.14, point.z);
    ring.renderOrder = 3;
    this.effectRoot.add(ring);
    this.orderMarkers.set(seq, { ring, ttl: feedbackLifetime(), acknowledged: false });
  }
  acknowledgeOrder(seq, ok) {
    const marker = this.orderMarkers.get(seq);
    if (!marker) return;
    marker.acknowledged = true;
    marker.ttl = feedbackLifetime(ok);
    marker.ring.material.color.set(ok ? '#b2ecb6' : '#f05b53');
  }
  setView(view) {
    this.endOpening();
    this.interpolation.push(view);
    const first = !this.view;
    if (first && view.map) this.replaceTerrain(view.map, view.traders);
    if (view.map?.shrine && !this.shrineRing) {
      this.shrineRing = new THREE.Mesh(
        new THREE.RingGeometry(view.map.shrine.radius - 0.35, view.map.shrine.radius, 48),
        new THREE.MeshBasicMaterial({ color: '#f05b53', side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthWrite: false }),
      );
      this.shrineRing.rotation.x = -Math.PI / 2;
      this.shrineRing.position.set(view.map.shrine.x, 0.38, view.map.shrine.z);
      this.effectRoot.add(this.shrineRing);
    }
    if (this.shrineRing) {
      this.shrineRing.visible = Boolean(view.shrine?.active);
      this.shrineRing.material.color.set(view.shrine?.controllerTeam === 0 ? '#74ead7' : view.shrine?.controllerTeam === 1 ? '#ff795d' : '#f05b53');
    }
    if (view.map?.kind === 'fantasy' && !this.artLoading) {
      this.artLoading = this.useHostedArt().catch(error => {
        console.error('Heartlands artwork could not load:', error);
        this.onError('Heartlands artwork could not load. The default artwork will be used; reload to retry.');
      });
    }
    this.view = view; this.fog.visible = false; vision.enabled.value = 1;
    if (this.introRoot && !this.celebrating) { this.introRoot.visible = false; this.entityRoot.visible = true; }
    if (first) {
      const start = view.map ? view.entities.find(e => e.owner === view.you && e.kind === 'keep') : STARTS[view.you];
      if (start) this.target.set(start.x, 0, start.z + 4);
      this.zoom = 34;
    }
    const ids = new Set(view.entities.map(e => e.id));
    for (const [id, model] of this.models) if (!ids.has(id)) {
      if (model.userData.batchResource) this.resourceBatchesDirty = true;
      releaseBuildingOcclusion(model); releaseBuildingFire(model); releaseCharacter(model); model.userData.ring?.material.dispose(); this.entityRoot.remove(model); this.models.delete(id);
    }
    for (const e of view.entities) {
      let model = this.models.get(e.id);
      const species = creatureKind(e, view.players);
      const art = this.map?.kind === 'fantasy' ? this.localArt : null;
      const appearance = JSON.stringify([e.type, e.kind, e.archetype, e.owner, species, e.campGuard,
        (species === 'bandit' || e.type === 'resource') && Boolean(art)]);
      if (model && model.userData.appearance !== appearance) {
        const previous = model;
        if (previous.userData.batchResource || (e.type === 'resource' && !art)) this.resourceBatchesDirty = true;
        model = makeEntity(e, this.onError, species, art);
        model.position.copy(previous.position); model.rotation.copy(previous.rotation);
        model.userData.entity = previous.userData.entity;
        releaseBuildingOcclusion(previous); releaseBuildingFire(previous); releaseCharacter(previous); previous.userData.ring?.material.dispose();
        this.entityRoot.remove(previous); this.models.set(e.id, model); this.entityRoot.add(model);
      }
      if (!model) {
        model = makeEntity(e, this.onError, species, art); model.position.set(e.x, surfaceHeight(e.x, e.z, this.map) + 0.05, e.z);
        this.models.set(e.id, model); this.entityRoot.add(model);
        if (e.type === 'resource' && !art) this.resourceBatchesDirty = true;
      }
      model.userData.appearance = appearance;
      model.userData.batchResource = e.type === 'resource' && !art;
      if (e.kind === 'hero' && model.userData.entity?.mana - e.mana > 10) model.userData.castLeft = 1;
      const feedback = classifyCombat(model.userData.entity, e, view.tick);
      const durations = combatFeedbackDurations(this.reducedMotion.matches);
      if (feedback.attack) {
        if (!this.reducedMotion.matches) model.userData.attackLeft = 0.65;
        model.userData.telegraphLeft = durations.telegraph;
      }
      if (feedback.damaged) {
        model.userData.hitLeft = durations.hitStop;
        model.userData.healthPopLeft = durations.healthPop;
        model.userData.healthPopDuration = durations.healthPop;
        model.userData.knockbackLeft = durations.knockback;
        model.userData.knockbackDuration = durations.knockback;
        model.userData.knockbackOffset = knockbackOffset(e, view.entities);
        if (durations.hitStop > 0) this.combatHitStop = Math.max(this.combatHitStop, durations.hitStop);
      }
      model.userData.entity = e;
      model.userData.destination = { x: e.x, z: e.z };
      if (model.userData.ring) model.userData.ring.visible = this.selected.has(e.id);
      if (model.userData.health) model.userData.health.scale.x = Math.max(0, e.hp / e.maxHp);
      if (e.type === 'building') {
        model.scale.y = e.construction ? Math.max(0.2, 1 - e.construction / BUILDINGS[e.kind].time) : 1;
        updateBuildingFire(model, e);
      }
      const visible = !e.remembered || e.type === 'building';
      if (model.userData.batchResource && model.visible !== visible) this.resourceBatchesDirty = true;
      model.visible = visible;
    }
    if (this.resourceBatchesDirty) this.updateResourceBatches();
    const lootIds = new Set(view.items.map(item => item.id));
    for (const [id, model] of this.loot) if (!lootIds.has(id)) { this.entityRoot.remove(model); this.loot.delete(id); }
    for (const item of view.items) if (!this.loot.has(item.id)) {
      const model = new THREE.Group();
      const crystal = sphere(model, 0.6, [0, 0.75, 0], '#e7c7ff'); crystal.scale.y = 1.5;
      box(model, [1.1, 0.15, 1.1], [0, 0.12, 0], '#755b99');
      model.position.set(item.x, surfaceHeight(item.x, item.z, this.map) + 0.05, item.z); model.userData.item = item;
      this.loot.set(item.id, model); this.entityRoot.add(model);
    }
    const gridWidth = (this.map?.width || SIZE) / CELL, gridHeight = (this.map?.height || SIZE) / CELL;
    for (const camp of this.campDecorations) {
      const x = Math.floor(camp.position.x / CELL), z = Math.floor(camp.position.z / CELL);
      camp.visible = view.fog[z * gridWidth + x] === 2;
    }
    for (let z = 0; z < gridHeight; z++) for (let x = 0; x < gridWidth; x++) {
      const fog = view.fog[z * gridWidth + x], index = ((gridHeight - 1 - z) * gridWidth + x) * 4;
      this.fogData[index] = 8; this.fogData[index + 1] = 25; this.fogData[index + 2] = 30;
      this.fogData[index + 3] = !this.landCells[z * gridWidth + x] || fog === 2 ? 0 : fog === 1 ? 155 : 245;
    }
    this.fogTexture.needsUpdate = true;
    this.updateTransientEffects(view);
  }
  updateResourceBatches() { updateResourceBatches(this); }
  updateTransientEffects(view) {
    const groups = new Map();
    const add = (key, shape, color, options, item) => {
      let group = groups.get(key);
      if (!group) {
        group = { shape, material: transientMaterial(color, options), items: [] };
        groups.set(key, group);
      }
      group.items.push(item);
    };
    for (const effect of view.effects) {
      const color = effect.kind === 'heal' ? '#89e4ba' : '#ffae65';
      add(`effect:${color}:${effect.radius}`, 'ring', color,
        { side: THREE.DoubleSide, transparent: true, opacity: 0.7, depthWrite: false }, effect);
    }
    for (const projectile of view.projectiles) {
      const color = projectile.color === 'red' ? '#ff7950' : projectile.kind === 'ram' ? '#747b76' :
        projectile.kind === 'tower' ? '#f6d487' : '#ffe0a2';
      add(`projectile:${projectile.kind}:${color}`, projectile.kind === 'ram' ? 'ram' : 'sphere', color, {}, projectile);
    }
    const active = new Set();
    for (const [key, group] of groups) {
      const { shape, material, items } = group;
      let batch = this.effectBatches.get(key);
      if (!batch || batch.instanceMatrix.count < items.length) {
        const capacity = 2 ** Math.ceil(Math.log2(Math.max(8, items.length)));
        const geometry = shape === 'ring' ? geometryForTransientRing(items[0].radius) :
          shape === 'ram' ? geometryForTransientRam() : geometryForTransientSphere();
        const replacement = new THREE.InstancedMesh(geometry, material, capacity);
        if (batch) {
          this.effectRoot.remove(batch);
          batch.dispose();
        }
        batch = replacement;
        this.effectBatches.set(key, batch);
        this.effectRoot.add(batch);
      }
      batch.count = items.length;
      for (let i = 0; i < items.length; i++) {
        const item = items[i], transform = this.effectTransform;
        if (shape === 'ring') {
          transform.position.set(item.x, surfaceHeight(item.x, item.z, this.map) + 0.35, item.z);
          transform.rotation.set(-Math.PI / 2, 0, 0);
          transform.scale.setScalar(1);
        } else {
          transform.position.set(item.x, surfaceHeight(item.x, item.z, this.map) + 1.65, item.z);
          transform.rotation.set(0, 0, 0);
          transform.scale.setScalar(shape === 'ram' ? 0.36 : item.kind === 'tower' ? 0.14 : 0.18);
        }
        transform.updateMatrix();
        batch.setMatrixAt(i, transform.matrix);
      }
      batch.instanceMatrix.needsUpdate = true;
      batch.computeBoundingSphere();
      active.add(key);
    }
    for (const [key, batch] of this.effectBatches) if (!active.has(key)) batch.count = 0;
  }
  setSelection(ids) {
    this.selected = new Set(ids);
    for (const [id, model] of this.models) if (model.userData.ring) model.userData.ring.visible = this.selected.has(id);
  }
  point(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.pointer, this.camera);
    const result = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(this.ground, result)) return null;
    for (let i = 0; i < 4; i++) {
      const height = surfaceHeight(result.x, result.z, this.map);
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -height);
      if (!this.ray.ray.intersectPlane(plane, result)) return null;
    }
    return { x: result.x, z: result.z };
  }
  hit(point, touch = false) {
    if (!this.view || !point) return null;
    for (const intersection of this.ray.intersectObjects(this.entityRoot.children, true)) {
      let visible = intersection.object;
      while (visible && visible.visible && visible !== this.entityRoot) visible = visible.parent;
      if (visible && !visible.visible) continue;
      const resource = intersection.object.userData.resources?.[intersection.instanceId];
      if (resource?.visible && !resource.userData.entity.remembered) return resource.userData.entity;
      let model = intersection.object;
      while (model && !model.userData.entity && !model.userData.item) model = model.parent;
      if (model?.userData.entity && !model.userData.entity.remembered) return model.userData.entity;
      if (model?.userData.item) return model.userData.item;
    }
    const tolerance = touch ? 2 : 1;
    const entities = this.view.entities.filter(e => !e.remembered && Math.hypot(e.x - point.x, e.z - point.z) <= (e.radius || 0.8) + tolerance);
    entities.sort((a, b) => Math.hypot(a.x - point.x, a.z - point.z) - Math.hypot(b.x - point.x, b.z - point.z));
    if (entities.length) return entities[0];
    return this.view.items.find(e => Math.hypot(e.x - point.x, e.z - point.z) < 1.8) || null;
  }
  screenPoint(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const point = new THREE.Vector3(e.x, surfaceHeight(e.x, e.z, this.map) + 0.85, e.z).project(this.camera);
    return { x: rect.left + (point.x + 1) / 2 * rect.width, y: rect.top + (1 - point.y) / 2 * rect.height,
      visible: point.x >= -1 && point.x <= 1 && point.y >= -1 && point.y <= 1 && point.z >= -1 && point.z <= 1 };
  }
  center(point) { this.target.set(point.x, 0, point.z); }
  panPixels(dx, dy) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const a = this.point({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
    const b = this.point({ clientX: rect.left + rect.width / 2 + dx, clientY: rect.top + rect.height / 2 + dy });
    if (a && b) { this.target.x += a.x - b.x; this.target.z += a.z - b.z; }
  }
  pinchZoom(ratio, x, y) {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    const before = this.point({ clientX: x, clientY: y });
    this.zoom = THREE.MathUtils.clamp(this.zoom / ratio, 19, 95);
    this.updateCamera();
    const after = this.point({ clientX: x, clientY: y });
    if (before && after) { this.target.x += before.x - after.x; this.target.z += before.z - after.z; }
  }
  reset() {
    for (const model of this.models.values()) { releaseBuildingOcclusion(model); releaseBuildingFire(model); releaseCharacter(model); model.userData.ring?.material.dispose(); }
    this.entityRoot.clear(); this.models.clear(); this.loot.clear(); this.view = null;
    for (const batch of this.resourceBatches.values()) batch.dispose();
    this.resourceBatches.clear(); this.resourceBatchesDirty = true;
    this.interpolation.clear();
    for (const marker of this.orderMarkers.values()) {
      marker.ring.geometry.dispose();
      marker.ring.material.dispose();
      this.effectRoot.remove(marker.ring);
    }
    this.orderMarkers.clear();
    if (this.map) this.replaceTerrain(null, null);
    this.celebrating = false;
    this.fog.visible = false; vision.enabled.value = 0; this.preview();
  }
  resize() {
    const { width, height } = this.container.getBoundingClientRect();
    const budget = this.lowQuality ? 512 * 288 : 960 * 540;
    const ratio = this.qualityLevel === 'high' ? Math.min(devicePixelRatio, 1.5) :
      Math.min(1, Math.sqrt(budget / Math.max(1, width * height)));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height); this.camera.aspect = width / height; this.camera.updateProjectionMatrix();
  }
  quality(value) {
    if (!['low', 'medium', 'high'].includes(value)) throw new RangeError('Unsupported graphics quality.');
    this.qualityLevel = value;
    this.lowQuality = value === 'low';
    for (const forest of this.introForest || []) forest.count = this.lowQuality ? 120 : 320;
    this.renderer.shadowMap.enabled = value !== 'low';
    const shadowSize = value === 'medium' ? 1024 : 2048;
    if (value !== 'low' && this.sun.shadow.mapSize.x !== shadowSize) {
      this.sun.shadow.mapSize.set(shadowSize, shadowSize);
      this.sun.shadow.map?.dispose(); this.sun.shadow.map = null;
    }
    if (this.cinematic && !this.lowQuality && !this.environment) {
      const environment = new RoomEnvironment(), generator = new THREE.PMREMGenerator(this.renderer);
      this.environment = generator.fromScene(environment, 0.04);
      this.scene.environmentIntensity = 0.28;
      environment.dispose(); generator.dispose();
    }
    this.scene.environment = this.lowQuality ? null : this.environment?.texture ?? null;
    this.scene.traverse(node => {
      if (!node.isMesh) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.needsUpdate = true;
    });
    this.resize();
  }
  updateCamera() {
    if (this.opening) {
      const scale = Math.max(1, 1 / this.camera.aspect);
      this.camera.position.set(48, 25 * scale, 47 + 25 * scale);
      this.camera.lookAt(48, 0, 47); this.camera.updateMatrixWorld(); return;
    }
    if (this.cinematic && (!this.view || this.celebrating)) {
      const time = this.reducedMotion.matches ? 0 : this.clock.elapsedTime;
      const orbit = Math.sin(time * 0.055) * 0.12;
      const aspect = this.camera.aspect;
      this.camera.position.set(58 + Math.sin(orbit) * 24, 10 + Math.sin(time * 0.08) * 0.25, aspect < 1 ? 76 : 66);
      this.camera.lookAt(43, 3.5, 43); this.camera.updateMatrixWorld(); return;
    }
    this.camera.position.set(this.target.x, this.zoom * 1.15, this.target.z + this.zoom * 0.9);
    this.camera.lookAt(this.target); this.camera.updateMatrixWorld();
  }
  render() {
    if (this.updatePresentation()) this.renderer.render(this.scene, this.camera);
  }
  updatePresentation() {
    const showcase = this.cinematic && (!this.view || this.celebrating);
    const now = performance.now();
    if (showcase && now - (this.lastIntroFrame || 0) < 1000 / (this.reducedMotion.matches ? 4 : this.lowQuality ? 15 : 30)) return false;
    this.lastIntroFrame = now;
    const elapsed = this.clock.getDelta(), dt = Math.min(0.1, elapsed), time = this.clock.elapsedTime;
    this.combatHitStop = Math.max(0, this.combatHitStop - dt);
    const combatHitStopped = this.combatHitStop > 0;
    if (this.opening) {
      const openingElapsed = now - this.opening.started;
      const progress = Math.min(1, openingElapsed / OPENING_DURATION_MS);
      for (const model of this.opening.models) {
        const entity = model.userData.entity;
        const front = entity.kind === 'guard', advance = Math.min(1, progress / 0.6);
        const z = entity.z + (entity.team === 0 ? 1 : -1) * advance * (front ? 9.15 : 2);
        model.position.set(entity.x, surfaceHeight(entity.x, z), z);
        if (front && progress >= 0.6) model.userData.attackLeft = 0.2;
        if (entity.kind === 'ranger' && progress >= 0.16) model.userData.attackLeft = 0.2;
        if (entity.archetype === 'mage' && progress >= 0.3) model.userData.castLeft = 0.2;
        animateCharacter(model, dt, front && progress < 0.6, entity);
      }
      for (const arrow of this.opening.arrows) {
        const phase = ((openingElapsed + arrow.offset) % 1800) / 1800;
        arrow.mesh.visible = progress >= 0.16 && phase < 0.8;
        const z = arrow.shooter.position.z + arrow.direction * (2 + phase * 18);
        arrow.mesh.position.set(arrow.shooter.position.x, surfaceHeight(arrow.shooter.position.x, z) + 2 + Math.sin(phase * Math.PI) * 2, z);
      }
    }
    atmosphere.time.value = showcase && this.reducedMotion.matches ? 0 : time;
    atmosphere.strength.value = showcase ? this.lowQuality ? 0.22 : 0.38 : 0.12;
    vision.enabled.value = showcase || !this.view ? 0 : 1;
    if (elapsed > 0) { this.frameTimes.push(elapsed * 1000); if (this.frameTimes.length > 300) this.frameTimes.shift(); }
    const speed = this.zoom * dt * 0.65;
    if (this.keys.has('ArrowLeft') || this.keys.has('a')) this.target.x -= speed;
    if (this.keys.has('ArrowRight') || this.keys.has('d')) this.target.x += speed;
    if (this.keys.has('ArrowUp') || this.keys.has('w')) this.target.z -= speed;
    if (this.keys.has('ArrowDown') || this.keys.has('s')) this.target.z += speed;
    const edgeSpeed = edgePanDistance(this.zoom, elapsed);
    if (this.view) { this.target.x += this.edge.x * edgeSpeed; this.target.z += this.edge.z * edgeSpeed; }
    this.target.x = THREE.MathUtils.clamp(this.target.x, 2, (this.map?.width || SIZE) - 2);
    this.target.z = THREE.MathUtils.clamp(this.target.z, 2, (this.map?.height || SIZE) - 2);
    this.updateCamera();
    this.sun.position.x = this.target.x - 33; this.sun.position.z = this.target.z - 18;
    this.sun.target.position.set(this.target.x, 0, this.target.z);
    if (this.ghost.visible) this.ghost.position.y = surfaceHeight(this.ghost.position.x, this.ghost.position.z, this.map) + 0.35;
    this.waterTexture.offset.x = time * 0.002; this.waterTexture.offset.y = time * 0.001;
    const renderView = this.interpolation.sample(now);
    const renderEntities = new Map(renderView?.entities.map(entity => [entity.id, entity]) || []);
    const movedResourceBatches = new Set();
    for (const [seq, marker] of this.orderMarkers) {
      marker.ttl -= dt;
      marker.ring.scale.setScalar(1 + Math.max(0, 1 - marker.ttl) * 0.35);
      marker.ring.material.opacity = THREE.MathUtils.clamp(marker.ttl / (marker.acknowledged ? 0.35 : 0.8), 0, 0.9);
      if (marker.ttl <= 0) {
        this.effectRoot.remove(marker.ring);
        marker.ring.geometry.dispose();
        marker.ring.material.dispose();
        this.orderMarkers.delete(seq);
      }
    }
    for (const [id, model] of this.models) {
      const e = model.userData.entity;
      const interpolated = renderEntities.get(id);
      if (interpolated) model.userData.destination = { x: interpolated.x, z: interpolated.z };
      const dest = model.userData.destination;
      if (e?.type === 'building') animateBuildingFire(model, time, this.reducedMotion.matches);
      if (!combatHitStopped && !model.userData.rig && !model.userData.creature) model.userData.attackLeft = Math.max(0, (model.userData.attackLeft || 0) - dt);
      model.userData.telegraphLeft = Math.max(0, (model.userData.telegraphLeft || 0) - dt);
      model.userData.hitLeft = Math.max(0, (model.userData.hitLeft || 0) - dt);
      model.userData.knockbackLeft = Math.max(0, (model.userData.knockbackLeft || 0) - dt);
      model.userData.healthPopLeft = Math.max(0, (model.userData.healthPopLeft || 0) - dt);
      if (model.userData.ring) {
        model.userData.ring.visible = this.selected.has(id) || model.userData.telegraphLeft > 0;
        model.userData.ring.material.color.set(model.userData.telegraphLeft > 0 ? '#f05b53' : '#b2ecb6');
      }
      if (model.userData.health?.parent) {
        const popLeft = model.userData.healthPopLeft || 0;
        const popDuration = model.userData.healthPopDuration || 0;
        model.userData.health.parent.scale.y = healthBarPopScale(popDuration - popLeft, popDuration);
      }
      const knockbackLeft = model.userData.knockbackLeft || 0;
      if (knockbackLeft > 0 && model.userData.knockbackOffset) {
        const progress = knockbackLeft / (model.userData.knockbackDuration || 1);
        model.position.x += model.userData.knockbackOffset.x * progress * dt / 0.16;
        model.position.z += model.userData.knockbackOffset.z * progress * dt / 0.16;
      }
      if (dest) {
        const dx = dest.x - model.position.x, dz = dest.z - model.position.z;
        model.position.x += dx * Math.min(1, dt * 14); model.position.z += dz * Math.min(1, dt * 14);
        const moving = Math.hypot(dx, dz) > 0.08;
        if (e.type === 'unit' && moving) {
          const angle = Math.atan2(dx, dz) - model.rotation.y;
          model.rotation.y += Math.atan2(Math.sin(angle), Math.cos(angle)) * Math.min(1, dt * 12);
        }
        model.position.y = surfaceHeight(model.position.x, model.position.z, this.map) + 0.05;
        if ((dx || dz) && model.userData.resourceParts?.length) {
          model.updateMatrix();
          for (const { batch, mesh, index } of model.userData.resourceParts) {
            batch.setMatrixAt(index, this.resourceMatrix.multiplyMatrices(model.matrix, mesh.matrix));
            batch.instanceMatrix.needsUpdate = true;
            movedResourceBatches.add(batch);
          }
        }
        if (e.type === 'unit' && e.kind !== 'ram' && !model.userData.rig && !model.userData.creature && moving) model.position.y += Math.sin(time * 12 + e.id) * 0.08;
        animateCharacter(model, combatHitStopped ? 0 : dt, moving, e);
        const limbs = model.userData.limbs;
        if (limbs) {
          const stride = moving ? Math.sin(time * 10 + e.id) : 0;
          limbs.legs[0].rotation.x = stride * 0.6; limbs.legs[1].rotation.x = -stride * 0.6;
          limbs.arms[0].rotation.x = -stride * 0.45; limbs.arms[1].rotation.x = stride * 0.45;
          if (!moving && ['gather', 'construct'].includes(e.order?.action)) {
            limbs.arms[1].rotation.x = -0.65 + Math.sin(time * 8 + e.id) * 0.8;
          }
        }
      }
      const attackPhase = !combatHitStopped && model.userData.attackLeft > 0 ? Math.sin(Math.PI * THREE.MathUtils.clamp(1 - model.userData.attackLeft / 0.65, 0, 1)) : 0;
      if (model.userData.catapult) {
        model.userData.catapult.arm.rotation.x = -0.45 + attackPhase * 1.45;
        aimAt(model.userData.catapult.swivel, e, this.view?.entities || emptyList, UNITS.ram.range, dt);
        const moving = dest && Math.hypot(dest.x - model.position.x, dest.z - model.position.z) > 0.08;
        if (moving) for (const wheel of model.userData.catapult.wheels) wheel.rotation.x += dt * 2.5;
      }
      if (model.userData.tower) {
        aimAt(model.userData.tower.turret, e, this.view?.entities || emptyList, BUILDINGS.tower.range, dt);
        model.userData.tower.bow.position.z = 0.15 - attackPhase * 0.2;
      }
      if (model.userData.cape) model.userData.cape.rotation.x = -0.2 + Math.sin(time * 3 + id) * 0.08;
      if (model.userData.banner) model.userData.banner.rotation.y = Math.sin(time * 3 + id) * 0.18;
      for (const wing of model.userData.wings || emptyList) wing.rotation.z = Math.sin(time * 2) * 0.12 * wing.userData.wing;
    }
    for (const batch of movedResourceBatches) batch.computeBoundingSphere();
    if (showcase) for (const model of this.showcaseModels) {
      const animatedTime = this.reducedMotion.matches ? 0 : time;
      animateCharacter(model, this.reducedMotion.matches ? 0 : dt, false, model.userData.entity);
      for (const wing of model.userData.wings || emptyList) wing.rotation.z = Math.sin(animatedTime * 2) * 0.12 * wing.userData.wing;
      if (model.userData.banner) model.userData.banner.rotation.y = Math.sin(animatedTime * 2) * 0.12;
    }
    if (this.view && !showcase && now - (this.lastOcclusionUpdate || 0) >= 200) {
      this.scene.updateMatrixWorld(true);
      updateBuildingOcclusion(this.camera, this.models.values());
      this.lastOcclusionUpdate = now;
    }
    return true;
  }
  performance() {
    const samples = [...this.frameTimes].sort((a, b) => a - b);
    return { medianMs: samples[Math.floor(samples.length / 2)], p95Ms: samples[Math.floor(samples.length * 0.95)], drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles, width: this.container.clientWidth, height: this.container.clientHeight, pixelRatio: this.renderer.getPixelRatio(), drawingWidth: this.renderer.domElement.width, drawingHeight: this.renderer.domElement.height };
  }
  presentation() {
    const visible = this.opening?.models || (this.cinematic && (!this.view || this.celebrating) ? this.showcaseModels : [...this.models.values()]);
    return {
      mode: this.opening ? 'opening' : this.celebrating ? 'outcome' : this.view ? 'battle' : 'intro',
      rigs: visible.filter(model => model.userData.rig).length,
      states: visible.flatMap(model => model.userData.rig ? [model.userData.rig.state] : []),
      openingPositions: this.opening ? visible.map(model => ({ team: model.userData.entity.team, kind: model.userData.entity.kind,
        archetype: model.userData.entity.archetype, x: model.position.x, z: model.position.z,
        screen: model.position.clone().setY(model.position.y + 2).project(this.camera).toArray() })) : [],
      openingArrows: this.opening ? this.opening.arrows.map(arrow => ({ visible: arrow.mesh.visible, z: arrow.mesh.position.z })) : [],
      traderVisibility: this.traderStalls.map(trader => trader.visible),
      camera: this.camera.position.toArray(), time: this.clock.elapsedTime,
      reducedMotion: this.reducedMotion.matches,
    };
  }
}
