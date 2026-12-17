import './style.css';
import { Game } from './client/game.ts';
import { loadSettings } from './client/settings.ts';
import { Menu } from './client/ui/menu.ts';
import { AIRFIELDS, GROUND_TARGETS, MAP, SITES, terrainHeight } from './shared/map.ts';
import { bakeDaylight } from './client/render/light.ts';

const settings = loadSettings();
let game: Game;
try {
  game = new Game(settings);
} catch (err) {
  document.getElementById('modal-text')!.textContent = 'Plane Warfare needs WebGL, which this browser or device has switched off.';
  document.getElementById('modal-spin')!.hidden = true;
  document.getElementById('modal')!.hidden = false;
  throw err;
}
const menu = new Menu(game, settings);
menu.showMain();
// Handle for automated browser tests and console debugging.
(window as unknown as { __pw: unknown }).__pw = { game, menu, settings, bakeDaylight, map: () => ({ info: MAP, sites: SITES, fields: AIRFIELDS, targets: GROUND_TARGETS, h: terrainHeight }) };
