/**
 * Keyboard and mouse state. Game code asks about actions ("fire", "turnLeft") and the key map
 * translates them, so every control can be rebound. Mouse movement is only read while the
 * pointer is locked to the canvas, which only the mouse flight modes ask for.
 */
import type { Action, KeyMap } from './settings.ts';

export class Input {
  enabled = false;
  locked = false;
  /** Mouse flight modes capture the pointer on click; keyboard flight never needs to. */
  wantLock = false;
  /** Set while the pilot is typing a chat message: nothing pressed, clicked or moved counts as flying. */
  muted = false;
  private quiet = false;
  mouseX = 0;
  mouseY = 0;
  wheel = 0;
  /** Pointer position over the page, -1..1 from the centre (right and down positive); used by pointer steering. */
  px = 0;
  py = 0;
  buttons = 0;
  /** `quiet` is true when the game itself let the pointer go (to type), not the pilot. */
  onLockChange: ((locked: boolean, quiet: boolean) => void) | null = null;
  private binds: KeyMap;
  private keys = new Set<string>();
  private keyHits = new Set<string>();
  private buttonHits = 0;
  private el: HTMLElement;

  constructor(el: HTMLElement, binds: KeyMap) {
    this.el = el;
    this.binds = binds;
    addEventListener('keydown', (e) => {
      if (!this.enabled || this.muted || e.ctrlKey || e.metaKey) return;
      // Keys the game uses must not also act on the page: arrows and Space scroll it, Tab moves the focus.
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow') || this.bound(e.code)) e.preventDefault();
      if (!e.repeat) this.keyHits.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.buttons = 0; });
    el.addEventListener('mousedown', (e) => {
      if (!this.enabled || this.muted) return;
      if (this.wantLock && !this.locked) { this.lock(); return; }
      this.buttons |= 1 << e.button;
      this.buttonHits |= 1 << e.button;
    });
    addEventListener('mouseup', (e) => { this.buttons &= ~(1 << e.button); });
    addEventListener('mousemove', (e) => {
      if (this.muted) return;
      this.px = (e.clientX / Math.max(1, innerWidth)) * 2 - 1;
      this.py = (e.clientY / Math.max(1, innerHeight)) * 2 - 1;
      if (!this.locked) return;
      this.mouseX += e.movementX;
      this.mouseY += e.movementY;
    });
    el.addEventListener('wheel', (e) => {
      if (!this.enabled || this.muted) return;
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      if (!this.locked) this.buttons = 0;
      const quiet = this.quiet && !this.locked;
      if (!this.locked) this.quiet = false;
      this.onLockChange?.(this.locked, quiet);
    });
  }

  private bound(code: string): boolean {
    for (const k in this.binds) if (this.binds[k as Action] === code) return true;
    return false;
  }

  lock(): void {
    try {
      const p = this.el.requestPointerLock() as unknown;
      if (p instanceof Promise) p.catch(() => { /* the browser refused; keyboard controls still work */ });
    } catch { /* pointer lock unavailable */ }
  }

  unlock(): void {
    if (document.pointerLockElement === this.el) document.exitPointerLock();
  }

  /** Lets the pointer go without that counting as the pilot pausing (the chat box needs the cursor). */
  release(): void {
    if (document.pointerLockElement !== this.el) return;
    this.quiet = true;
    document.exitPointerLock();
  }

  /** Switches to another set of keys (the flight controls were changed). Anything held is let go, so no key is left stuck down. */
  setBinds(binds: KeyMap): void {
    if (binds === this.binds) return;
    this.binds = binds;
    this.keys.clear(); this.keyHits.clear();
  }

  /** Forgets everything held down (used when a menu takes over). */
  clear(): void { this.keys.clear(); this.keyHits.clear(); this.buttons = this.buttonHits = 0; this.px = this.py = 0; }

  /** True while the key bound to `a` is held. */
  act(a: Action): boolean { return this.keys.has(this.binds[a]); }
  /** True only on the frame the key bound to `a` went down. */
  actHit(a: Action): boolean { return this.keyHits.has(this.binds[a]); }
  /** True while this physical key is held (the fixed keys of a ship's helm and weapons). */
  down(code: string): boolean { return this.keys.has(code); }
  /** True only on the frame this physical key went down (fixed keys such as Enter in the tutorial). */
  hit(code: string): boolean { return this.keyHits.has(code); }
  /** +1 / 0 / -1 from a pair of opposing actions. */
  axis(plus: Action, minus: Action): number { return (this.act(plus) ? 1 : 0) - (this.act(minus) ? 1 : 0); }
  mouseDown(button: number): boolean { return (this.buttons & (1 << button)) !== 0; }
  mouseHit(button: number): boolean { return (this.buttonHits & (1 << button)) !== 0; }

  endFrame(): void {
    this.keyHits.clear();
    this.buttonHits = 0;
    this.mouseX = this.mouseY = this.wheel = 0;
  }
}
