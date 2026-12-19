/**
 * Optional account: a session token kept in this browser after logging in, and the requests the
 * menu makes to the server's account and leaderboard web API. Guests never touch any of this.
 */
import type { BoardId, BoardPage, PilotCard, Span } from '../shared/boards.ts';
import { serverUrl } from './net.ts';
import { retireSave, savedToken } from './profile.ts';

const KEY = 'planeWarfare.session.v1';
export interface Signed { tok: string; name: string }
type Listener = (why: 'in' | 'out' | 'expired' | 'unavailable') => void;
const listeners: Listener[] = [];
let current: Signed | null = null;

try {
  const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Signed | null;
  if (v && typeof v.tok === 'string' && typeof v.name === 'string') current = v;
} catch { /* no stored session */ }

export function session(): Signed | null { return current; }
/** Sent with `hello`; empty for a guest. */
export function sessionToken(): string { return current?.tok ?? ''; }
export function onSession(fn: Listener): void { listeners.push(fn); }

function keep(s: Signed | null, why: Parameters<Listener>[0]): void {
  current = s;
  try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* storage unavailable: signed in for this visit only */ }
  cache.clear();
  for (const fn of listeners) fn(why);
}

/** The server said the stored session cannot be used. An ended session is forgotten; an outage is not. */
export function serverNotice(state: 'expired' | 'unavailable'): void {
  if (state === 'expired' && current) keep(null, 'expired');
  else if (state === 'unavailable') for (const fn of listeners) fn('unavailable');
}

async function call<T>(path: string, body?: Record<string, unknown>, auth = true): Promise<T> {
  const url = serverUrl();
  if (!url) throw new Error('Online play has not been set up yet.');
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(`${url.replace(/^ws/, 'http')}/api/${path}`, {
      method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctl.signal, body: body ? JSON.stringify(body) : undefined,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth && current ? { Authorization: `Bearer ${current.tok}` } : {}) },
    });
    const d = (await r.json()) as { ok?: boolean; error?: string } & T;
    if (!r.ok || !d.ok) {
      if (r.status === 401 && auth && current && path !== 'login') keep(null, 'expired');
      throw new Error(d.error || 'The server could not do that. Please try again.');
    }
    return d;
  } catch (e) {
    if (e instanceof TypeError || (e as Error).name === 'AbortError') throw new Error('Could not reach the server. Check the connection and try again.');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** One request for the developer's dashboard. The server answers it for one account only. */
export const devGet = <T>(path: string): Promise<T> => call<T>(`dev/${path}`);

/** One request to the squadron, friends and party API, as the signed-in pilot. */
export const api = <T>(path: string, body?: Record<string, unknown>): Promise<T> => call<T>(path, body);

type SignIn = { token: string; name: string; recovery?: string; migrated?: boolean };

/** Creates an account. Any guest progress on this browser is offered along; the server decides whether it moves. */
export async function register(username: string, password: string): Promise<{ recovery: string; migrated: boolean }> {
  const d = await call<SignIn>('register', { username, password, save: savedToken() }, false);
  // Only once the server confirms the move is the guest save set aside; a failure leaves it untouched.
  if (d.migrated) retireSave();
  keep({ tok: d.token, name: d.name }, 'in');
  return { recovery: d.recovery ?? '', migrated: !!d.migrated };
}

export async function login(username: string, password: string): Promise<void> {
  const d = await call<SignIn>('login', { username, password }, false);
  keep({ tok: d.token, name: d.name }, 'in');
}

export async function recover(username: string, code: string, password: string): Promise<string> {
  const d = await call<SignIn>('recover', { username, code, password }, false);
  keep({ tok: d.token, name: d.name }, 'in');
  return d.recovery ?? '';
}

export async function logout(everywhere: boolean): Promise<void> {
  try { await call('logout', { all: everywhere }); } catch { /* signed out here regardless */ }
  if (current) keep(null, 'out');
}

export const changePassword = (current_: string, password: string): Promise<unknown> => call('password', { current: current_, password });
export const newRecoveryCode = async (password: string): Promise<string> => (await call<{ recovery: string }>('recovery', { password })).recovery;

export async function deleteAccount(password: string): Promise<void> {
  await call('delete', { password });
  keep(null, 'out');
}

export interface Me { name: string; joined: number; moved: boolean; guest: { coins: number; xp: number; kills: number } | null }
/** The signed-in account, and whether this browser holds guest progress that could still be moved into it. */
export const me = (): Promise<Me> => call<Me>('me', { save: savedToken() });

/** Moves this browser's guest progress into the signed-in account (the server allows it once). */
export async function transfer(): Promise<void> {
  await call('transfer', { save: savedToken() });
  retireSave();
}

const cache = new Map<string, { at: number; data: unknown }>();
async function cached<T>(path: string, auth: boolean): Promise<T> {
  const hit = cache.get(path);
  if (hit && performance.now() - hit.at < 60_000) return hit.data as T;
  const data = await call<T>(path, undefined, auth);
  if (cache.size > 80) cache.clear();
  cache.set(path, { at: performance.now(), data });
  return data;
}

export const board = (b: BoardId, span: Span, page: number): Promise<BoardPage> => cached(`board?b=${b}&t=${span}&page=${page}`, true);
export const pilot = (name: string): Promise<PilotCard> => cached(`pilot?u=${encodeURIComponent(name)}`, false);
