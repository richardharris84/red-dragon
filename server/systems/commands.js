// Validates and applies player commands. Computer opponents use the same entry point.
import { SIZE, BUILDINGS, UNITS, HEROES, HERO_COMBOS, ITEMS, distance } from '../../shared/content.js';
import { clearPlacement } from '../../shared/placement.js';
import { causewayPhase } from '../../shared/islands.js';
import { hurt } from './combat.js';
import { visible } from './vision.js';
import { alive, enemy, owned, ownerEntities, pay, resetOrder, spawnBuilding, stats, supply, traders, worldLand } from './world.js';

const fail = message => ({ ok: false, error: message });
const success = { ok: true };

export function placement(s, kind, point) {
  return clearPlacement(kind, point, s.entities.filter(alive), s.map, traders(s), s.tick);
}

export function applyCommand(s, playerId, c) {
  const player = s.players[playerId];
  if (!player || player.eliminated || s.winner !== null) return fail('This player cannot issue commands.');
  if (c.point && (!Number.isFinite(c.point.x) || !Number.isFinite(c.point.z) ||
      c.point.x < 0 || c.point.z < 0 || c.point.x > (s.map?.width || SIZE) || c.point.z > (s.map?.height || SIZE)))
    return fail('The target is outside the battlefield.');
  if (['move', 'attackMove', 'attack', 'gather', 'pickup', 'construct', 'stop', 'build'].includes(c.action)) {
    const units = [...new Set(c.ids)].map(id => owned(s, playerId, id));
    if (units.some(e => !e || e.type !== 'unit')) return fail('Select your own living units.');
    if (c.action === 'stop') { units.forEach(e => resetOrder(e, null)); return success; }
    if (c.action === 'build') {
      const worker = units.find(e => e.kind === 'worker');
      if (!worker) return fail('A worker must construct this building.');
      if (!visible(s, playerId, { ...c.point, team: -1 })) return fail('Explore the construction site first.');
      if (s.map?.bridges && !causewayPhase(s.tick).open && !worldLand(s, c.point.x, c.point.z)) {
        const cycle = 900 + 600, remaining = Math.max(1, Math.ceil((cycle - (s.tick % cycle)) / 20));
        return fail(`The causeway is closed. It reopens in ${remaining}s.`);
      }
      if (!placement(s, c.kind, c.point)) return fail('Cannot build here: the entire footprint needs dry ground clear of units, resources, buildings and traders.');
      if (!pay(player, BUILDINGS[c.kind])) return fail('Not enough gold or lumber.');
      const building = spawnBuilding(s, playerId, c.kind, c.point, false);
      resetOrder(worker, { action: 'construct', target: building.id });
      return success;
    }
    if (c.action === 'move' || c.action === 'attackMove') {
      if (!worldLand(s, c.point.x, c.point.z)) return fail('Ground units cannot cross deep water.');
      const width = s.map?.width || SIZE, height = s.map?.height || SIZE;
      units.forEach((e, i) => resetOrder(e, { action: c.action, point: { x: Math.max(1, Math.min(width - 1, c.point.x + (i % 3 - 1) * 1.2)), z: Math.max(1, Math.min(height - 1, c.point.z + Math.floor(i / 3) * 1.2)) } }));
      return success;
    }
    if (c.action === 'pickup') {
      const item = s.items.find(item => item.id === c.target);
      const hero = units.find(e => e.kind === 'hero');
      if (!item || !hero || !visible(s, playerId, { ...item, team: -1 })) return fail('Select a hero and a visible item.');
      resetOrder(hero, { action: 'pickup', target: item.id }); return success;
    }
    const target = s.entities.find(e => e.id === c.target && alive(e));
    if (!target || !visible(s, playerId, target)) return fail('Target is not visible.');
    if (c.action === 'construct' && (target.owner !== playerId || target.type !== 'building' || !target.construction || units.some(e => e.kind !== 'worker')))
      return fail('Select workers and your own unfinished building.');
    if (c.action === 'gather' && (target.type !== 'resource' || units.some(e => e.kind !== 'worker'))) return fail('Only workers can gather resources.');
    if (c.action === 'attack' && !enemy(units[0], target)) return fail('You cannot attack this target.');
    units.forEach(e => resetOrder(e, { action: c.action, target: target.id, ...(c.action === 'gather' ? { resource: target.kind } : {}) })); return success;
  }
  if (c.action === 'rally') {
    const building = owned(s, playerId, c.building);
    if (!building || building.type !== 'building' || building.construction || !BUILDINGS[building.kind].trains.length)
      return fail('Select your completed production building.');
    if (!worldLand(s, c.point.x, c.point.z)) return fail('Ground units cannot cross deep water.');
    building.rally = { ...c.point };
    return success;
  }
  if (c.action === 'train' || c.action === 'upgrade') {
    const building = owned(s, playerId, c.building);
    if (!building || building.type !== 'building' || building.construction) return fail('Select a completed building.');
    if (building.queue.length >= 5) return fail('Production queue is full.');
    if (c.action === 'upgrade') {
      if (building.kind !== 'keep' || player.upgrade >= 3 || building.queue.some(q => q.kind === 'upgrade')) return fail('Upgrade unavailable.');
      if (!pay(player, { gold: 150 * (player.upgrade + 1), lumber: 80 })) return fail('Not enough gold or lumber.');
      building.queue.push({ kind: 'upgrade', remaining: 20, time: 20 }); return success;
    }
    if (!BUILDINGS[building.kind].trains.includes(c.kind)) return fail('This building cannot train that unit.');
    if (c.kind === 'hero' && (ownerEntities(s, playerId).some(e => e.kind === 'hero') || ownerEntities(s, playerId).some(e => e.queue?.some(q => q.kind === 'hero')))) return fail('Your hero is already alive or reviving.');
    const { used, cap } = supply(s, playerId), def = UNITS[c.kind];
    if (used + def.supply > cap) return fail('Not enough supply. Build a House.');
    if (!pay(player, def)) return fail('Not enough gold or lumber.');
    building.queue.push({ kind: c.kind, remaining: def.time, time: def.time }); return success;
  }
  return heroCommand(s, playerId, c);
}

function heroCommand(s, playerId, c) {
  const player = s.players[playerId];
  const hero = owned(s, playerId, c.hero);
  if (!hero || hero.kind !== 'hero') return fail('Select your living hero.');
  if (c.action === 'learn') {
    const limit = c.skill === 3 ? 1 : 3;
    if (!hero.points || hero.skills[c.skill] >= limit || (c.skill === 3 && hero.level < 6) ||
      (c.skill !== 3 && hero.skills[c.skill] >= Math.ceil(hero.level / 2))) return fail('This skill cannot be learned at the current level.');
    const before = stats(s, hero).hp;
    hero.skills[c.skill]++; hero.points--;
    hero.hp += stats(s, hero).hp - before; return success;
  }
  if (c.action === 'cast') {
    const def = HEROES[hero.archetype].abilities[c.skill], rank = hero.skills[c.skill];
    if (def.passive || !rank) return fail('Learn an active ability first.');
    if (hero.cds[c.skill] > 0 || hero.mana < def.mana) return fail('Ability is cooling down or needs more mana.');
    if (distance(hero, c.point) > def.range || !visible(s, playerId, { ...c.point, team: -1 })) return fail('Ability target must be visible and in range.');
    hero.mana -= def.mana; hero.cds[c.skill] = def.cooldown;
    const healing = ['heal', 'renew'].includes(def.effect);
    const radius = ['storm', 'renew'].includes(def.effect) ? 7 : 4.5;
    if (def.effect !== 'taunt') s.effects.push({ ...c.point,
      kind: def.combo === 'cinder' ? 'cinder' : healing ? 'heal' : 'fire',
      radius, ttl: def.combo === 'cinder' ? 3 : 0.8,
    });
    if (def.effect === 'taunt') {
      const cinder = s.effects.find(effect => effect.kind === 'cinder' &&
        distance(effect, c.point) <= effect.radius && effect.ttl > 0);
      if (cinder) {
        for (const target of s.entities.filter(alive)) {
          if (!enemy(hero, target) || distance(target, cinder) > cinder.radius + target.radius) continue;
          target.moltenTauntOwnerId = hero.id;
          target.moltenTauntUntilTick = s.tick + HERO_COMBOS.moltenRetaliation.tauntDuration * 20;
          if (target.type === 'unit') target.order = { action: 'attack', target: hero.id };
        }
      }
      return success;
    }
    for (const target of s.entities.filter(alive)) {
      if (distance(target, c.point) > radius + target.radius || !['unit', 'building'].includes(target.type)) continue;
      if (healing && target.team === hero.team) target.hp = Math.min(stats(s, target).hp, target.hp + (def.effect === 'renew' ? 350 : 90 + rank * 55));
      else if (!healing && enemy(hero, target) && visible(s, playerId, target)) {
        if (def.combo === 'drench') target.drenchedUntilTick = s.tick + HERO_COMBOS.steamBurst.drenchedDuration * 20;
        hurt(s, target, (def.effect === 'storm' ? 280 : 45 + rank * 40), hero);
        if (def.effect === 'slow') target.slow = 5;
        if (def.combo === 'ignite' && target.drenchedUntilTick > s.tick) {
          target.slow = HERO_COMBOS.steamBurst.slowDuration;
          hurt(s, target, HERO_COMBOS.steamBurst.damage, hero);
          s.effects.push({ ...target, kind: 'steam', radius: 2.5, ttl: 0.8 });
        }
      }
    }
    return success;
  }
  if (c.action === 'buy') {
    if (!traders(s).some(trader => distance(hero, trader) <= 9)) return fail('Move your hero near the neutral trader.');
    if (hero.inventory.length >= 6) return fail('Inventory is full.');
    if (player.gold < ITEMS[c.item].gold) return fail('Not enough gold.');
    player.gold -= ITEMS[c.item].gold; hero.inventory.push(c.item); return success;
  }
  const item = hero.inventory[c.slot];
  if (!item) return fail('Inventory slot is empty.');
  if (c.action === 'use') {
    const def = ITEMS[item];
    if (!def.effect) return fail('Equipment works passively. Use Drop to remove it.');
    if (def.effect === 'heal') hero.hp = Math.min(stats(s, hero).hp, hero.hp + def.value);
    if (def.effect === 'mana') hero.mana = Math.min(stats(s, hero).mana, hero.mana + def.value);
    hero.inventory.splice(c.slot, 1); return success;
  }
  if (c.action === 'drop') {
    hero.inventory.splice(c.slot, 1);
    s.items.push({ id: s.nextId++, kind: item, x: hero.x + 1, z: hero.z });
    hero.hp = Math.min(hero.hp, stats(s, hero).hp); return success;
  }
  return fail('Unknown command.');
}
