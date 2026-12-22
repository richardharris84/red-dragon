import { describe, expect, it } from 'vitest';
import { createGame, applyCommand, stepGame, snapshot, stats, placement, updateVision, spawnUnit, spawnBuilding } from '../server/simulation.js';
import { STARTS, cellIndex, distance } from '../shared/content.js';
import { findPath, blockedCells } from '../server/navigation.js';

const slots = (mode = 'ffa', ai = false) => [0, 1, 2].map(i => ({ name: `Player ${i}`, controller: ai ? 'ai' : 'human', hero: ['warden', 'mage', 'tide'][i], team: mode === 'teams' ? (i ? 1 : 0) : i }));
const own = (s, kind, owner = 0) => s.entities.find(e => e.owner === owner && e.kind === kind);
function run(s, ticks) { for (let i = 0; i < ticks; i++) stepGame(s); }

describe('authoritative RTS', () => {
  it('rejects another slot, insufficient funds, unseen placement and impassable terrain', () => {
    const s = createGame(slots()), worker = own(s, 'worker');
    expect(applyCommand(s, 1, { action: 'move', ids: [worker.id], point: { x: 48, z: 30 } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'build', ids: [worker.id], kind: 'tower', point: STARTS[2] }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'move', ids: [worker.id], point: { x: 0, z: 0 } }).ok).toBe(false);
    s.players[0].gold = 0;
    expect(applyCommand(s, 0, { action: 'train', building: own(s, 'keep').id, kind: 'worker' }).ok).toBe(false);
    expect(placement(s, 'tower', STARTS[0])).toBe(false);
    expect(placement(s, 'tower', { x: worker.x, z: worker.z })).toBe(false);
  });
  it('gathers and drops off resources, constructs and completes production', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), mine = s.entities.find(e => e.kind === 'gold');
    const before = s.players[0].gold;
    expect(applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: mine.id }).ok).toBe(true);
    run(s, 700);
    expect(s.players[0].gold).toBeGreaterThan(before);
    expect(applyCommand(s, 0, { action: 'build', ids: [worker.id], kind: 'barracks', point: { x: 48, z: 24 } }).ok).toBe(true);
    const site = own(s, 'barracks');
    applyCommand(s, 0, { action: 'stop', ids: [worker.id] });
    expect(applyCommand(s, 0, { action: 'construct', ids: [worker.id], target: site.id }).ok).toBe(true);
    run(s, 600);
    const barracks = own(s, 'barracks');
    expect(barracks.construction).toBe(0);
    expect(applyCommand(s, 0, { action: 'train', building: barracks.id, kind: 'ranger' }).ok).toBe(true);
    run(s, 260);
    expect(own(s, 'ranger')).toBeDefined();
    expect(s.players[0].milestones).toMatchObject({ build: 1, train: 1 });
    expect(s.players[0].milestones.gold).toBeGreaterThan(0);
    expect(snapshot(s, 0).players[1].milestones).toBeUndefined();
  });
  it('reserves supply for queued troops and prevents duplicate heroes', () => {
    const s = createGame(slots()), keep = own(s, 'keep');
    expect(applyCommand(s, 0, { action: 'train', building: own(s, 'sanctuary').id, kind: 'hero' }).ok).toBe(false);
    s.players[0].gold = 10000;
    s.entities = s.entities.filter(e => e.kind !== 'lodge');
    for (let i = 0; i < 3; i++) expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(false);
  });
  it('does not disclose hidden live enemies, resources, orders, gold or items', () => {
    const s = createGame(slots());
    s.items.push({ id: s.nextId++, kind: 'edge', x: STARTS[1].x, z: STARTS[1].z });
    const view = snapshot(s, 0);
    expect(view.entities.some(e => e.owner === 1)).toBe(false);
    expect(view.players[1].gold).toBeUndefined();
    expect(view.items).toHaveLength(0);
    const hero = own(s, 'hero');
    hero.x = 18; hero.z = 72;
    updateVision(s);
    expect(snapshot(s, 0).entities.some(e => e.owner === 1)).toBe(true);
    hero.x = 48; hero.z = 20;
    const remembered = snapshot(s, 0).entities.find(e => e.owner === 1 && e.type === 'building');
    expect(remembered.remembered).toBe(true);
    const keep = own(s, 'keep', 1); keep.hp -= 100;
    expect(snapshot(s, 0).entities.find(e => e.id === keep.id).hp).toBe(remembered.hp);
  });
  it('shares team vision but not private economy or inventory', () => {
    const s = createGame(slots('teams')), view = snapshot(s, 1);
    expect(view.entities.some(e => e.owner === 2)).toBe(true);
    expect(view.players[2].gold).toBeUndefined();
    expect(view.entities.find(e => e.kind === 'hero' && e.owner === 2).inventory).toBeUndefined();
    expect(view.fog[cellIndex(STARTS[2].x, STARTS[2].z)]).toBe(2);
  });
  it('validates skill learning, range, mana and cooldown and persists a hero kit', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    expect(applyCommand(s, 0, { action: 'learn', hero: hero.id, skill: 3 }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'learn', hero: hero.id, skill: 0 }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: 80, z: 80 } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: hero.x, z: hero.z } }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: hero.x, z: hero.z } }).ok).toBe(false);
    expect(hero.mana).toBe(115);
    expect(JSON.parse(JSON.stringify(s)).entities.find(e => e.id === hero.id).cds[0]).toBe(8);
  });
  it('atomically picks up and drops equipment and checks trader distance', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    expect(applyCommand(s, 0, { action: 'buy', hero: hero.id, item: 'edge' }).ok).toBe(false);
    const item = { id: s.nextId++, kind: 'edge', x: hero.x, z: hero.z };
    s.items.push(item);
    const before = stats(s, hero).damage;
    expect(applyCommand(s, 0, { action: 'pickup', ids: [hero.id], target: item.id }).ok).toBe(true);
    run(s, 1);
    expect(hero.inventory).toEqual(['edge']);
    expect(s.players[0].milestones.pickup).toBe(1);
    expect(s.items).toHaveLength(0);
    expect(stats(s, hero).damage).toBe(before + 9);
    expect(applyCommand(s, 0, { action: 'pickup', ids: [hero.id], target: item.id }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'drop', hero: hero.id, slot: 0 }).ok).toBe(true);
    expect(hero.inventory).toEqual([]);
    expect(s.items).toHaveLength(1);
  });
  it('awards only gold and lumber for dragon kills, and finishes when a team loses its structures', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    hero.skills[0] = 3;
    const dragon = s.entities.find(e => e.kind === 'dragon');
    hero.x = dragon.x + 3; hero.z = dragon.z; dragon.hp = 1;
    const gold = s.players[0].gold, lumber = s.players[0].lumber;
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: dragon.x, z: dragon.z } }).ok).toBe(true);
    expect(s.players[0].gold).toBe(gold + 240);
    expect(s.players[0].lumber).toBe(lumber + 96);
    expect(hero.xp).toBe(0);
    expect(s.items).toHaveLength(0);
    s.entities = s.entities.filter(e => !(e.owner > 0 && e.type === 'building'));
    run(s, 1);
    expect(s.winner).toBe(0);
    expect(s.players[1].eliminated).toBe(true);
  });
  it('finds reachable routes around occupied building cells', () => {
    const s = createGame(slots()), start = { x: 48, z: 22 }, end = { x: 48, z: 62 };
    const blocked = blockedCells(s), path = findPath(start, end, blocked);
    expect(path.length).toBeGreaterThan(0);
    expect(path.every(p => !blocked.has(cellIndex(p.x, p.z)))).toBe(true);
  });
  it('returns a leashed dragon fully home instead of reacquiring nearby bait', () => {
    const s = createGame(slots()), dragon = s.entities.find(e => e.kind === 'dragon'), keep = own(s, 'keep');
    s.entities = s.entities.filter(e => e.type === 'building' || e === dragon);
    keep.x = 49; keep.z = 49;
    dragon.x = 49; dragon.z = 55; dragon.hp = 600;
    stepGame(s);
    expect(dragon.returning).toBe(true);
    for (let i = 0; i < 250 && dragon.returning; i++) stepGame(s);
    expect(dragon.returning).toBe(false);
    expect(distance(dragon, dragon.home)).toBeLessThanOrEqual(1);
    expect(dragon.hp).toBeGreaterThan(600);
  });
  it('advances AI economy and fields an army without privileged resources', () => {
    const s = createGame(slots('ffa', true));
    run(s, 1200);
    expect(s.entities.some(e => e.kind === 'barracks' && e.owner === 0)).toBe(true);
    expect(s.entities.some(e => ['guard', 'ranger'].includes(e.kind) && e.owner === 0)).toBe(true);
    expect(s.players.every(p => p.gold >= 0 && p.lumber >= 0)).toBe(true);
    expect(own(s, 'hero').skills.some(rank => rank > 0)).toBe(true);
  });
  it.each([['easy', 100, false], ['normal', 60, true], [undefined, 60, true]])('preserves %s planning cadence and raid policy without an extra army cap', (difficulty, next, raids) => {
    const players = slots();
    players[0] = { ...players[0], controller: 'ai', difficulty };
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    for (let i = 0; i < 10; i++) spawnUnit(s, 0, 'guard', { x: 48, z: 20 + i * 0.1 });
    spawnBuilding(s, 0, 'lodge', { x: 39, z: 15 });
    spawnBuilding(s, 0, 'lodge', { x: 39, z: 22 });
    const barracks = spawnBuilding(s, 0, 'barracks', { x: 56, z: 15 });
    s.players[0].gold = 1000; s.players[0].lumber = 1000;
    s.tick = 19; stepGame(s);
    expect(s.ai[0].next).toBe(next);
    expect(barracks.queue).toHaveLength(1);
    const guards = s.entities.filter(e => e.owner === 0 && e.kind === 'guard');
    expect(guards.some(e => e.order?.action === 'attackMove')).toBe(raids);
    stepGame(s);
    expect(s.ai[0].next).toBe(next);
    if (difficulty === 'easy') {
      s.tick = 5998; s.ai[0].next = 5999; stepGame(s);
      expect(guards.every(e => !e.order)).toBe(true);
      s.ai[0].next = 6000; stepGame(s);
      expect(guards.some(e => e.order?.action === 'attackMove')).toBe(true);
    }
  });
  it('lets Easy defend during its grace period without waiting for its next strategic decision', () => {
    const players = slots(); players[0].controller = 'ai'; players[0].difficulty = 'easy';
    const s = createGame(players);
    s.ai[0].next = 100;
    spawnUnit(s, 1, 'guard', { x: 48, z: 28 });
    stepGame(s);
    expect(own(s, 'hero').order?.action).toBe('attackMove');
    expect(s.ai[0].next).toBe(100);
  });
  it('records lumber, completed research and construction only on actual progress and preserves evidence in saves', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep');
    expect(s.players[0].milestones).toBeUndefined();
    const tree = s.entities.find(e => e.owner < 0 && e.kind === 'lumber');
    worker.x = tree.x; worker.z = tree.z;
    applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: tree.id });
    stepGame(s);
    expect(s.players[0].milestones.lumber).toBe(1);
    keep.queue.push({ kind: 'upgrade', remaining: 0.05, time: 20 });
    stepGame(s);
    expect(s.players[0].milestones.upgrade).toBe(1);
    expect(JSON.parse(JSON.stringify(s)).players[0].milestones).toEqual(s.players[0].milestones);
  });
});
