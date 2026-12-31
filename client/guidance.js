import { BUILDINGS, UNITS, HEROES, ITEMS, TRADER, distance } from '../shared/content.js';

const STORAGE = 'red-dragon-guide-v1';
const WALKTHROUGH_STORAGE = 'red-dragon-getting-started-v1';
const immediate = new Set(['move', 'construct', 'attack', 'attackMove', 'stop', 'learn', 'cast', 'buy', 'use', 'drop']);
const completed = new Set(['gold', 'lumber', 'build', 'train', 'upgrade', 'pickup']);
export const TOPICS = ['select', 'camera', 'gold', 'lumber', 'move', 'build', 'construct', 'train', 'attack', 'attackMove', 'stop', 'upgrade', 'learn', 'cast', 'pickup', 'buy', 'use', 'drop'];
export const WALKTHROUGH_TASKS = [
  { id: 'gold', title: 'Collect 1000 Gold', target: 1000, key: 'walkthroughGold', instruction: 'Select Peasants and right-click a gold deposit, or use Command and tap on touch. Gold counts when delivered to your Hearthhold.' },
  { id: 'lumber', title: 'Collect 500 Lumber', target: 500, key: 'walkthroughLumber', instruction: 'Select Peasants and right-click a timber grove, or use Command and tap on touch. Lumber counts when delivered.' },
  { id: 'peasants', title: 'Create 3 Peasants', target: 3, key: 'walkthroughPeasant', instruction: 'Select your Hearthhold and train three Peasants.' },
  { id: 'armory', title: 'Build an Armory', target: 1, key: 'walkthroughArmory', instruction: 'Select a Peasant, choose Build and Armory, then place it on clear explored ground. Wait for construction to finish.' },
  { id: 'house', title: 'Build a House', target: 1, key: 'walkthroughHouse', instruction: 'Select a Peasant, choose Build and House, then place it on clear explored ground. Wait for construction to finish.' },
  { id: 'army', title: 'Add 2 units to your Army', target: 2, key: 'walkthroughArmy', instruction: 'Select a completed Armory and train two combat units. A House provides more supply.' },
];
const walkthroughValues = values => Object.fromEntries(WALKTHROUGH_TASKS.map(task => [task.key, values[task.key] ?? 0]));
const validWalkthroughValues = values => values && typeof values === 'object' && !Array.isArray(values) &&
  Object.entries(values).every(([key, value]) => WALKTHROUGH_TASKS.some(task => task.key === key) && Number.isFinite(value) && value >= 0);

export class Guidance {
  constructor(onError) {
    this.onError = onError;
    this.done = new Set();
    this.hidden = false;
    this.elapsed = 0;
    this.next = 10;
    this.pending = new Map();
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null');
      if (saved !== null) {
        if (!Array.isArray(saved.done) || saved.done.some(key => !TOPICS.includes(key)) || typeof saved.hidden !== 'boolean')
          throw new Error('Invalid guide progress.');
        if (saved.baseline !== undefined) {
          if (typeof saved.baseline?.room !== 'string' || !saved.baseline.values || typeof saved.baseline.values !== 'object' || Array.isArray(saved.baseline.values) ||
            Object.entries(saved.baseline.values).some(([key, count]) => !completed.has(key) || !Number.isSafeInteger(count) || count < 0))
            throw new Error('Invalid guide reset baseline.');
          this.baseline = saved.baseline;
        }
        this.done = new Set(saved.done); this.hidden = saved.hidden;
      }
    } catch { onError('Your beginner guide progress could not be read. Progress starts fresh in this visit.'); }
    this.walkthroughTotals = walkthroughValues({});
    try {
      const saved = JSON.parse(localStorage.getItem(WALKTHROUGH_STORAGE) || 'null');
      if (saved !== null) {
        if (!validWalkthroughValues(saved.totals) ||
          (saved.baseline !== undefined && (typeof saved.baseline?.room !== 'string' || !validWalkthroughValues(saved.baseline.values))))
          throw new Error('Invalid Getting Started progress.');
        this.walkthroughTotals = walkthroughValues(saved.totals);
        this.walkthroughBaseline = saved.baseline;
      }
    } catch { onError('Your Getting Started progress could not be read. Progress starts fresh in this visit.'); }
  }
  save() {
    try { localStorage.setItem(STORAGE, JSON.stringify({ done: [...this.done], hidden: this.hidden, baseline: this.baseline })); }
    catch {
      if (!this.storageFailed) this.onError('Beginner guide progress could not be remembered. You can still play.');
      this.storageFailed = true;
    }
  }
  mark(key) {
    if (!TOPICS.includes(key) || this.done.has(key)) return;
    this.done.add(key);
    if (this.current === key) this.current = null;
    this.save();
  }
  sent(seq, action) {
    if (immediate.has(action)) this.pending.set(seq, action);
  }
  ack(seq, ok) {
    const action = this.pending.get(seq);
    this.pending.delete(seq);
    if (action && ok === true) this.mark(action);
  }
  observe(view, room) {
    const values = view.players[view.you].milestones || {};
    this.latest = { room, values };
    if (view.players[view.you].walkthroughVersion === 1) this.observeWalkthrough(values, room);
    for (const key of completed) {
      const before = this.baseline?.room === room ? this.baseline.values[key] || 0 : 0;
      if (values[key] > before) this.mark(key);
    }
  }
  disconnect() { this.pending.clear(); this.current = null; }
  reset() {
    this.baseline = this.latest ? { room: this.latest.room, values: Object.fromEntries([...completed].map(key => [key, this.latest.values[key] || 0])) } : undefined;
    this.done.clear(); this.hidden = false; this.current = null; this.pending.clear();
    this.elapsed = 0; this.next = 10; this.cursor = -1; this.save();
  }
  hide(value = true) { this.hidden = value; this.dismiss(); this.save(); }
  dismiss() { this.current = null; this.next = this.elapsed + 30; }
  saveWalkthrough() {
    try {
      localStorage.setItem(WALKTHROUGH_STORAGE, JSON.stringify({
        totals: this.walkthroughTotals,
        baseline: this.walkthroughBaseline,
      }));
    } catch {
      if (!this.walkthroughStorageFailed) this.onError('Getting Started progress could not be remembered. You can still play.');
      this.walkthroughStorageFailed = true;
    }
  }
  observeWalkthrough(values, room) {
    const current = walkthroughValues(values);
    if (!validWalkthroughValues(current)) {
      if (!this.walkthroughInvalid) this.onError('Getting Started progress could not be read from the server.');
      this.walkthroughInvalid = true;
      return;
    }
    this.walkthroughInvalid = false;
    const previous = this.walkthroughBaseline?.room === room ? this.walkthroughBaseline.values : walkthroughValues({});
    let changed = this.walkthroughBaseline?.room !== room;
    for (const task of WALKTHROUGH_TASKS) {
      const before = previous[task.key] || 0;
      if (current[task.key] > before) {
        this.walkthroughTotals[task.key] = Math.min(task.target, this.walkthroughTotals[task.key] + current[task.key] - before);
        changed = true;
      }
      current[task.key] = Math.max(before, current[task.key]);
    }
    this.walkthroughBaseline = { room, values: current };
    if (changed) this.saveWalkthrough();
  }
  resetWalkthrough() {
    this.walkthroughBaseline = this.latest ? { room: this.latest.room, values: walkthroughValues(this.latest.values) } : undefined;
    this.walkthroughTotals = walkthroughValues({});
    this.saveWalkthrough();
  }
  walkthroughProgress() {
    return WALKTHROUGH_TASKS.map(task => {
      const value = this.walkthroughTotals[task.key];
      return { ...task, value: Math.floor(value), done: value >= task.target };
    });
  }
  advance(seconds, active, available) {
    if (!active || this.hidden || this.done.size === TOPICS.length) return null;
    this.elapsed += seconds;
    if (!available.includes(this.current) || this.done.has(this.current) || this.elapsed >= this.until) this.current = null;
    if (!this.current && this.elapsed >= this.next) {
      const choices = available.filter(key => !this.done.has(key));
      this.current = choices.find(key => TOPICS.indexOf(key) > (this.cursor ?? -1)) || choices[0] || null;
      if (this.current) {
        this.cursor = TOPICS.indexOf(this.current);
        this.next = this.elapsed + 30; this.until = this.elapsed + 12;
      }
    }
    return this.current;
  }
}

export function availableTips(view) {
  if (!view) return [];
  const player = view.players[view.you];
  const own = view.entities.filter(e => e.owner === view.you && !e.remembered);
  const units = own.filter(e => e.type === 'unit');
  const worker = units.some(e => e.kind === 'worker');
  const hero = units.find(e => e.kind === 'hero');
  const buildings = own.filter(e => e.type === 'building' && !e.construction);
  const afford = def => player.gold >= def.gold && player.lumber >= (def.lumber || 0);
  const foes = view.entities.filter(e => !e.remembered && ['unit', 'building'].includes(e.type) && e.team !== player.team);
  return TOPICS.filter(key => {
    switch (key) {
      case 'select': return own.length > 0;
      case 'camera': return true;
      case 'gold': case 'lumber': return worker && view.entities.some(e => e.kind === key && e.amount > 0 && !e.remembered);
      case 'move': case 'attackMove': return units.length > 0;
      case 'stop': return units.some(e => e.order);
      case 'build': return worker && Object.values(BUILDINGS).some(afford);
      case 'construct': return worker && own.some(e => e.type === 'building' && e.construction > 0);
      case 'train': return buildings.some(e => e.queue.length < 5 && BUILDINGS[e.kind].trains.some(kind => kind !== 'hero' && afford(UNITS[kind]) && player.supply.cap - player.supply.used >= UNITS[kind].supply));
      case 'attack': return units.some(e => e.kind !== 'worker') && foes.length > 0;
      case 'upgrade': return buildings.some(e => e.kind === 'keep' && e.queue.length < 5 && !e.queue.some(q => q.kind === 'upgrade')) && player.upgrade < 3 && afford({ gold: 150 * (player.upgrade + 1), lumber: 80 });
      case 'learn': return hero?.points > 0 && hero.skills.some((rank, i) => i === 3 ? hero.level >= 6 && rank < 1 : rank < Math.min(3, Math.ceil(hero.level / 2)));
      case 'cast': return Boolean(hero && HEROES[hero.archetype].abilities.some((ability, i) => !ability.passive && hero.skills[i] &&
        !hero.cds[i] && hero.mana >= ability.mana && (['heal', 'renew'].includes(ability.effect) || foes.some(e => distance(e, hero) <= ability.range))));
      case 'pickup': return hero && hero.inventory.length < 6 && view.items.length > 0;
      case 'buy': return hero && hero.inventory.length < 6 && (view.traders || [TRADER]).some(trader => distance(hero, trader) <= 9) && Object.values(ITEMS).some(afford);
      case 'use': return hero?.inventory.some(item => ITEMS[item].effect);
      case 'drop': return hero?.inventory.length > 0;
      default: return false;
    }
  });
}

export function tipText(key, touch) {
  const order = touch ? 'use Command, then tap' : 'right-click';
  return {
    select: 'Select one of your workers or your hero to see available orders.',
    camera: touch ? 'Drag the battlefield to pan; pinch to zoom. Map opens the minimap.' : 'Move your mouse to the window edge to pan; scroll to zoom. The minimap jumps to a location.',
    gold: `Select workers and ${order} a gold deposit. They carry gold back to your Hearthhold.`,
    lumber: `Select workers and ${order} a timber grove. Lumber pays for buildings and armies.`,
    move: `Select your units and ${order} clear ground to move them.`,
    build: 'Select a worker, choose Build and a building, then choose clear explored land. Stay at the site until construction finishes.',
    construct: `To resume an unfinished building, select a worker and ${order} the construction site.`,
    train: 'Select a completed Hearthhold or Armory and train a unit. Keep enough supply free; a House increases capacity.',
    attack: `Select your army and ${order} a visible enemy to focus its attacks. Build up before challenging dragons.`,
    attackMove: 'Select your army, choose Attack move in Orders, then choose a destination. Units fight enemies along the way.',
    stop: 'Select units and choose Stop in Orders to cancel their current orders.',
    upgrade: 'Select your Hearthhold and choose Army weapons. The upgrade strengthens your army when research finishes.',
    learn: 'Select your hero and choose a + skill button to spend a skill point.',
    cast: 'Select your hero, choose a learned active skill in Orders, then choose a nearby valid target.',
    pickup: `Select your hero and ${order} visible loot. Your hero must reach it and have inventory space.`,
    buy: 'Your hero is near the central trader. Select the hero and buy an item from Orders.',
    use: 'Select your hero and tap or click a consumable in the inventory to use it.',
    drop: touch ? 'Open Items, select an inventory slot, then choose Drop selected item.' : 'Select your hero and Shift-click an inventory item to drop it.',
  }[key];
}
