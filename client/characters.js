import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import knightUrl from './assets/characters/knight.glb?url';
import mageUrl from './assets/characters/mage.glb?url';
import rogueUrl from './assets/characters/rogue.glb?url';
import { animateCreature } from './creatures.js';

const templates = new Map(), reported = new Set();
const clothing = new Map();
const shirtColors = { worker: '#edb75c', guard: '#dc695c', ranger: '#62be86', mender: '#b895e8', hero: '#72b8e4' };
const clothMasks = {
  knight: 'cloth.r > cloth.g * 1.3 && cloth.r > cloth.b * 1.2',
  mage: 'cloth.b > cloth.r * 1.05 && cloth.b > cloth.g * 1.1',
  rogue: 'cloth.g > cloth.r * 1.1 && cloth.g > cloth.b * 1.05',
};
const urls = { knight: knightUrl, mage: mageUrl, rogue: rogueUrl };
const shaftGeometry = new THREE.CylinderGeometry(0.035, 0.045, 1, 5), headGeometry = new THREE.BoxGeometry(0.55, 0.12, 0.12);
const clips = { idle: 'Idle', walk: 'Walking_A', run: 'Running_A', work: '1H_Melee_Attack_Chop', attack: '1H_Melee_Attack_Chop', cast: 'Spellcasting' };

export function attachCharacter(group, entity, withVision, onError) {
  const kind = entity.kind === 'hero' ? { warden: 'knight', mage: 'mage', tide: 'rogue' }[entity.archetype] :
    { worker: 'rogue', guard: 'knight', ranger: 'rogue', mender: 'mage' }[entity.kind];
  if (!kind) return;
  if (!templates.has(kind)) templates.set(kind, new GLTFLoader().loadAsync(urls[kind]).then(gltf => {
    gltf.scene.traverse(node => {
      if (!node.isMesh) return;
      node.castShadow = true; node.receiveShadow = true;
      const prepare = original => withVision(original.clone());
      node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material);
    });
    return gltf;
  }));
  templates.get(kind).then(gltf => {
    if (group.userData.disposed) return;
    const root = clone(gltf.scene);
    root.traverse(node => {
      if (!node.isMesh) return;
      if (node.isSkinnedMesh) {
        if (!node.name.endsWith('_Body')) return;
        const key = `${kind}:${entity.kind}`;
        if (!clothing.has(key)) {
          const color = new THREE.Color(shirtColors[entity.kind]);
          const makeClothing = original => {
            const material = withVision(original.clone()), visionShader = material.onBeforeCompile;
            material.onBeforeCompile = shader => {
              visionShader(shader); shader.uniforms.unitClothColor = { value: color };
              shader.fragmentShader = `uniform vec3 unitClothColor;\n${shader.fragmentShader}`.replace('#include <map_fragment>', `#include <map_fragment>
                vec3 cloth = diffuseColor.rgb;
                if (${clothMasks[kind]}) {
                  float shade = max(max(cloth.r, cloth.g), cloth.b);
                  diffuseColor.rgb = unitClothColor * (0.25 + shade * 0.9);
                }`);
            };
            material.customProgramCacheKey = () => `unit-cloth:${key}`;
            return material;
          };
          clothing.set(key, Array.isArray(node.material) ? node.material.map(makeClothing) : makeClothing(node.material));
        }
        node.material = clothing.get(key);
        return;
      }
      node.visible = /Cape|Helmet|Hat|Hood/i.test(node.name) ||
        (kind === 'knight' && ['1H_Sword', 'Badge_Shield'].includes(node.name)) ||
        (kind === 'mage' && /Staff/i.test(node.name)) ||
        (entity.kind === 'ranger' && node.name === '1H_Crossbow') ||
        (entity.kind === 'hero' && kind === 'rogue' && ['Knife', 'Knife_Offhand'].includes(node.name));
      if (entity.kind === 'worker') node.visible = false;
    });
    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3();
    root.traverse(node => { if (node.isSkinnedMesh) bounds.expandByObject(node); });
    const height = bounds.max.y - bounds.min.y;
    if (!Number.isFinite(height) || height <= 0) throw new Error('Character has invalid dimensions.');
    const scale = (entity.kind === 'hero' ? 3.2 : entity.kind === 'worker' ? 2.3 : 2.6) / height;
    root.scale.setScalar(scale); root.position.y = -bounds.min.y * scale;
    if (entity.kind === 'worker') {
      const hand = root.getObjectByName('handslotr') || root.getObjectByName('handslot.r');
      if (!hand) throw new Error('Worker hand attachment is missing.');
      const tool = new THREE.Group();
      const shaft = new THREE.Mesh(shaftGeometry, new THREE.MeshStandardMaterial({ color: '#936a40', roughness: 0.9 }));
      const head = new THREE.Mesh(headGeometry, new THREE.MeshStandardMaterial({ color: '#a3b2b8', metalness: 0.6, roughness: 0.45 }));
      shaft.material = withVision(shaft.material); head.material = withVision(head.material);
      shaft.position.y = 0.2; head.position.y = 0.65; tool.rotation.z = Math.PI / 2;
      tool.add(shaft, head); hand.add(tool);
      group.userData.toolMaterials = [shaft.material, head.material];
    }
    const mixer = new THREE.AnimationMixer(root), actions = {};
    for (const [state, name] of Object.entries(clips)) {
      const clip = THREE.AnimationClip.findByName(gltf.animations, name);
      if (!clip) throw new Error(`Character animation is missing: ${name}`);
      actions[state] = mixer.clipAction(clip);
    }
    group.add(root);
    group.remove(group.userData.placeholder);
    delete group.userData.placeholder;
    delete group.userData.limbs;
    delete group.userData.cape;
    group.userData.rig = { root, mixer, actions, state: 'idle' };
    actions.idle.play();
  }).catch(error => {
    if (reported.has(kind)) return;
    reported.add(kind); console.error(`Character artwork failed (${kind}):`, error);
    onError(`The ${kind} character artwork could not load. A simple stand-in is shown; reload to retry.`);
  });
}

export function animateCharacter(group, dt, moving, entity) {
  if (group.userData.creature) { animateCreature(group, dt, moving, entity); return; }
  const rig = group.userData.rig;
  if (!rig) return;
  group.userData.castLeft = Math.max(0, (group.userData.castLeft || 0) - dt);
  group.userData.attackLeft = Math.max(0, (group.userData.attackLeft || 0) - dt);
  const state = group.userData.castLeft > 0 ? 'cast' : group.userData.attackLeft > 0 ? 'attack' : moving ? 'walk' : ['gather', 'construct'].includes(entity?.order?.action) ? 'work' :
    entity?.order?.action === 'attack' ? 'attack' : 'idle';
  if (state !== rig.state) {
    const next = rig.actions[state], previous = rig.actions[rig.state];
    if (next !== previous) { next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play(); previous.crossFadeTo(next, 0.22, true); }
    rig.state = state;
  }
  rig.mixer.update(dt);
}

export function releaseCharacter(group) {
  group.userData.disposed = true;
  const rig = group.userData.rig;
  if (rig) { rig.mixer.stopAllAction(); rig.mixer.uncacheRoot(rig.root); }
  for (const material of group.userData.toolMaterials || []) material.dispose();
}
