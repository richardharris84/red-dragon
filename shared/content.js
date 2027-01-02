export const VERSION = 2;
export const STEP = 0.05;
export const MAX_HUMANS = 4;
// Preserve the original lobby slot indices for saved rooms and reconnect keys.
export const HUMAN_LOBBY_SLOTS = 8;
export const SIZE = 96;
export const CELL = 2;
export const GRID = SIZE / CELL;
export const COLORS = [
  '#52d7ff', '#ffa448', '#be94ff', '#f26377', '#80dc63', '#ffe17b',
  '#53c6af', '#ed88d1', '#a8a8ff', '#f3a5a1', '#b6d84e', '#e5b7f4',
  '#5696e8', '#e17d3d', '#87e0d9', '#ec6fbd', '#8ba865', '#d2bd84',
  '#9f74d8', '#f47f55', '#5aba79', '#d4d1f6', '#d5a248', '#7db6ad',
];
export const STARTS = [{ x: 48, z: 13 }, { x: 18, z: 67 }, { x: 78, z: 67 }];
export const TRADER = { x: 48, z: 63 };
export const RESOURCE_RADII = { gold: 1.4, lumber: 0.8 };
export const BUILDINGS = {
  keep: { name: 'Hearthhold', gold: 320, lumber: 100, hp: 1700, radius: 6, time: 30, sight: 17, supply: 12, trains: ['worker'], description: 'Resource drop-off. Trains workers and researches army upgrades.' },
  lodge: { name: 'House', gold: 80, lumber: 40, hp: 550, radius: 2, time: 12, sight: 11, supply: 12, trains: [], description: 'Provides 12 supply, up to 60 total.' },
  barracks: { name: 'Armory', gold: 150, lumber: 70, hp: 950, radius: 5, time: 18, sight: 13, supply: 0, trains: ['guard', 'ranger', 'ram', 'mender'], description: 'Trains frontline, ranged, siege and support units.' },
  sanctuary: { name: 'Oath Sanctuary', gold: 160, lumber: 80, hp: 850, radius: 5, time: 20, sight: 13, supply: 0, trains: ['hero'], description: 'Revives your fallen hero.' },
  tower: { name: 'Beacon Tower', gold: 120, lumber: 70, hp: 900, armor: 6, radius: 1.5, time: 15, sight: 18, supply: 0, range: 14, damage: 25, cooldown: 1.2, trains: [], description: 'An armored stone defense that reveals and strikes nearby enemies.' },
};
export const UNITS = {
  worker: { name: 'Peasant', gold: 50, lumber: 0, hp: 110, speed: 5, range: 1.8, damage: 5, cooldown: 1.2, sight: 12, supply: 1, time: 6, radius: 0.55 },
  guard: { name: 'Ashguard', gold: 90, lumber: 10, hp: 340, speed: 4.5, range: 2, damage: 22, cooldown: 1.1, sight: 13, supply: 2, time: 9, radius: 0.7 },
  ranger: { name: 'Dawnshot', gold: 100, lumber: 30, hp: 200, speed: 4.8, range: 10, damage: 20, cooldown: 1.4, sight: 16, supply: 2, time: 11, radius: 0.6 },
  ram: { name: 'Stonebreaker Catapult', gold: 160, lumber: 70, hp: 620, armor: 4, speed: 3.2, range: 13, damage: 44, cooldown: 2.6, sight: 14, supply: 4, time: 17, radius: 0.95 },
  mender: { name: 'Tide Mender', gold: 110, lumber: 40, hp: 175, speed: 4.5, range: 8, damage: 10, cooldown: 1.6, sight: 14, supply: 2, time: 12, radius: 0.6 },
  hero: { name: 'Oathbound', gold: 180, lumber: 30, hp: 650, speed: 5.2, range: 2.5, damage: 28, cooldown: 1.1, sight: 17, supply: 5, time: 22, radius: 0.85 },
  prowler: { name: 'Briar Prowler', hp: 230, speed: 4, range: 2, damage: 16, cooldown: 1.3, sight: 10, radius: 0.7, xp: 65, reward: 25 },
  campguard: { name: 'Camp Guardian', hp: 230, speed: 4, range: 2, damage: 16, cooldown: 1.3, sight: 10, radius: 0.7, xp: 65 },
  dragon: { name: 'Crimson Drake', hp: 1300, speed: 3.8, range: 9, damage: 40, cooldown: 1.8, sight: 16, radius: 2, reward: 240 },
  elder: { name: 'The Red Sovereign', hp: 3000, speed: 3.4, range: 11, damage: 65, cooldown: 2, sight: 18, radius: 3, reward: 650 },
};
export const HEROES = {
  warden: {
    name: 'Ashwarden', title: 'The unbroken vanguard', color: '#ffc16e',
    abilities: [
      { name: 'Cinder Sweep', description: 'Damage enemies and leave a Cinder zone for Taunt combos.', mana: 35, cooldown: 8, range: 8, effect: 'blast', combo: 'cinder' },
      { name: 'Taunt', description: 'Taunt enemies inside Cinder to retaliate for 120 fire damage.', mana: 45, cooldown: 12, range: 9, effect: 'taunt', combo: 'taunt' },
      { name: 'Tempered', description: 'Passively increases maximum health.', passive: true },
      { name: 'Sunfall', description: 'A devastating area strike. Requires level 6.', mana: 85, cooldown: 35, range: 12, effect: 'storm', ultimate: true },
    ],
  },
  mage: {
    name: 'Cinderweaver', title: 'Keeper of the living flame', color: '#ff795d',
    abilities: [
      { name: 'Fireburst', description: 'Ignite enemies. Drenched enemies erupt for Steam Burst.', mana: 30, cooldown: 6, range: 12, effect: 'blast', combo: 'ignite' },
      { name: 'Winterglass', description: 'Damage and slow enemies in an area.', mana: 40, cooldown: 10, range: 12, effect: 'slow' },
      { name: 'Wellspring', description: 'Passively increases mana regeneration.', passive: true },
      { name: 'Star Furnace', description: 'A great explosion. Requires level 6.', mana: 90, cooldown: 32, range: 15, effect: 'storm', ultimate: true },
    ],
  },
  tide: {
    name: 'Tidekeeper', title: 'Voice of the wandering sea', color: '#74ead7',
    abilities: [
      { name: 'Restoring Tide', description: 'Heal allies in the selected area.', mana: 30, cooldown: 7, range: 12, effect: 'heal' },
      { name: 'Undertow', description: 'Drench and slow enemies for Steam Burst combos.', mana: 35, cooldown: 9, range: 11, effect: 'slow', combo: 'drench' },
      { name: 'Deep Resolve', description: 'Passively increases weapon damage.', passive: true },
      { name: 'Sea of Renewal', description: 'Greatly heal nearby allies. Requires level 6.', mana: 80, cooldown: 30, range: 14, effect: 'renew', ultimate: true },
    ],
  },
};
export const HERO_COMBOS = {
  steamBurst: { drenchedDuration: 4, damage: 180, slowDuration: 2, slowMultiplier: 0.5 },
  moltenRetaliation: { tauntDuration: 3, damage: 120 },
};
export const ITEMS = {
  salve: { name: 'Amber Salve', gold: 50, effect: 'heal', value: 250, description: 'Consume to restore 250 health.' },
  draught: { name: 'Azure Draught', gold: 45, effect: 'mana', value: 100, description: 'Consume to restore 100 mana.' },
  boots: { name: 'Trail Boots', gold: 100, stat: 'speed', value: 0.7, description: '+0.7 movement speed while carried.' },
  edge: { name: 'Sunsteel Edge', gold: 130, stat: 'damage', value: 9, description: '+9 attack damage while carried.' },
  charm: { name: 'Oath Charm', gold: 110, stat: 'hp', value: 150, description: '+150 maximum health while carried.' },
  pearl: { name: 'Tidal Pearl', gold: 100, stat: 'regen', value: 1.5, description: '+1.5 mana regeneration while carried.' },
};

export function allied(a, b) { return a >= 0 && b >= 0 && a === b; }
export function distance(a, b) { return Math.hypot(a.x - b.x, a.z - b.z); }
export function land(x, z) {
  const angle = Math.atan2(z - 48, x - 48);
  return x > 2 && z > 2 && x < 94 && z < 94 && Math.hypot(x - 48, z - 48) < 43 + 2 * Math.sin(angle * 5);
}
export function cellIndex(x, z) { return Math.max(0, Math.min(GRID - 1, Math.floor(z / CELL))) * GRID + Math.max(0, Math.min(GRID - 1, Math.floor(x / CELL))); }
