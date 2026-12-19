import type { WebGLRenderer } from 'three';
import { AIRCRAFT } from '../shared/aircraft.ts';
import { battleMap } from '../shared/map.ts';

export type Quality = 'auto' | 'low' | 'medium' | 'high';
export type QualityLevel = Exclude<Quality, 'auto'>;
/**
 * keyboard: WASD flight. arrows: the same assisted flight on the arrow keys, with the throttle on W and S.
 * pointer: the aircraft flies toward the trackpad/mouse pointer. mouseAim/direct: captured mouse.
 */
export type ControlMode = 'keyboard' | 'arrows' | 'pointer' | 'mouseAim' | 'direct';
export const CONTROL_MODES: readonly ControlMode[] = ['keyboard', 'arrows', 'pointer', 'mouseAim', 'direct'];
/** The two modes flown entirely from the keyboard, with the turn, climb and wing-levelling assist. */
export const keyFlight = (mode: ControlMode): boolean => mode === 'keyboard' || mode === 'arrows';

/** Every bindable action: id, label shown in the controls screen, default key (KeyboardEvent.code). */
export const ACTIONS = [
  ['pitchUp', 'Pitch up (climb)', 'KeyW'],
  ['pitchDown', 'Pitch down (dive)', 'KeyS'],
  ['turnLeft', 'Turn left', 'KeyA'],
  ['turnRight', 'Turn right', 'KeyD'],
  ['rollLeft', 'Roll left', 'KeyQ'],
  ['rollRight', 'Roll right', 'KeyE'],
  ['throttleUp', 'Throttle up', 'ArrowUp'],
  ['throttleDown', 'Throttle down', 'ArrowDown'],
  ['fire', 'Machine guns', 'Space'],
  ['missile', 'Homing missile', 'KeyF'],
  ['bomb', 'Drop bomb', 'KeyB'],
  ['flare', 'Release flare', 'KeyG'],
  ['target', 'Next target', 'KeyT'],
  ['objective', 'Track next objective', 'KeyO'],
  ['gunCancel', 'Cancel gun lock', 'KeyZ'],
  ['level', 'Level the aircraft', 'KeyX'],
  ['camera', 'Change camera', 'KeyC'],
  ['mapZoom', 'Minimap zoom', 'KeyM'],
  ['brake', 'Air brake', 'ShiftLeft'],
  ['boost', 'Afterburner (interceptors) · Christmas Spirit (Santa Sleigh)', 'KeyV'],
  ['reload', 'Reload guns', 'KeyR'],
  ['scoreboard', 'Scoreboard (hold)', 'Tab'],
] as const;
export type Action = (typeof ACTIONS)[number][0];
export type KeyMap = Record<Action, string>;
export const defaultKeys = (): KeyMap => Object.fromEntries(ACTIONS.map(([id, , code]) => [id, code])) as KeyMap;
/**
 * A saved set of keys, completed with the actions added since it was saved. A new action keeps its default
 * key unless the pilot has already given that key to something else; then it takes the first spare letter,
 * so an update never makes two actions share a key.
 */
export function mergeKeys(defaults: KeyMap, saved: Partial<KeyMap> | undefined): KeyMap {
  const keys = { ...defaults, ...(saved ?? {}) };
  if (!saved) return keys;
  for (const [id] of ACTIONS) {
    if (saved[id] !== undefined) continue;
    const taken = (code: string): boolean => ACTIONS.some(([o]) => o !== id && keys[o] === code);
    if (taken(keys[id])) keys[id] = ['KeyZ', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'KeyY', 'KeyU', 'KeyI', 'KeyP', 'KeyN'].find((c) => !taken(c)) ?? keys[id];
  }
  return keys;
}
/**
 * Arrow-key flight keeps its own set of keys, so nothing has to be shared with the WASD set: the arrows
 * fly, W and S take over the throttle that the arrows give up, and every other key is where it was.
 */
export const defaultArrowKeys = (): KeyMap => ({
  ...defaultKeys(), pitchUp: 'ArrowUp', pitchDown: 'ArrowDown', turnLeft: 'ArrowLeft', turnRight: 'ArrowRight', throttleUp: 'KeyW', throttleDown: 'KeyS',
});
/** The keys in force for the selected flight controls. */
export const activeKeys = (s: Pick<Settings, 'control' | 'keys' | 'arrowKeys'>): KeyMap => (s.control === 'arrows' ? s.arrowKeys : s.keys);

/** Short label for a key code, for buttons and on-screen hints. */
export function keyName(code: string): string {
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  if (arrows[code]) return arrows[code];
  return code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ').replace(/^(Shift|Control|Alt)(Left|Right)$/, (_m, k, side) => `${side[0]}-${k === 'Control' ? 'Ctrl' : k}`);
}

export const CAMERAS = ['Chase', 'Cockpit', 'Bomb sight'] as const;
/** The same three settings as a ship shows them. */
export const SHIP_CAMERAS = ['Chase', 'Bridge', 'High'] as const;
/** A warship's keys are fixed, and which set does what follows the flight controls in use. In words, for hints and the lesson. */
export const shipHelm = (mode: ControlMode): string => (mode === 'keyboard' ? 'W/S engines · A/D rudder' : mode === 'arrows' ? '↑/↓ engines · ←/→ rudder' : 'W/S or ↑/↓ engines · A/D or ←/→ rudder');
export const shipAim = (mode: ControlMode): string => (mode === 'keyboard' ? 'arrow keys aim the weapons' : mode === 'arrows' ? 'W/A/S/D aim the weapons' : mode === 'pointer' ? 'the pointer aims the weapons' : 'the mouse aims the weapons');

export interface Settings {
  /** Settings format version, for one-off migrations. */
  v: number;
  name: string;
  aircraft: number;
  quality: Quality;
  control: ControlMode;
  /** Keys for WASD flight and the mouse modes, and the separate set used by arrow-key flight. */
  keys: KeyMap;
  arrowKeys: KeyMap;
  /** Keyboard flight: roll back to wings-level when the turn keys are released. */
  autoLevel: boolean;
  sensitivity: number;
  invertY: boolean;
  fov: number;
  /** Master volume, then separate levels for sound effects and the engine drone. */
  volume: number;
  sfxVol: number;
  engineOn: boolean;
  engineVol: number;
  /** Festive sounds (sleigh bells and the like, in seasonal events): on or off, and their own level. */
  festive: boolean;
  festiveVol: number;
  /** Rounds fired while the crosshair is inside the green lead box are guided onto the target. */
  aimAssist: boolean;
  /** HUD minimap, and its zoom level (index into MAP_ZOOMS). */
  minimap: boolean;
  mapZoom: number;
  showFps: boolean;
  /** Index into CAMERAS. */
  camera: number;
  quickMode: 'any' | 'tdm' | 'ffa' | 'gw';
  /** The battle map Practice Mode is flown over (index into MAP_INFO). */
  practiceMap: number;
  /** Gun Lock Assist: holding an enemy near the crosshair makes the aircraft help steer onto the aim point for a while. */
  gunLock: boolean;
  /** Ground objective labels: which sites are marked, and how far away (km; 0 = any distance). */
  objLabels: ObjectiveLabels;
  objRange: number;
  /** What a marker shows: the site's name, its distance, the share still standing, a health bar on each structure,
   *  arrows at the edge of the screen for objectives out of view, and markers on sites already destroyed. */
  objNames: boolean; objDist: boolean; objHealth: boolean; objBars: boolean; objArrows: boolean; objWrecks: boolean;
  /** Text chat in online matches: on or off, how solid its window is (0.1 to 1), text size in pixels, how many seconds messages stay, and whether swear words are hidden. */
  /** The small rank progress bar in the flight HUD. */
  rankBar: boolean;
  chat: boolean; chatOpacity: number; chatSize: number; chatSecs: number; chatClean: boolean;
}
export type ObjectiveLabels = 'all' | 'enemy' | 'major' | 'off';
export const OBJ_LABELS: readonly ObjectiveLabels[] = ['all', 'enemy', 'major', 'off'];
/** Choices for the farthest a ground label is shown, km; 0 = unlimited. */
export const OBJ_RANGES: readonly number[] = [0.25, 0.5, 1, 2, 3, 5, 0];
/** The on/off parts of a ground marker, as listed in Settings. */
export const OBJ_TOGGLES = ['objNames', 'objDist', 'objHealth', 'objBars', 'objArrows', 'objWrecks'] as const;

/**
 * How strongly a ground label is drawn at `dist` metres with the limit at `rangeKm`: 1 inside, fading to 0 over
 * the last stretch before the limit so a label does not blink on and off as the aircraft crosses it.
 */
export function labelFade(dist: number, rangeKm: number): number {
  if (rangeKm <= 0) return 1;
  const limit = rangeKm * 1000, band = Math.max(40, limit * 0.15);
  return Math.max(0, Math.min(1, (limit - dist) / band));
}

const KEY = 'planeWarfare.settings.v1';
const DEFAULTS: Settings = {
  v: 2, name: '', aircraft: 0, quality: 'auto', control: 'keyboard', keys: defaultKeys(), arrowKeys: defaultArrowKeys(), autoLevel: true, sensitivity: 1, invertY: false,
  fov: 70, volume: 0.6, sfxVol: 1, engineOn: true, engineVol: 0.7, aimAssist: true, minimap: true, mapZoom: 1, showFps: true, camera: 0, quickMode: 'any', practiceMap: 0,
  festive: true, festiveVol: 0.8, gunLock: true, objLabels: 'all', objRange: 2, objNames: true, objDist: true, objHealth: true, objBars: true, objArrows: true, objWrecks: true,
  rankBar: true,
  chat: true, chatOpacity: 0.45, chatSize: 13, chatSecs: 15, chatClean: false,
};

export function loadSettings(): Settings {
  let saved: Partial<Settings> & { objMarkers?: string } = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* corrupted or blocked storage */ }
  const s: Settings = { ...DEFAULTS, ...saved, keys: mergeKeys(defaultKeys(), saved.keys), arrowKeys: mergeKeys(defaultArrowKeys(), saved.arrowKeys) };
  // Version 2 introduced keyboard flight as the standard control scheme.
  if (saved.v !== 2) { s.v = 2; s.control = 'keyboard'; }
  // A pilot's chosen controls are kept exactly as saved; only a value this version does not know falls back to the keyboard.
  if (!CONTROL_MODES.includes(s.control)) s.control = 'keyboard';
  // The earlier three-way marker setting carries over: "key objectives" is now "major objectives only".
  if (saved.objLabels === undefined && saved.objMarkers !== undefined) s.objLabels = saved.objMarkers === 'key' ? 'major' : saved.objMarkers === 'off' ? 'off' : 'all';
  delete (s as Settings & { objMarkers?: string }).objMarkers;
  if (!OBJ_LABELS.includes(s.objLabels)) s.objLabels = 'all';
  if (!OBJ_RANGES.includes(s.objRange)) s.objRange = 2;
  for (const k of [...OBJ_TOGGLES, 'gunLock', 'festive'] as const) if (typeof s[k] !== 'boolean') s[k] = true;
  if (!(s.festiveVol >= 0 && s.festiveVol <= 1)) s.festiveVol = 0.8;
  if (typeof s.chat !== 'boolean') s.chat = true;
  if (typeof s.rankBar !== 'boolean') s.rankBar = true;
  if (typeof s.chatClean !== 'boolean') s.chatClean = false;
  if (!(s.chatOpacity >= 0.1 && s.chatOpacity <= 1)) s.chatOpacity = 0.45;
  if (!(s.chatSize >= 11 && s.chatSize <= 20)) s.chatSize = 13;
  if (!(s.chatSecs >= 5 && s.chatSecs <= 60)) s.chatSecs = 15;
  if (!AIRCRAFT[s.aircraft]) s.aircraft = 0;
  s.practiceMap = battleMap(s.practiceMap);
  if (!(s.camera >= 0 && s.camera < CAMERAS.length)) s.camera = 0;
  if (!s.name) s.name = `Pilot ${Math.floor(100 + Math.random() * 900)}`;
  return s;
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}

export interface QualityPreset {
  level: QualityLevel;
  /** Render resolution as a multiple of CSS pixels (before the device-pixel-ratio cap). */
  pixelRatio: number;
  viewDist: number;
  /** Triangles spent on the ground, placed where the terrain is roughest. */
  terrain: number;
  /** Metres the drawn ground may be raised so the ground an aircraft collides with never stands above it. */
  lift: number;
  trees: number;
  houses: number;
  clouds: number;
  /** Multiplier on particle counts. */
  particles: number;
  /** Aircraft beyond this distance collapse into one draw call. */
  lodDist: number;
}

export const PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { level: 'low', pixelRatio: 0.75, viewDist: 5000, terrain: 50000, lift: 6, trees: 260, houses: 110, clouds: 14, particles: 0.5, lodDist: 500 },
  medium: { level: 'medium', pixelRatio: 1, viewDist: 7000, terrain: 100000, lift: 6, trees: 700, houses: 240, clouds: 28, particles: 1, lodDist: 900 },
  high: { level: 'high', pixelRatio: 1.5, viewDist: 9500, terrain: 165000, lift: 4, trees: 1400, houses: 400, clouds: 44, particles: 1.6, lodDist: 1500 },
};

/** Chooses a preset from what the browser reveals about the hardware; unknown hardware gets Low. */
export function detectQuality(renderer: WebGLRenderer): QualityLevel {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
  const cores = navigator.hardwareConcurrency ?? 0;
  if (!gpu || /CrOS/.test(navigator.userAgent) || (mem > 0 && mem <= 4) || (cores > 0 && cores <= 4)) return 'low';
  if (/swiftshader|llvmpipe|software|mali|adreno|powervr|intel|mesa/i.test(gpu)) return 'low';
  if (/nvidia|geforce|rtx|radeon rx|apple m\d/i.test(gpu) && cores >= 8) return 'high';
  return 'medium';
}
