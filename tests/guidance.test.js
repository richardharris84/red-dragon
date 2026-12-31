import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Guidance, availableTips, TOPICS } from '../client/guidance.js';
import { createGame, snapshot } from '../server/simulation.js';

let error;
beforeEach(() => {
  const values = new Map();
  error = vi.fn();
  vi.stubGlobal('localStorage', { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) });
});
afterEach(() => vi.unstubAllGlobals());
const state = () => snapshot(createGame([0, 1, 2].map(team => ({ team, name: 'Commander', hero: 'warden', controller: 'human' }))), 0);

describe('contextual beginner guidance', () => {
  it('tracks exact trial thresholds, persists across reconnect and matches, and resets without recounting', () => {
    const guide = new Guidance(error), view = state();
    guide.observe(view, 'TRIAL1');
    expect(guide.walkthroughProgress().map(task => [task.id, task.value, task.done])).toEqual([
      ['gold', 0, false], ['lumber', 0, false], ['peasants', 0, false],
      ['armory', 0, false], ['house', 0, false], ['army', 0, false],
    ]);
    view.players[0].milestones = {
      walkthroughGold: 999.75, walkthroughLumber: 499,
      walkthroughPeasant: 2, walkthroughArmory: 0,
      walkthroughHouse: 0, walkthroughArmy: 1,
    };
    guide.observe(view, 'TRIAL1');
    expect(guide.walkthroughProgress().every(task => !task.done)).toBe(true);
    const restored = new Guidance(error);
    restored.observe(view, 'TRIAL1');
    expect(restored.walkthroughProgress()[0].value).toBe(999);
    view.players[0].milestones = {
      walkthroughGold: 1000, walkthroughLumber: 500,
      walkthroughPeasant: 3, walkthroughArmory: 1, walkthroughHouse: 1, walkthroughArmy: 2,
    };
    restored.observe(view, 'TRIAL1');
    expect(restored.walkthroughProgress().every(task => task.done)).toBe(true);
    const next = new Guidance(error);
    view.players[0].milestones = {};
    next.observe(view, 'TRIAL2');
    expect(next.walkthroughProgress().every(task => task.done)).toBe(true);
    next.resetWalkthrough();
    next.observe(view, 'TRIAL2');
    expect(next.walkthroughProgress().every(task => !task.done)).toBe(true);
    view.players[0].milestones.walkthroughPeasant = 1;
    next.observe(view, 'TRIAL2');
    expect(next.walkthroughProgress()[2].value).toBe(1);
    next.reset();
    expect(new Guidance(error).walkthroughProgress()[2].value).toBe(1);
    expect(error).not.toHaveBeenCalled();
  });
  it('does not count old server snapshots or recount server rollback, and reports malformed storage', () => {
    const guide = new Guidance(error), view = state();
    delete view.players[0].walkthroughVersion;
    view.players[0].milestones = { walkthroughGold: 100 };
    guide.observe(view, 'TRIAL1');
    expect(guide.walkthroughProgress()[0].value).toBe(0);
    view.players[0].walkthroughVersion = 1;
    guide.observe(view, 'TRIAL1');
    view.players[0].milestones.walkthroughGold = 80;
    guide.observe(view, 'TRIAL1');
    view.players[0].milestones.walkthroughGold = 110;
    guide.observe(view, 'TRIAL1');
    expect(guide.walkthroughProgress()[0].value).toBe(110);
    localStorage.setItem('red-dragon-getting-started-v1', JSON.stringify({ totals: { walkthroughGold: -1 } }));
    expect(new Guidance(error).walkthroughProgress()[0].value).toBe(0);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Getting Started progress could not be read'));
  });
  it('shows after 10 active seconds, fades, rotates no sooner than 30 seconds, and suspends in inactive play', () => {
    const guide = new Guidance(error), available = ['select', 'camera'];
    expect(guide.advance(9, true, available)).toBeNull();
    expect(guide.advance(100, false, available)).toBeNull();
    expect(guide.advance(1, true, available)).toBe('select');
    expect(guide.advance(12, true, available)).toBeNull();
    expect(guide.advance(17, true, available)).toBeNull();
    expect(guide.advance(1, true, available)).toBe('camera');
    guide.dismiss();
    expect(guide.advance(29, true, available)).toBeNull();
    expect(guide.advance(1, true, available)).toBe('select');
    guide.hide();
    expect(guide.advance(100, true, available)).toBeNull();
    expect(new Guidance(error).hidden).toBe(true);
  });
  it('counts accepted commands but not failed, stale, queued or disconnected evidence', () => {
    const guide = new Guidance(error);
    guide.sent(1, 'move'); guide.ack(1, false);
    guide.sent(2, 'attack'); guide.ack(2, undefined);
    guide.sent(3, 'train'); guide.ack(3, true);
    guide.sent(4, 'cast'); guide.disconnect(); guide.ack(4, true);
    expect(guide.done.size).toBe(0);
    guide.sent(5, 'move'); guide.ack(5, true);
    expect([...guide.done]).toEqual(['move']);
    expect(new Guidance(error).done.has('move')).toBe(true);
  });
  it('requires authoritative completions, continues after building, and resets without recounting old evidence', () => {
    const guide = new Guidance(error), view = state();
    guide.observe(view, 'ABC123');
    expect(guide.done.size).toBe(0);
    view.players[0].milestones = { build: 1, train: 1, pickup: 1 };
    guide.observe(view, 'ABC123');
    expect(guide.done.size).toBe(3);
    expect(guide.advance(10, true, ['select'])).toBe('select');
    guide.reset();
    const returning = new Guidance(error);
    returning.observe(view, 'ABC123');
    expect(returning.done.size).toBe(0);
    view.players[0].milestones.build++;
    returning.observe(view, 'ABC123');
    expect([...returning.done]).toEqual(['build']);
    for (const key of TOPICS) returning.mark(key);
    expect(returning.advance(100, true, TOPICS)).toBeNull();
  });
  it('defers unavailable construction, items, attacks and casting but exposes affordable basics', () => {
    const view = state(), available = availableTips(view);
    expect(available).toEqual(expect.arrayContaining(['select', 'camera', 'gold', 'lumber', 'move', 'build', 'train', 'learn']));
    for (const key of ['construct', 'pickup', 'buy', 'use', 'drop', 'attack', 'cast']) expect(available).not.toContain(key);
    view.players[0].gold = 0; view.players[0].lumber = 0;
    expect(availableTips(view)).not.toContain('build');
    expect(availableTips(view)).not.toContain('upgrade');
  });
  it('surfaces malformed or unavailable storage and continues with usable in-memory progress', () => {
    localStorage.getItem = () => '{"done":"broken","hidden":false}';
    const guide = new Guidance(error);
    expect(error).toHaveBeenCalled();
    localStorage.setItem = () => { throw new Error('Blocked'); };
    guide.mark('select'); guide.mark('camera');
    expect(guide.done.size).toBe(2);
    expect(error).toHaveBeenCalledTimes(3);
  });
});
