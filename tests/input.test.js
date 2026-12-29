import { describe, expect, it } from 'vitest';
import { PointerInput, edgePan } from '../client/input.js';

const pointer = (id, x, y, extra = {}) => ({ pointerId: id, clientX: x, clientY: y, pointerType: 'touch', button: 0, shiftKey: false, ...extra });
describe('unified touch and mouse input', () => {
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
      [1, 400, -1, 0], [175, 400, -1, 0], [176, 400, 0, 0], [999, 400, 1, 0], [500, 1, 0, -1], [500, 799, 0, 1], [500, 400, 0, 0],
    ])('pans at viewport edges, not in the center (%i, %i)', (x, y, dx, dz) => {
      const direction = edgePan(mouse(x, y), 1000, 800);
      expect(Math.sign(direction.x)).toBe(dx);
      expect(Math.sign(direction.z)).toBe(dz);
    });
    it('accelerates smoothly toward the edge', () => {
      expect(Math.abs(edgePan(mouse(1, 400), 1000, 800).x))
        .toBeGreaterThan(Math.abs(edgePan(mouse(150, 400), 1000, 800).x));
      expect(Math.abs(edgePan(mouse(175.99, 400), 1000, 800).x)).toBeLessThan(0.01);
      expect(Math.abs(edgePan(mouse(150, 400), 1000, 800).x)).toBeGreaterThan(0.3);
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
