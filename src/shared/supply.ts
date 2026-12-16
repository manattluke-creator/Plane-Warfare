/**
 * Airfield repairs and resupply. A pilot who flies low and slowly along a friendly runway (or lands
 * on it) is gradually repaired and re-armed. Shared so the server (which decides) and the client
 * (which draws the zone and the progress) agree on where the zones are.
 */
import { AIRFIELDS, SITES, type Airfield } from './map.ts';

/** The zone reaches this far either side of the runway centre line and beyond each end, in metres. */
export const SUPPLY_HALF_WIDTH = 120;
export const SUPPLY_OVERRUN = 150;
/** Highest the aircraft may be above the runway, and fastest it may fly, for the ground crew to work. */
export const SUPPLY_ALT = 220;
export const SUPPLY_SPEED = 120;
/** Above this height an aircraft is simply passing over, not trying to resupply. */
export const SUPPLY_NOTICE_ALT = 700;
/** No service for this long after being hit, or after using a weapon: it is a place to recover, not to fight from. */
export const SUPPLY_QUIET_MS = 5000;
export const SUPPLY_FIRE_MS = 3000;
/** The guns of a field open to a pilot hold their fire unless that pilot has used a weapon this recently. */
export const SUPPLY_TRUCE_MS = 20_000;
/** Hull restored per second as a fraction of the full hull, and gun ammunition as a fraction of the magazine. */
export const SUPPLY_HULL = 0.085;
export const SUPPLY_AMMO = 0.14;
/** Seconds for one missile, one bomb and one flare to be loaded. */
export const SUPPLY_ITEM = 2.2;
/** An aircraft standing on its wheels is served this much faster. */
export const SUPPLY_LANDED = 1.6;

/** The airfield whose resupply zone covers this point of the map (height not considered), or null. */
export function supplyField(x: number, z: number): Airfield | null {
  for (const a of AIRFIELDS) {
    if (Math.abs(x - a.x) < SUPPLY_HALF_WIDTH && Math.abs(z - a.z) < a.length / 2 + SUPPLY_OVERRUN) return a;
  }
  return null;
}

/** Team bases serve only their own team in Team Deathmatch; every other field, and every field in other modes, is open. */
export function fieldOpen(mode: string, team: number, a: Airfield): boolean {
  return mode !== 'tdm' || a.team < 0 || a.team === team;
}

/** For each military site, the index of the airfield it stands at or near enough to cover with its guns, or -1. */
export const SITE_FIELD: number[] = SITES.map((s) => AIRFIELDS.findIndex((a) => Math.hypot(a.x - s.x, a.z - s.z) < 1500));
