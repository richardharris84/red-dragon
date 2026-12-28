import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const guardName = 'POLY_FantasyMale_Combat.glb', tentName = 'SM_Tent_A.glb';
const actionNames = { walk: 'Walk_N', run: 'Run_N', attack: 'Attack', work: 'Work', cast: 'Cast' };

async function loadFile(file, withVision) {
  if (!file || file.size < 20 || file.size > 20 * 1024 * 1024) throw new Error('Each GLB must be between 20 bytes and 20 MB.');
  const buffer = await file.arrayBuffer(), header = new DataView(buffer);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 ||
      header.getUint32(8, true) !== buffer.byteLength || header.getUint32(16, true) !== 0x4e4f534a)
    throw new Error(`${file.name} is not a valid glTF 2 GLB.`);
  const length = header.getUint32(12, true);
  if (length > buffer.byteLength - 20) throw new Error(`${file.name} has an invalid JSON chunk.`);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length)));
  if (!Array.isArray(json.buffers) || json.buffers.length !== 1 || json.buffers[0].uri !== undefined ||
      (json.images || []).some(image => image.uri !== undefined)) throw new Error(`${file.name} must contain all assets internally.`);
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  const materials = new Map();
  let meshes = 0, skinned = 0;
  gltf.scene.traverse(node => {
    if (!node.isMesh) return;
    meshes++; if (node.isSkinnedMesh) skinned++;
    node.castShadow = true; node.receiveShadow = true;
    const prepare = original => {
      if (!materials.has(original)) materials.set(original, withVision(original.clone()));
      return materials.get(original);
    };
    node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material);
  });
  const bounds = new THREE.Box3().setFromObject(gltf.scene), size = bounds.getSize(new THREE.Vector3());
  if (!meshes || !Number.isFinite(size.y) || size.y <= 0) throw new Error(`${file.name} has invalid geometry.`);
  return { gltf, bounds, size, skinned };
}

export async function loadLocalArt(files, withVision) {
  const selected = [...files];
  if (selected.length !== 2 || new Set(selected.map(file => file.name)).size !== 2)
    throw new Error(`Select exactly ${guardName} and ${tentName}.`);
  const guard = await loadFile(selected.find(file => file.name === guardName), withVision);
  const tent = await loadFile(selected.find(file => file.name === tentName), withVision);
  if (!Number.isFinite(tent.size.x) || !Number.isFinite(tent.size.z) || Math.max(tent.size.x, tent.size.z) <= 0)
    throw new Error(`${tentName} has invalid dimensions.`);
  const names = new Set(guard.gltf.animations.map(clip => clip.name));
  const idle = [...names].find(name => name.endsWith('relax-378947'));
  if (!guard.skinned || !idle || Object.values(actionNames).some(name => !names.has(name)))
    throw new Error(`${guardName} is missing the required skinned animations.`);
  return { guard: { ...guard, idle }, tent };
}

export function attachLocalGuard(group, template) {
  const root = clone(template.gltf.scene);
  const scale = 2.45 / template.size.y;
  root.scale.setScalar(scale); root.position.y = -template.bounds.min.y * scale;
  const mixer = new THREE.AnimationMixer(root), actions = {};
  for (const [state, name] of Object.entries({ idle: template.idle, ...actionNames }))
    actions[state] = mixer.clipAction(THREE.AnimationClip.findByName(template.gltf.animations, name));
  group.add(root); group.remove(group.userData.placeholder);
  delete group.userData.placeholder; delete group.userData.limbs; delete group.userData.cape;
  group.userData.rig = { root, mixer, actions, state: 'idle' };
  actions.idle.play();
}

export function attachLocalTent(group, template) {
  const root = template.gltf.scene.clone(true);
  const scale = 3.2 / Math.max(template.size.x, template.size.z);
  root.scale.setScalar(scale);
  root.position.set(2.6, -template.bounds.min.y * scale, 0);
  root.rotation.y = Math.PI / 3; group.add(root);
}
