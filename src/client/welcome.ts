/**
 * The one-time invitation to create an account, shown on the main menu to a pilot who is not signed in.
 * Accounts stay optional: answering "Continue as Guest" is remembered in this browser and the question
 * is not asked again. Nothing here touches the guest save or the account session.
 */
const KEY = 'planeWarfare.welcome.v1';

/** True once this browser has answered the invitation (or has been signed in to an account). */
export function welcomeSeen(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function markWelcomeSeen(): void {
  try { localStorage.setItem(KEY, '1'); } catch { /* storage unavailable: asked again next visit */ }
}

export interface WelcomeState {
  /** An account session is stored in this browser. */
  signedIn: boolean;
  seen: boolean;
  /** A game server is configured, and it has not said that it runs without accounts. */
  accounts: boolean;
  /** The page was opened from an invite link and is on its way into a match. */
  joining: boolean;
}

export function shouldWelcome(s: WelcomeState): boolean {
  return !s.signedIn && !s.seen && s.accounts && !s.joining;
}
