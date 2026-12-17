/**
 * Parties: up to six registered pilots who go into matches together. They live only in this
 * server's memory (nothing about them is worth keeping across a restart) and are known by account
 * id, so a party survives its members moving between the menu and a match.
 */
import { PARTY_MAX } from '../src/shared/social.ts';
import { ApiError } from './accounts.ts';

export const INVITE_MS = 5 * 60_000;
/** A member who has been gone this long is dropped from the party. */
export const ABSENT_MS = 3 * 60_000;

export interface Party { id: number; leader: string; members: string[]; invited: Map<string, number> }

export class Parties {
  private of = new Map<string, Party>();
  private all = new Set<Party>();
  private nextId = 1;
  private away = new Map<string, number>();

  get(id: string): Party | null { return this.of.get(id) ?? null; }
  /** The party number used to keep its members on one side (0 for a pilot flying alone). */
  group(id: string): number { const p = this.of.get(id); return p && p.members.length > 1 ? p.id : 0; }

  /** Leaders whose invitation to this pilot is still open. */
  invitesFor(id: string, now = Date.now()): string[] {
    const out: string[] = [];
    for (const p of this.all) { const at = p.invited.get(id); if (at !== undefined && now - at < INVITE_MS) out.push(p.leader); }
    return out;
  }

  /** The leader (or a pilot not yet in a party, who then leads a new one) invites another pilot. */
  invite(from: string, to: string, now = Date.now()): Party {
    let p = this.of.get(from);
    if (p && p.leader !== from) throw new ApiError(403, 'Only the party leader can invite pilots.');
    if (p?.members.includes(to)) throw new ApiError(409, 'That pilot is already in your party.');
    if (p) for (const [id, at] of p.invited) if (now - at >= INVITE_MS) p.invited.delete(id);
    if (p && p.members.length + p.invited.size >= PARTY_MAX && !p.invited.has(to)) throw new ApiError(409, `A party can have at most ${PARTY_MAX} pilots.`);
    if (!p) { p = { id: this.nextId++, leader: from, members: [from], invited: new Map() }; this.of.set(from, p); this.all.add(p); }
    p.invited.set(to, now);
    return p;
  }

  /** Accepts a leader's invitation, leaving any party the pilot was in. */
  accept(id: string, leader: string, now = Date.now()): Party {
    const p = this.of.get(leader), at = p?.invited.get(id);
    if (!p || p.leader !== leader || at === undefined || now - at >= INVITE_MS) throw new ApiError(404, 'That invitation is no longer open.');
    if (p.members.length >= PARTY_MAX) throw new ApiError(409, 'That party is full.');
    if (this.of.get(id) !== p) this.leave(id);
    p.invited.delete(id);
    if (!p.members.includes(id)) p.members.push(id);
    this.of.set(id, p);
    this.away.delete(id);
    return p;
  }

  decline(id: string, leader: string): Party | null {
    const p = this.of.get(leader);
    if (!p?.invited.delete(id)) return null;
    this.tidy(p);
    return p;
  }

  /** Leaves the party. The longest-standing member takes over from a leader who goes. Returns those left behind. */
  leave(id: string): string[] {
    const p = this.of.get(id);
    if (!p) return [];
    p.members = p.members.filter((m) => m !== id);
    this.of.delete(id);
    this.away.delete(id);
    if (p.leader === id && p.members.length) p.leader = p.members[0];
    const rest = [...p.members];
    this.tidy(p);
    return rest;
  }

  kick(leader: string, id: string): string[] {
    const p = this.of.get(leader);
    if (!p || p.leader !== leader) throw new ApiError(403, 'Only the party leader can remove pilots.');
    if (id === leader) throw new ApiError(400, 'Use Leave to leave the party yourself.');
    if (p.invited.delete(id)) { this.tidy(p); return [...p.members]; }
    if (!p.members.includes(id)) throw new ApiError(404, 'That pilot is not in your party.');
    this.leave(id);
    return [...p.members];
  }

  /** A party of one with nobody invited is no party. */
  private tidy(p: Party): void {
    if (p.members.length > 1 || (p.members.length === 1 && p.invited.size > 0)) return;
    for (const m of p.members) { this.of.delete(m); this.away.delete(m); }
    this.all.delete(p);
  }

  /** Called regularly with who is connected: stale invitations lapse, and members gone too long are dropped. Returns everyone whose party changed. */
  sweep(online: (id: string) => boolean, now = Date.now()): string[] {
    const changed = new Set<string>();
    for (const p of [...this.all]) {
      for (const [id, at] of p.invited) if (now - at >= INVITE_MS) { p.invited.delete(id); changed.add(id); for (const m of p.members) changed.add(m); }
      for (const m of [...p.members]) {
        if (online(m)) { this.away.delete(m); continue; }
        const since = this.away.get(m) ?? now;
        this.away.set(m, since);
        if (now - since >= ABSENT_MS) { changed.add(m); for (const o of this.leave(m)) changed.add(o); }
      }
      this.tidy(p);
    }
    return [...changed];
  }

  count(): number { return this.all.size; }
}
