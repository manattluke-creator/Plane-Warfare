import type { WebGLRenderer } from 'three';
import { AIRCRAFT } from '../shared/aircraft.ts';
import { validMap } from '../shared/map.ts';

export type Quality = 'auto' | 'low' | 'medium' | 'high';
export type QualityLevel = Exclude<Quality, 'auto'>;
/** keyboard: WASD flight. pointer: the aircraft flies toward the trackpad/mouse pointer. mouseAim/direct: captured mouse. */
export type ControlMode = 'keyboard' | 'pointer' | 'mouseAim' | 'direct';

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
  ['level', 'Level the aircraft', 'KeyX'],
  ['camera', 'Change camera', 'KeyC'],
  ['mapZoom', 'Minimap zoom', 'KeyM'],
  ['brake', 'Air brake', 'ShiftLeft'],
  ['boost', 'Afterburner (interceptors)', 'KeyV'],
  ['reload', 'Reload guns', 'KeyR'],
  ['scoreboard', 'Scoreboard (hold)', 'Tab'],
] as const;
export type Action = (typeof ACTIONS)[number][0];
export type KeyMap = Record<Action, string>;
export const defaultKeys = (): KeyMap => Object.fromEntries(ACTIONS.map(([id, , code]) => [id, code])) as KeyMap;

/** Short label for a key code, for buttons and on-screen hints. */
export function keyName(code: string): string {
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  if (arrows[code]) return arrows[code];
  return code.replace(/^Key|^Digit/, '').replace(/^Numpad/, 'Num ').replace(/^(Shift|Control|Alt)(Left|Right)$/, (_m, k, side) => `${side[0]}-${k === 'Control' ? 'Ctrl' : k}`);
}

export const CAMERAS = ['Chase', 'Cockpit', 'Bomb sight'] as const;

export interface Settings {
  /** Settings format version, for one-off migrations. */
  v: number;
  name: string;
  aircraft: number;
  quality: Quality;
  control: ControlMode;
  keys: KeyMap;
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
}

const KEY = 'planeWarfare.settings.v1';
const DEFAULTS: Settings = {
  v: 2, name: '', aircraft: 0, quality: 'auto', control: 'keyboard', keys: defaultKeys(), autoLevel: true, sensitivity: 1, invertY: false,
  fov: 70, volume: 0.6, sfxVol: 1, engineOn: true, engineVol: 0.7, aimAssist: true, minimap: true, mapZoom: 1, showFps: true, camera: 0, quickMode: 'any', practiceMap: 0,
};

export function loadSettings(): Settings {
  let saved: Partial<Settings> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { /* corrupted or blocked storage */ }
  const s: Settings = { ...DEFAULTS, ...saved, keys: { ...defaultKeys(), ...(saved.keys ?? {}) } };
  // Version 2 introduced keyboard flight as the standard control scheme.
  if (saved.v !== 2) { s.v = 2; s.control = 'keyboard'; }
  if (!AIRCRAFT[s.aircraft]) s.aircraft = 0;
  s.practiceMap = validMap(s.practiceMap);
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
  /** Terrain grid cell size in metres; larger = fewer triangles. */
  cell: number;
  trees: number;
  houses: number;
  clouds: number;
  /** Multiplier on particle counts. */
  particles: number;
  /** Aircraft beyond this distance collapse into one draw call. */
  lodDist: number;
}

export const PRESETS: Record<QualityLevel, QualityPreset> = {
  low: { level: 'low', pixelRatio: 0.75, viewDist: 5000, cell: 52, trees: 260, houses: 110, clouds: 14, particles: 0.5, lodDist: 500 },
  medium: { level: 'medium', pixelRatio: 1, viewDist: 7000, cell: 36, trees: 700, houses: 240, clouds: 28, particles: 1, lodDist: 900 },
  high: { level: 'high', pixelRatio: 1.5, viewDist: 9500, cell: 26, trees: 1400, houses: 400, clouds: 44, particles: 1.6, lodDist: 1500 },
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
