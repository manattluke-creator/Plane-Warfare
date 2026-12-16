/** Keyboard and mouse state. Mouse movement is only read while the pointer is locked to the canvas. */
const GAME_KEYS = new Set([
  'Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyC', 'KeyX',
]);

export class Input {
  enabled = false;
  locked = false;
  mouseX = 0;
  mouseY = 0;
  wheel = 0;
  buttons = 0;
  onLockChange: ((locked: boolean) => void) | null = null;
  private keys = new Set<string>();
  private keyHits = new Set<string>();
  private buttonHits = 0;
  private el: HTMLElement;

  constructor(el: HTMLElement) {
    this.el = el;
    addEventListener('keydown', (e) => {
      if (!this.enabled || e.ctrlKey || e.metaKey) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat) this.keyHits.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.buttons = 0; });
    el.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.locked) { this.lock(); return; }
      this.buttons |= 1 << e.button;
      this.buttonHits |= 1 << e.button;
    });
    addEventListener('mouseup', (e) => { this.buttons &= ~(1 << e.button); });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseX += e.movementX;
      this.mouseY += e.movementY;
    });
    el.addEventListener('wheel', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === el;
      if (!this.locked) this.buttons = 0;
      this.onLockChange?.(this.locked);
    });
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

  /** Forgets everything held down (used when a menu takes over). */
  clear(): void { this.keys.clear(); this.keyHits.clear(); this.buttons = this.buttonHits = 0; }

  down(code: string): boolean { return this.keys.has(code); }
  /** True only on the frame the key went down. */
  hit(code: string): boolean { return this.keyHits.has(code); }
  mouseDown(button: number): boolean { return (this.buttons & (1 << button)) !== 0; }
  mouseHit(button: number): boolean { return (this.buttonHits & (1 << button)) !== 0; }

  endFrame(): void {
    this.keyHits.clear();
    this.buttonHits = 0;
    this.mouseX = this.mouseY = this.wheel = 0;
  }
}
