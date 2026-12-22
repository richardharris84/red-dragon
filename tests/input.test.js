import { describe, expect, it } from 'vitest';
import { PointerInput } from '../client/input.js';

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
});
