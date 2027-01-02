// Computer opponent decisions. It acts only through applyCommand and what its team can see.
import { STEP, STARTS, BUILDINGS, UNITS, HEROES, distance } from '../../shared/content.js';
import { applyCommand, placement } from './commands.js';
import { visionGrid } from './vision.js';
import { alive, enemy, ownerEntities, playerStart, resetOrder, stats, supply, traders, worldCell } from './world.js';

export function aiTurn(s, player) {
  const state = s.ai[player.id];
  if (player.eliminated) return;
  const base = playerStart(s, player.id);
  const keep = s.entities.find(e => e.owner === player.id && e.kind === 'keep' && alive(e));
  const reserveRadius = Math.max(8, (keep?.radius || 0) + 3.5);
  const own = ownerEntities(s, player.id);
  const combatUnits = own.filter(e => e.type === 'unit' && e.kind !== 'worker');
  const reserveCount = Math.ceil(combatUnits.length * 0.2);
  const reserves = [...combatUnits].sort((a, b) => Number(Boolean(b.baseReserve)) - Number(Boolean(a.baseReserve)) ||
    distance(a, base) - distance(b, base) || a.id - b.id).slice(0, reserveCount);
  const reserveIds = new Set(reserves.map(e => e.id));
  for (const unit of combatUnits) unit.baseReserve = reserveIds.has(unit.id);
  for (const unit of reserves) {
    const defensiveOrder = unit.order?.action === 'attackMove' && distance(unit.order.point, base) < 22;
    if (!defensiveOrder && distance(unit, base) > reserveRadius) {
      if (unit.order?.action !== 'move' || distance(unit.order.point, base) > 1 || unit.order.stop !== reserveRadius)
        resetOrder(unit, { action: 'move', point: { ...base }, stop: reserveRadius });
    } else if (!defensiveOrder && unit.order) resetOrder(unit, null);
  }
  if (player.difficulty === 'easy' && !player.eliminated && s.tick < state.next) {
    const candidates = s.entities.filter(e => alive(e) && e.owner >= 0 && enemy({ team: player.team }, e) && distance(e, base) < 22);
    const seen = candidates.length ? visionGrid(s, player.id) : null;
    const threat = candidates.find(e => seen[worldCell(s, e.x, e.z)]);
    if (threat) {
      const defenders = own.filter(e => e.type === 'unit' && e.kind !== 'worker' &&
        !(e.order?.action === 'attackMove' && distance(e.order.point, threat) < 2));
      if (defenders.length) applyCommand(s, player.id, { action: 'attackMove', ids: defenders.map(e => e.id), point: { x: threat.x, z: threat.z } });
    }
  }
  if (s.tick < state.next) return;
  const previousCadence = player.difficulty === 'easy' ? 80 : 40;
  state.next = s.tick + previousCadence * 2;
  const units = own.filter(e => e.type === 'unit'), buildings = own.filter(e => e.type === 'building');
  const seen = visionGrid(s, player.id);
  assignWorkers(s, player, units, seen);
  constructBase(s, player, units, buildings, seen);
  trainArmy(s, player, state, units, buildings, previousCadence);
  const army = units.filter(e => e.kind !== 'worker');
  commandArmy(s, player, state, army, seen);
  commandHeroes(s, player, army, seen);
}

function assignWorkers(s, player, units, seen) {
  const resources = s.entities.filter(e => e.type === 'resource' && e.amount > 0 && seen[worldCell(s, e.x, e.z)]);
  units.filter(e => e.kind === 'worker').forEach((worker, i) => {
    if (worker.order?.action === 'construct' && s.entities.some(e => e.id === worker.order.target && e.construction > 0)) return;
    const kind = i % 3 === 0 ? 'lumber' : 'gold';
    const nodes = resources.filter(e => e.kind === kind).sort((a, b) => distance(worker, a) - distance(worker, b));
    if (nodes.length && (!worker.order || worker.order.action !== 'gather' || !s.entities.some(e => e.id === worker.order.target && e.amount > 0)))
      applyCommand(s, player.id, { action: 'gather', ids: [worker.id], target: nodes[0].id });
  });
}

function constructBase(s, player, units, buildings, seen) {
  const worker = units.find(e => e.kind === 'worker' && e.order?.action !== 'construct');
  const { used, cap } = supply(s, player.id);
  let build = null;
  if (!buildings.some(e => e.kind === 'barracks')) build = 'barracks';
  else if (cap - used < 5 && cap < 60 && !buildings.some(e => e.kind === 'lodge' && e.construction)) build = 'lodge';
  else if (!buildings.some(e => e.kind === 'sanctuary')) build = 'sanctuary';
  else if (!buildings.some(e => e.kind === 'tower') && s.tick > 2400) build = 'tower';
  if (worker && build && player.gold >= BUILDINGS[build].gold && player.lumber >= BUILDINGS[build].lumber) {
    const start = playerStart(s, player.id);
    let placed = false;
    for (let radius = 7; radius <= 18 && !placed; radius += 3)
      for (let j = 0; j < 12 && !placed; j++) {
        const point = { x: start.x + Math.cos(j * Math.PI / 6) * radius, z: start.z + Math.sin(j * Math.PI / 6) * radius };
        if (seen[worldCell(s, point.x, point.z)] && placement(s, build, point))
          placed = applyCommand(s, player.id, { action: 'build', ids: [worker.id], kind: build, point }).ok;
      }
  }
}

function trainArmy(s, player, state, units, buildings, previousCadence) {
  for (const building of buildings.filter(b => !b.construction && b.queue.length < 1)) {
    if (building.kind === 'keep' && units.filter(e => e.kind === 'worker').length < 7)
      applyCommand(s, player.id, { action: 'train', building: building.id, kind: 'worker' });
    if (building.kind === 'barracks' && s.tick >= (building.aiTrainAfter || 0)) {
      const roster = ['guard', 'ranger', 'guard', 'mender', 'ram'];
      const kind = roster[state.wave % roster.length];
      if (applyCommand(s, player.id, { action: 'train', building: building.id, kind }).ok) {
        state.wave++;
        // Double the old production interval, including its decision-tick rounding.
        building.aiTrainAfter = s.tick + Math.ceil(UNITS[kind].time / (previousCadence * STEP)) * previousCadence * 2;
      }
    }
    if (building.kind === 'sanctuary' && !units.some(e => e.kind === 'hero'))
      applyCommand(s, player.id, { action: 'train', building: building.id, kind: 'hero' });
    if (building.kind === 'keep' && units.length > 10)
      applyCommand(s, player.id, { action: 'upgrade', building: building.id });
  }
}

function commandArmy(s, player, state, army, seen) {
  const base = playerStart(s, player.id);
  const threats = s.entities.filter(e => alive(e) && seen[worldCell(s, e.x, e.z)] && enemy({ team: player.team }, e) && e.owner >= 0)
    .sort((a, b) => distance(a, base) - distance(b, base));
  const defense = threats.find(e => distance(e, base) < 22);
  const raidAllowed = player.difficulty !== 'easy' || s.tick >= 6000;
  const shrine = s.shrine?.active ? s.shrine : null;
  let goal = defense || (shrine && army.length >= 3 ? shrine : null) || (raidAllowed && army.length >= 7 ? threats[0] : null);
  if (!goal && raidAllowed && army.length >= 7) {
    const starts = (s.starts || STARTS).filter((_, i) => s.players[i].team !== player.team && !s.players[i].eliminated);
    goal = starts[state.scout % Math.max(1, starts.length)];
    if (goal && army.some(e => distance(e, goal) < 5)) state.scout++;
  }
  if (!goal && army.length >= 3) goal = s.entities.find(e => e.kind === 'prowler' && seen[worldCell(s, e.x, e.z)]);
  const dispatched = defense ? army : army.filter(e => !e.baseReserve);
  if (goal && dispatched.length) applyCommand(s, player.id, { action: 'attackMove', ids: dispatched.map(e => e.id), point: { x: goal.x, z: goal.z } });
}

function commandHeroes(s, player, army, seen) {
  for (const hero of army.filter(e => e.kind === 'hero')) {
    if (hero.points) {
      const skill = hero.level >= 6 && !hero.skills[3] ? 3 : [0, 1, 2].find(i => hero.skills[i] < Math.min(3, Math.ceil(hero.level / 2)));
      if (skill !== undefined) applyCommand(s, player.id, { action: 'learn', hero: hero.id, skill });
    }
    for (let slot = hero.inventory.length - 1; slot >= 0; slot--)
      if ((hero.inventory[slot] === 'salve' && hero.hp < stats(s, hero).hp * 0.65) || (hero.inventory[slot] === 'draught' && hero.mana < 50))
        applyCommand(s, player.id, { action: 'use', hero: hero.id, slot });
    const loot = s.items.find(item => seen[worldCell(s, item.x, item.z)] && distance(item, hero) < 7);
    if (!hero.baseReserve && loot && hero.inventory.length < 6) applyCommand(s, player.id, { action: 'pickup', ids: [hero.id], target: loot.id });
    if (traders(s).some(trader => distance(hero, trader) < 9) && hero.inventory.length < 6 && !hero.inventory.includes('salve'))
      applyCommand(s, player.id, { action: 'buy', hero: hero.id, item: 'salve' });
    const targets = s.entities.filter(e => alive(e) && enemy(hero, e) && seen[worldCell(s, e.x, e.z)]).sort((a, b) => distance(a, hero) - distance(b, hero));
    const injured = army.find(e => e.hp < stats(s, e).hp * 0.65 && distance(hero, e) < 10);
    for (let skill = 0; skill < 4; skill++) {
      const def = HEROES[hero.archetype].abilities[skill];
      const healing = ['heal', 'renew'].includes(def.effect);
      const target = healing ? injured : targets[0];
      if (target && !def.passive) applyCommand(s, player.id, { action: 'cast', hero: hero.id, skill, point: { x: target.x, z: target.z } });
    }
  }
}
