import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { animateCreature, attachCreature, creatureKind } from '../client/creatures.js';

const players = [{ id: 8, team: 0, controller: 'human' }, { id: 13, team: 0, controller: 'ai' }];
const unit = (kind, owner = 13) => ({ type: 'unit', kind, owner });

describe('computer creature artwork', () => {
  it('uses the owner controller rather than player position or team', () => {
    for (const kind of ['worker', 'ranger', 'mender']) expect(creatureKind(unit(kind), players)).toBe('goblin');
    for (const kind of ['guard', 'hero']) expect(creatureKind(unit(kind), players)).toBe('orc');
    expect(creatureKind(unit('worker', 8), players)).toBeNull();
    expect(creatureKind(unit('worker', -1), players)).toBeNull();
    expect(creatureKind(unit('ram'), players)).toBeNull();
    expect(creatureKind({ ...unit('worker'), type: 'building' }, players)).toBeNull();
    expect(creatureKind(unit('worker'), [])).toBeNull();
    expect(creatureKind(unit('ranger', 8), [{ ...players[0], race: 'elf' }])).toBe('elf');
    expect(creatureKind(unit('ram', 8), [{ ...players[0], race: 'elf' }])).toBeNull();
    expect(creatureKind(unit('campguard', -1), players)).toBe('bandit');
  });

  it('creates distinct articulated creatures with fog-ready, shared resources and animated limbs', () => {
    const vision = vi.fn(material => material);
    const create = (kind, species) => {
      const group = new THREE.Group();
      group.userData.placeholder = new THREE.Group(); group.add(group.userData.placeholder);
      attachCreature(group, unit(kind), species, '#abc123', vision);
      return group;
    };
    const goblin = create('worker', 'goblin'), another = create('worker', 'goblin');
    const orc = create('guard', 'orc');
    const elf = create('ranger', 'elf');
    const bandit = create('campguard', 'bandit');
    expect(goblin.userData.creature.root.name).toBe('goblin');
    expect(orc.userData.creature.root.name).toBe('orc');
    expect(elf.userData.creature.root.name).toBe('elf');
    expect(bandit.userData.creature.root.name).toBe('bandit');
    expect(new THREE.Box3().setFromObject(orc).getSize(new THREE.Vector3()).y)
      .toBeGreaterThan(new THREE.Box3().setFromObject(goblin).getSize(new THREE.Vector3()).y);
    const first = [], second = [];
    goblin.traverse(node => { if (node.isMesh) first.push(node); });
    another.traverse(node => { if (node.isMesh) second.push(node); });
    expect(first[0].geometry).toBe(second[0].geometry);
    expect(first[0].material).toBe(second[0].material);
    expect(vision).toHaveBeenCalled();
    animateCreature(goblin, 0.1, true, unit('worker'));
    expect(goblin.userData.creature.legs[0].rotation.x).not.toBe(0);
    animateCreature(goblin, 0.1, false, { ...unit('worker'), order: { action: 'gather' } });
    expect(goblin.userData.creature.legs[0].rotation.x).toBe(0);
    expect(goblin.userData.creature.arms[1].rotation.x).not.toBe(0);
    animateCreature(elf, 0.1, true, unit('ranger'));
    expect(elf.userData.creature.legs[0].rotation.x).not.toBe(0);
  });
});
