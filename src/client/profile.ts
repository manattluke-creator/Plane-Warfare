/**
 * The player's progression as last reported by the server. The server owns it; the browser only
 * keeps the signed save it was handed (to present on the next visit) and a copy for display.
 */
import type { ProfileMessage } from '../shared/protocol.ts';

const SAVE_KEY = 'planeWarfare.save.v1', VIEW_KEY = 'planeWarfare.profile.v1';
type Listener = (p: ProfileMessage) => void;
const listeners: Listener[] = [];
let current: ProfileMessage | null = null;

try { current = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as ProfileMessage | null; } catch { /* no saved copy */ }

/** The signed save to send with `hello`; empty for a first-time player. */
export function savedToken(): string {
  try { return localStorage.getItem(SAVE_KEY) ?? ''; } catch { return ''; }
}

export function profile(): ProfileMessage | null { return current; }

export function setProfile(p: ProfileMessage): void {
  current = p;
  try {
    localStorage.setItem(SAVE_KEY, p.save);
    localStorage.setItem(VIEW_KEY, JSON.stringify(p));
  } catch { /* storage unavailable: progress lasts for this visit only */ }
  for (const fn of listeners) fn(p);
}

export function onProfile(fn: Listener): void { listeners.push(fn); }
