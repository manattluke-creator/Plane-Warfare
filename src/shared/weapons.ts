/** Combat tuning shared by the server (authoritative) and the client (HUD, prediction, effects). */
export const BULLET_SPEED = 950;
export const BULLET_LIFE = 1.15;
export const GUN_SPREAD = 0.012;

export const MISSILE_SPEED = 470;
export const MISSILE_ACCEL = 170;
/** Max turn rate, rad/s. A fighter at corner speed turns tighter, so a well-timed break defeats it. */
export const MISSILE_TURN = 2.3;
/** The seeker loses its target beyond this off-boresight angle, rad. */
export const MISSILE_GIMBAL = 1.4;
export const MISSILE_LIFE = 7;
export const MISSILE_ARM = 0.35;
export const MISSILE_PROX = 12;
export const MISSILE_BLAST = 22;
export const MISSILE_DAMAGE = 62;

export const LOCK_RANGE = 1600;
/** Half-angle of the lock cone, rad. */
export const LOCK_CONE = 0.26;
export const LOCK_TIME = 1.3;

export const RESPAWN_MS = 4000;
export const SPAWN_PROTECT_MS = 3000;
export const ASSIST_MS = 15000;
export const ASSIST_MIN_DMG = 15;
/** A crash within this long of being hit is credited to the attacker. */
export const CRASH_CREDIT_MS = 10000;
/** Practice drones deal reduced damage. */
export const DRONE_DAMAGE = 0.35;
