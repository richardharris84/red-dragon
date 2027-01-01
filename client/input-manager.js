// Owns the match's mouse, touch, and keyboard listeners and turns raw events into intents for the HUD.
import { PointerInput, edgePan, keyIntent } from './input.js';

export class InputManager {
  constructor() {
    this.pointer = new PointerInput();
    this.hoverPosition = null;
  }

  reset() { this.pointer.reset(); }

  bind({ scene, selectionBox, minimap, intents }) {
    this.scene = scene;
    this.selectionBox = selectionBox;
    this.intents = intents;
    this.bindCanvas(scene.renderer.domElement);
    this.bindEdgePan(scene.renderer.domElement);
    this.bindKeyboard();
    minimap.addEventListener('pointerdown', event => {
      const rect = event.currentTarget.getBoundingClientRect();
      intents.minimap((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    });
  }

  stopEdgePan() { this.scene.edge = { x: 0, z: 0 }; }

  clearHover() {
    this.hoverPosition = null;
    this.intents.leave();
  }

  cancel() {
    this.pointer.reset();
    this.selectionBox.hidden = true;
    this.scene.keys.clear();
    this.stopEdgePan();
    this.clearHover();
  }

  bindCanvas(canvas) {
    const { pointer, scene, intents } = this;
    canvas.addEventListener('contextmenu', event => event.preventDefault());
    canvas.addEventListener('wheel', event => {
      event.preventDefault();
      intents.zoom(event.deltaY);
    }, { passive: false });
    canvas.addEventListener('pointerdown', event => {
      if (!intents.hasView()) return;
      if (event.button === 1) event.preventDefault();
      pointer.down(event, intents.mode());
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => {
      const point = scene.point(event);
      if (intents.hasView() && point) {
        if (event.pointerType === 'mouse' && !event.buttons) {
          this.hoverPosition = { clientX: event.clientX, clientY: event.clientY };
          intents.hover(point);
        }
        intents.aim(point);
      }
      const gesture = pointer.move(event);
      if (gesture?.type === 'pan') intents.pan(gesture);
      if (gesture?.type === 'pinch') intents.pinch(gesture);
      if (gesture?.type === 'box') this.drawBox(gesture);
    });
    canvas.addEventListener('pointerup', event => {
      const gesture = pointer.up(event);
      this.selectionBox.hidden = true;
      if (!gesture || !intents.hasView()) return;
      const point = scene.point(event);
      if (point) intents.gesture(gesture, point);
    });
  }

  drawBox({ x1, y1, x2, y2 }) {
    this.selectionBox.hidden = false;
    Object.assign(this.selectionBox.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x1 - x2)}px`, height: `${Math.abs(y1 - y2)}px` });
  }

  bindEdgePan(canvas) {
    window.addEventListener('pointermove', event => {
      const active = this.intents.canEdgePan() && !this.pointer.pointers.size && !(event.target instanceof Element && event.target.closest('#hud, #getting-started, button, input, select, textarea, a'));
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left, y = Math.max(0, event.clientY - rect.top);
      this.scene.edge = active && event.clientY >= 0 ? edgePan({
        clientX: x, clientY: y,
        pointerType: event.pointerType, buttons: event.buttons,
      }, rect.width, rect.height) : { x: 0, z: 0 };
    });
    window.addEventListener('pointerdown', () => this.stopEdgePan());
    window.addEventListener('pointerout', event => { if (!event.relatedTarget) this.stopEdgePan(); });
    canvas.addEventListener('pointerleave', () => this.clearHover());
    canvas.addEventListener('pointercancel', () => this.cancel());
    canvas.addEventListener('lostpointercapture', event => { if (this.pointer.pointers.has(event.pointerId)) this.cancel(); });
  }

  bindKeyboard() {
    window.addEventListener('keydown', event => {
      this.stopEdgePan(); this.clearHover();
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName) || event.target.closest?.('#getting-started') || document.querySelector('dialog[open]')) return;
      const context = this.intents.keyContext();
      if (!context) return;
      const intent = keyIntent(event, context);
      if (!intent) return;
      if (intent.type !== 'cancel') event.preventDefault();
      if (intent.type === 'camera') this.scene.keys.add(intent.key);
      else this.intents.key(intent);
    });
    window.addEventListener('keyup', event => { this.scene.keys.delete(event.key); this.scene.keys.delete(event.key.toLowerCase()); });
    window.addEventListener('blur', () => this.cancel());
    window.addEventListener('resize', () => this.cancel());
  }
}
