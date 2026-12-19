/**
 * The end of an Operation: Save Santa journey: a short victory (or defeat) card over the results screen, and,
 * the one time the server adds the Santa Sleigh to this pilot's profile, the reward that was unlocked.
 * It goes away by itself, on any key, or on its button, so it never needs the mouse pointer.
 */
import { AIRCRAFT } from '../../shared/aircraft.ts';
import { XMAS } from '../../shared/xmas.ts';

const $ = (id: string): HTMLElement => document.getElementById(id)!;
let timer = 0;
let onHide: (() => void) | null = null;

let toast = 0;
/** A secret found: a card that drops in at the top of the screen for a few seconds, over whatever is going on. */
export function showAchievement(title: string, sub: string, kicker = '★ SECRET ACHIEVEMENT ★'): void {
  const box = $('achieve');
  $('achieve-kicker').textContent = kicker;
  $('achieve-title').textContent = title;
  $('achieve-sub').textContent = sub;
  box.hidden = false;
  // Restart the animation if one is already showing.
  box.classList.remove('show'); void box.offsetWidth; box.classList.add('show');
  clearTimeout(toast);
  toast = window.setTimeout(() => { box.hidden = true; }, 7000);
}

const onKey = (e: KeyboardEvent): void => { if (e.code === 'Enter' || e.code === 'Space' || e.code === 'Escape') hideEventResult(); };

/**
 * `won`: the sleigh arrived. `unlocked`: the key of the aircraft the server has just granted, or ''.
 * `owned`: the pilot already had the reward. `stage` starts the turning model on the reward canvas; `done` runs when the card closes.
 */
export function showEventResult(won: boolean, unlocked: string, owned: boolean, stage: (canvas: string) => void, done: () => void): void {
  const box = $('xmas-result'), def = AIRCRAFT.find((a) => a.key === (unlocked || XMAS.reward));
  box.className = won ? 'won' : 'lost';
  $('xr-title').textContent = won ? 'SANTA IS SAFE!' : 'THE SLEIGH IS DOWN';
  $('xr-sub').textContent = won ? 'The sleigh reached Yulestad with every present on board. Merry Christmas, pilot.' : 'The raiders got through this time. The next sleigh leaves the North Pole in a moment: try again.';
  const reward = $('xr-reward');
  reward.hidden = !(won && unlocked && def);
  if (won && unlocked && def) {
    $('xr-name').textContent = def.name.toUpperCase();
    $('xr-tag').textContent = `${def.event ?? XMAS.label} exclusive`;
    stage('xr-stage');
  }
  $('xr-note').textContent = !won ? '' : unlocked ? 'It is in your Hangar under Event aircraft: yours to keep, and to fly in every mode.'
    : owned ? `You already own the ${def?.name ?? 'reward'}: it stays in your Hangar for good.`
      : `Fly the escort for at least ${XMAS.minActive} seconds of the journey to earn the ${def?.name ?? 'reward'}.`;
  box.hidden = false;
  onHide = done;
  window.clearTimeout(timer);
  timer = window.setTimeout(hideEventResult, unlocked ? 10_500 : 7000);
  window.addEventListener('keydown', onKey);
  $('xr-ok').onclick = hideEventResult;
}

export function hideEventResult(): void {
  const box = document.getElementById('xmas-result');
  if (!box || box.hidden) return;
  box.hidden = true;
  window.clearTimeout(timer);
  window.removeEventListener('keydown', onKey);
  const f = onHide;
  onHide = null;
  f?.();
}
