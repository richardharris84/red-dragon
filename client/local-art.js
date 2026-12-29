import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const actionNames = { walk: 'Walk_N', run: 'Run_N', attack: 'Attack', work: 'Work', cast: 'Cast' };
const props = ['SM_Tent_A', 'SM_Tree_A_Full', 'SM_Tree_B_Full', 'SM_Tree_C_Full', 'SM_Bush_A', 'SM_Bush_B',
  'SM_Rock_Medium_A', 'SM_Rock_Medium_B', 'SM_Rock_Medium_C', 'SM_Crate', 'SM_Firewood_A', 'SM_Log_A'];
const variants = ['Combat', 'Locomotion', 'Studio'];
const characters = ['Male', 'Female'];
const foliageColors = ['#57934f', '#87ad59', '#ca9b54', '#ca80a0', '#65a18a'];
const hostedBase = 'https://assets.dragonisles.app';
const hostedNames = [...props.map(name => `${name}.glb`),
  ...characters.map(character => `POLY_Fantasy${character}_Combat.glb`)];
const supported = new Set([
  ...props.map(name => `${name}.glb`),
  ...characters.flatMap(character => variants.map(variant => `POLY_Fantasy${character}_${variant}.glb`)),
]);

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
  const materials = new Map(), foliage = new Map();
  let meshes = 0, skinned = 0;
  gltf.scene.traverse(node => {
    if (!node.isMesh) return;
    meshes++; if (node.isSkinnedMesh) skinned++;
    node.castShadow = true; node.receiveShadow = true;
    const prepare = original => {
      if (!materials.has(original)) {
        const prepared = withVision(original.clone());
        materials.set(original, prepared);
        if (/^SM_Tree_[ABC]_Full\.glb$/.test(file.name) && original.name === 'M_Tree_Leaves_D') {
          foliage.set(prepared, foliageColors.map(color => {
            const variant = withVision(original.clone());
            variant.color.set(color);
            return variant;
          }));
        }
      }
      return materials.get(original);
    };
    node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material);
  });
  const bounds = new THREE.Box3().setFromObject(gltf.scene), size = bounds.getSize(new THREE.Vector3());
  if (!meshes || ![size.x, size.y, size.z].every(Number.isFinite) || size.y <= 0 || Math.max(size.x, size.z) <= 0)
    throw new Error(`${file.name} has invalid geometry.`);
  return { gltf, bounds, size, skinned, foliage };
}

export async function loadLocalArt(files, withVision) {
  const selected = [...files];
  if (!selected.length) throw new Error('Select at least one supported converted GLB.');
  if (new Set(selected.map(file => file.name)).size !== selected.length) throw new Error('Each selected filename must be unique.');
  const unsupported = selected.find(file => !supported.has(file.name));
  if (unsupported) throw new Error(`Unsupported local artwork: ${unsupported.name}.`);
  const chosen = new Map(selected.map(file => [file.name, file]));
  const art = { props: {}, guards: [] };
  for (const name of props) {
    const file = chosen.get(`${name}.glb`);
    if (file) art.props[name] = await loadFile(file, withVision);
  }
  for (const character of characters) {
    const file = variants.map(variant => chosen.get(`POLY_Fantasy${character}_${variant}.glb`)).find(Boolean);
    if (!file) continue;
    const guard = await loadFile(file, withVision);
    const names = new Set(guard.gltf.animations.map(clip => clip.name));
    const idle = [...names].find(name => name.endsWith('relax-378947'));
    if (!guard.skinned || !idle) throw new Error(`${file.name} is missing the required skinned idle animation.`);
    const clips = Object.fromEntries(Object.entries(actionNames).map(([state, name]) =>
      [state, names.has(name) ? name : state === 'run' && names.has(actionNames.walk) ? actionNames.walk : idle]));
    art.guards.push({ ...guard, idle, clips });
  }
  return art;
}

export async function loadHostedArt(withVision) {
  const files = await Promise.all(hostedNames.map(async name => {
    const response = await fetch(`${hostedBase}/${name}`);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    return new File([await response.blob()], name);
  }));
  return loadLocalArt(files, withVision);
}

export function attachLocalGuard(group, template) {
  const root = clone(template.gltf.scene);
  const scale = 2.45 / template.size.y;
  const center = template.bounds.getCenter(new THREE.Vector3());
  root.scale.setScalar(scale); root.position.set(-center.x * scale, -template.bounds.min.y * scale, -center.z * scale);
  const mixer = new THREE.AnimationMixer(root), actions = {};
  for (const [state, name] of Object.entries({ idle: template.idle, ...template.clips }))
    actions[state] = mixer.clipAction(THREE.AnimationClip.findByName(template.gltf.animations, name));
  group.add(root); group.remove(group.userData.placeholder);
  delete group.userData.placeholder; delete group.userData.limbs; delete group.userData.cape;
  group.userData.rig = { root, mixer, actions, state: 'idle' };
  actions.idle.play();
}

export function attachLocalProp(group, template, { x = 0, z = 0, height, span, rotation = 0, foliage = 0 } = {}) {
  const pivot = new THREE.Group(), root = template.gltf.scene.clone(true);
  if (template.foliage.size) root.traverse(node => {
    if (!node.isMesh) return;
    const variant = original => template.foliage.get(original)?.[foliage % foliageColors.length] || original;
    node.material = Array.isArray(node.material) ? node.material.map(variant) : variant(node.material);
  });
  const scale = height ? height / template.size.y : span / Math.max(template.size.x, template.size.z);
  const center = template.bounds.getCenter(new THREE.Vector3());
  root.scale.setScalar(scale);
  root.position.set(-center.x * scale, -template.bounds.min.y * scale, -center.z * scale);
  pivot.position.set(x, 0, z); pivot.rotation.y = rotation; pivot.add(root); group.add(pivot);
  return pivot;
}

export function attachLocalCamp(group, art) {
  const placements = [
    ['SM_Tent_A', 0, -6, 3.2, Math.PI / 3], ['SM_Crate', 3, -4.5, 0.9, 0.25],
    ['SM_Firewood_A', -1.8, -1.8, 1.1, 0.6], ['SM_Crate', -3, -4.5, 0.9, 0.8],
    ['SM_Bush_A', -10, 4, 1.3, 0], ['SM_Bush_B', 10, 4, 1.3, 1],
    ['SM_Rock_Medium_A', -7, 4, 1.4, 0], ['SM_Rock_Medium_B', 7, 4, 1.3, 1],
    ['SM_Rock_Medium_C', 0, -9, 1.2, 2],
    ['SM_Tree_A_Full', -12, 7, 4.5, 0, 0], ['SM_Tree_B_Full', 12, 7, 4.5, 1, 3],
    ['SM_Crate', 4, -4.5, 0.8, 0.7], ['SM_Firewood_A', 3, -2.5, 1, 1.4],
  ];
  for (const [name, x, z, span, rotation, foliage] of placements) {
    if (art.props[name]) attachLocalProp(group, art.props[name], { x, z, span, rotation, foliage });
  }
}
