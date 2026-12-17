/** Squadrons, friends and parties: the limits and the shapes the server and the menu exchange. Registered pilots only; guests play as ever. */

export const SQUAD_MAX = 12;
export const PARTY_MAX = 6;
export const FRIENDS_MAX = 100;
/** A party is kept on one side unless that would leave it more than this many people ahead. */
export const PARTY_TILT = 2;

export const ROLE_MEMBER = 0, ROLE_OFFICER = 1, ROLE_OWNER = 2;
export const ROLE_NAMES = ['Member', 'Officer', 'Owner'] as const;

/** Figures a squadron is ranked on: what its members earned while they were in it. */
export const SQUAD_KEYS = ['xp', 'wins', 'gw', 'kills', 'targets'] as const;
export type SquadKey = typeof SQUAD_KEYS[number];
export type SquadTotals = Record<SquadKey, number>;

export type SquadBoardId = 'xp' | 'wins' | 'gw';
export const SQUAD_BOARDS: readonly { id: SquadBoardId; name: string; unit: string; note: string }[] = [
  { id: 'xp', name: 'Squadron XP', unit: 'XP', note: 'Experience its pilots earned in online matches while flying for the squadron.' },
  { id: 'wins', name: 'Squadron victories', unit: 'wins', note: 'Online matches won by its pilots while flying for the squadron.' },
  { id: 'gw', name: 'Ground War victories', unit: 'wins', note: 'Ground War matches won by its pilots while flying for the squadron.' },
];
export const isSquadBoard = (v: unknown): v is SquadBoardId => SQUAD_BOARDS.some((b) => b.id === v);

export interface SquadMember { name: string; role: number; joined: number; /** Lifetime XP (for the rank badge). */ xp: number; /** XP earned for the squadron. */ gave: number }
export interface SquadCard {
  name: string; tag: string; open: boolean; created: number; members: SquadMember[]; totals: SquadTotals;
  /** Only for the squadron's own officers: pilots asking to join, and pilots invited but yet to answer. */
  requests?: string[]; invited?: string[];
}
export interface SquadRow { name: string; tag: string; members: number; open: boolean; v: number }

/** Who may reach a pilot. invites: 0 = friends and squadron, 1 = friends only, 2 = nobody. */
export interface Prefs { requests: boolean; invites: number; status: boolean; join: boolean }
export const DEFAULT_PREFS: Prefs = { requests: true, invites: 0, status: true, join: true };

export type Presence = 'off' | 'on' | 'game';
export interface FriendRow { name: string; status: Presence; /** What they are flying in, when they let friends see it. */ where?: string; joinable?: boolean; friend?: boolean; mate?: boolean }
export interface PartyView { leader: string; members: { name: string; status: Presence }[]; invited: string[] }
export interface SocialState {
  friends: FriendRow[]; inbound: string[]; outbound: string[]; blocked: string[]; prefs: Prefs;
  squad: { name: string; tag: string; role: number } | null;
  squadInvites: { name: string; tag: string }[];
  /** Squadron mates who are not also friends (so they can be invited to a party). */
  mates: FriendRow[];
  party: PartyView | null;
  /** Leaders who have invited this pilot to their party. */
  partyInvites: string[];
}

export const cleanPrefs = (v: unknown): Prefs => {
  const d = (v ?? {}) as Record<string, unknown>, n = Math.floor(Number(d.invites));
  return {
    requests: d.requests === undefined ? true : d.requests === true, invites: n === 1 || n === 2 ? n : 0,
    status: d.status === undefined ? true : d.status === true, join: d.join === undefined ? true : d.join === true,
  };
};
/** A name with its squadron tag, as shown on the scoreboard and above aircraft. */
export const tagged = (name: string, tag: string | undefined): string => (tag ? `[${tag}] ${name}` : name);
