import { describe, expect, it } from 'vitest';
import { PointerInput, attackMoveOrder, contextOrder, edgePan, edgePanDistance, keyIntent } from '../client/input.js';

const pointer = (id, x, y, extra = {}) => ({ pointerId: id, clientX: x, clientY: y, pointerType: 'touch', button: 0, shiftKey: false, ...extra });
describe('unified touch and mouse input', () => {
  it('attacks a clicked visible enemy and attack-moves on ground or non-enemies', () => {
    const ids = [1, 2], point = { x: 10, z: 20 };
    const enemy = { id: 8, type: 'unit', team: 1 };
    expect(attackMoveOrder(ids, point, enemy, 0)).toEqual({ action: 'attack', ids, target: 8 });
    expect(attackMoveOrder(ids, point, { ...enemy, type: 'building' }, 0)).toEqual({ action: 'attack', ids, target: 8 });
    for (const target of [null, { ...enemy, team: 0 }, { ...enemy, remembered: true }, { ...enemy, type: 'resource' }])
      expect(attackMoveOrder(ids, point, target, 0)).toEqual({ action: 'attackMove', ids, point });
  });
  it('builds context orders from what was clicked', () => {
    const point = { x: 1, z: 2 };
    const units = [{ id: 1, kind: 'worker' }, { id: 2, kind: 'hero' }];
    const order = target => contextOrder(units, target, point, 0, 0);
    expect(order({ id: 9, type: 'resource' })).toEqual({ command: { action: 'gather', ids: [1], target: 9 } });
    expect(order({ id: 9 })).toEqual({ command: { action: 'pickup', ids: [2], target: 9 } });
    expect(order({ id: 9, type: 'building', owner: 0, team: 0, construction: 5 })).toEqual({ command: { action: 'construct', ids: [1], target: 9 } });
    expect(order({ id: 9, type: 'unit', owner: 1, team: 1 })).toEqual({ command: { action: 'attack', ids: [1, 2], target: 9 } });
    expect(order(null)).toEqual({ command: { action: 'move', ids: [1, 2], point } });
    expect(contextOrder([units[1]], { id: 9, type: 'resource' }, point, 0, 0)).toEqual({ notice: 'Select workers to gather.' });
    expect(contextOrder([], null, point, 0, 0)).toBe(null);
  });
  it('maps keys by selection, giving hero abilities priority over camera keys', () => {
    const press = (key, context = {}) => keyIntent({ key, ctrlKey: false }, { hero: false, hasUnits: false, hasSelection: false, ...context });
    expect(press('w')).toEqual({ type: 'camera', key: 'w' });
    expect(press('W', { hero: true, hasUnits: true, hasSelection: true })).toEqual({ type: 'ability', skill: 1 });
    expect(press('a', { hasUnits: true, hasSelection: true })).toEqual({ type: 'action', action: 'attackMove' });
    expect(press('d', { hasSelection: true })).toBe(null);
    expect(press('ArrowUp', { hasSelection: true })).toEqual({ type: 'camera', key: 'ArrowUp' });
    expect(press('3')).toEqual({ type: 'group', key: '3', assign: false });
  });
  it('distinguishes selecting taps from camera drags in Command mode', () => {
    const input = new PointerInput();
    input.down(pointer(1, 10, 10), 'command');
    expect(input.up(pointer(1, 12, 12))).toMatchObject({ type: 'tap', touch: true });
    input.down(pointer(1, 10, 10), 'command');
    expect(input.move(pointer(1, 50, 20))).toMatchObject({ type: 'pan' });
    expect(input.up(pointer(1, 50, 20))).toBe(null);
  });

  describe('desktop edge scrolling', () => {
    const mouse = (x, y, extra = {}) => ({ clientX: x, clientY: y, pointerType: 'mouse', buttons: 0, ...extra });
    it.each([
      [1, 400, -1, 0], [63, 400, -1, 0], [64, 400, 0, 0], [999, 400, 1, 0], [500, 1, 0, -1], [500, 799, 0, 1], [500, 400, 0, 0],
    ])('pans at viewport edges, not in the center (%i, %i)', (x, y, dx, dz) => {
      const direction = edgePan(mouse(x, y), 1000, 800);
      expect(Math.sign(direction.x)).toBe(dx);
      expect(Math.sign(direction.z)).toBe(dz);
    });
    it('accelerates smoothly toward the edge', () => {
      expect(Math.abs(edgePan(mouse(1, 400), 1000, 800).x))
        .toBeGreaterThan(Math.abs(edgePan(mouse(32, 400), 1000, 800).x));
      expect(Math.abs(edgePan(mouse(63.99, 400), 1000, 800).x)).toBeLessThan(0.01);
      expect(Math.abs(edgePan(mouse(32, 400), 1000, 800).x)).toBeCloseTo(0.5);
    });
    it('includes movement before the middle-drag threshold and does not issue a click', () => {
      const input = new PointerInput();
      const middle = { pointerType: 'mouse', button: 1 };
      input.down(pointer(1, 10, 10, middle));
      expect(input.move(pointer(1, 12, 10, middle))).toBe(null);
      expect(input.move(pointer(1, 15, 11, middle))).toEqual({ type: 'pan', dx: 5, dy: 1 });
      expect(input.move(pointer(1, 18, 12, middle))).toEqual({ type: 'pan', dx: 3, dy: 1 });
      expect(input.up(pointer(1, 18, 12, middle))).toBe(null);
    });
    it('keeps diagonal scrolling at the same speed', () => {
      const direction = edgePan(mouse(1, 1), 1000, 800);
      expect(direction.x).toBeLessThan(0); expect(direction.z).toBeLessThan(0);
      expect(Math.hypot(direction.x, direction.z)).toBeCloseTo(1);
    });
    it('moves consistently across frame rates and caps jumps after a long frame', () => {
      const travelled = frames => frames.reduce((sum, elapsed) => sum + edgePanDistance(42, elapsed), 0);
      expect(travelled(Array(60).fill(1 / 60))).toBeCloseTo(travelled(Array(20).fill(1 / 20)));
      expect(edgePanDistance(42, 1)).toBeLessThan(5);
      expect(edgePanDistance(42, 1)).toBeCloseTo(edgePanDistance(42, 0.1));
    });
    it('ignores touch, dragging, and positions outside the window', () => {
      for (const event of [mouse(1, 1, { pointerType: 'touch' }), mouse(1, 1, { buttons: 1 }), mouse(-1, 1), mouse(1000, 1)])
        expect(edgePan(event, 1000, 800)).toEqual({ x: 0, z: 0 });
    });
  });
  it('never sends a tap after either finger of a pinch releases', () => {
    const input = new PointerInput();
    input.down(pointer(1, 10, 10)); input.down(pointer(2, 110, 10));
    expect(input.move(pointer(2, 160, 10))).toMatchObject({ type: 'pinch', ratio: 1.5 });
    expect(input.up(pointer(2, 160, 10))).toBe(null);
    expect(input.up(pointer(1, 10, 10))).toBe(null);
    input.down(pointer(1, 20, 20));
    expect(input.up(pointer(1, 20, 20))).toMatchObject({ type: 'tap' });
  });
  it('requires explicit Select Area for a touch box, retaining mouse drag selection', () => {
    const input = new PointerInput();
    input.down(pointer(1, 5, 5), 'selectArea');
    expect(input.move(pointer(1, 70, 80))).toMatchObject({ type: 'box' });
    expect(input.up(pointer(1, 70, 80))).toMatchObject({ type: 'area', x1: 5, y2: 80 });
    input.down(pointer(2, 10, 10, { pointerType: 'mouse' }));
    input.move(pointer(2, 80, 80, { pointerType: 'mouse' }));
    expect(input.up(pointer(2, 80, 80, { pointerType: 'mouse' }))).toMatchObject({ type: 'area' });
  });
  it('clears pending input on cancellation and retains desktop right-click', () => {
    const input = new PointerInput();
    input.down(pointer(1, 5, 5)); input.reset();
    expect(input.up(pointer(1, 5, 5))).toBe(null);
    const right = pointer(2, 20, 20, { pointerType: 'mouse', button: 2 });
    input.down(right); expect(input.up(right)).toMatchObject({ type: 'context', touch: false });
  });
  it('passes Ctrl-click through for mouse selection without affecting touch', () => {
    const input = new PointerInput();
    const mouse = pointer(1, 20, 20, { pointerType: 'mouse', ctrlKey: true });
    input.down(mouse); expect(input.up(mouse)).toMatchObject({ type: 'tap', sameType: true });
    const touch = pointer(2, 20, 20, { ctrlKey: true });
    input.down(touch); expect(input.up(touch)).toMatchObject({ type: 'tap', sameType: false });
  });
});
