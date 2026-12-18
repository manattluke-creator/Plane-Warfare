/**
 * Text chat rules, shared by the server (which enforces them) and the browser (which only displays).
 * Ordinary swearing and trash talk pass. Racial and other hate slurs are masked, including the usual ways
 * of disguising them; real-world threats and personal details are refused outright.
 */

export const CHAT_MAX = 250;
export const CH_ALL = 0, CH_TEAM = 1;

/** Why a message was not sent, or another note from the server about chat. */
export type ChatNote = 'fast' | 'repeat' | 'threat' | 'private' | 'muted' | 'noteam' | 'reported';
export const CHAT_NOTES: Record<ChatNote, string> = {
  fast: 'You are sending messages too quickly. Wait a few seconds.',
  repeat: 'You just sent that message.',
  threat: 'Not sent: threats against people are not allowed.',
  private: 'Not sent: do not share personal details such as phone numbers, addresses or email.',
  muted: 'Your chat is paused for a few minutes because several players reported your messages.',
  noteam: 'This match has no teams. Use All chat.',
  reported: 'Report sent. That player is muted for you.',
};

/** One line of plain text: no control or invisible characters, single spaces, at most CHAT_MAX characters. */
export function tidy(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.slice(0, CHAT_MAX * 8)
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff\ufe00-\ufe0f]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202f\u2061-\u206f]/g, ' ')
    .replace(/([\u0300-\u036f]{2})[\u0300-\u036f]+/g, '$1')
    .replace(/\s+/g, ' ').trim();
  return [...s].slice(0, CHAT_MAX).join('').trim();
}

// ---- slurs ------------------------------------------------------------------------------------

/** Digits, symbols and look-alike letters used in place of ordinary ones. */
const LOOK: Record<string, string> = {
  0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 6: 'g', 7: 't', 8: 'b', 9: 'g', '!': 'i', '|': 'i', '@': 'a', $: 's', '+': 't', '¡': 'i',
  а: 'a', е: 'e', о: 'o', і: 'i', ї: 'i', с: 'c', р: 'p', х: 'x', у: 'y', к: 'k', ѕ: 's', ԁ: 'd', ɡ: 'g', ο: 'o', α: 'a', ε: 'e', ι: 'i', κ: 'k', ν: 'n', τ: 't', ı: 'i',
};

/** A word reduced to the letters it is meant to be read as. */
function skeleton(tok: string): string {
  // Punctuation that ends a word is punctuation, not a letter in disguise.
  const t = tok.normalize('NFKD').toLowerCase().replace(/[!|¡+$@]+$/, '');
  let out = '';
  for (const ch of t) { const m = LOOK[ch] ?? ch; if (m >= 'a' && m <= 'z' && m.length === 1) out += m; }
  return out;
}
const plain = (tok: string): string => tok.toLowerCase().replace(/[^a-z]/g, '');

/** A stem with every letter allowed to repeat; the shortest are matched as written, so "woop" is not "wop". */
const rx = (stem: string): string => (stem.length <= 3 ? stem : [...stem].map((c) => `${c}+`).join(''));
/** Slurs that are only slurs as a whole word. */
const EXACT = [
  'chink', 'chinky', 'gook', 'kike', 'kyke', 'spic', 'beaner', 'coon', 'paki', 'wog', 'kaffir', 'kaffer', 'darkie', 'darky', 'injun',
  'chinaman', 'chinamen', 'gypo', 'gyppo', 'pikey', 'honky', 'honkey', 'wop', 'dago', 'jap', 'coolie', 'squaw', 'heeb', 'hymie', 'yid',
  'redskin', 'wigger', 'wigga', 'fag', 'faggot', 'fagot', 'faggy', 'nig', 'niga', 'nigah', 'niglet', 'nignog',
];
/** Slurs with no innocent reading, matched anywhere in a word. */
const ANY = [
  'chingchong', 'wetback', 'jigaboo', 'jiggaboo', 'raghead', 'towelhead', 'porchmonkey', 'junglebunny', 'zipperhead', 'spearchucker',
  'cameljockey', 'slanteye', 'golliwog', 'faggot',
];
const EXACT_RE = new RegExp(`^(?:${EXACT.map(rx).join('|')})[sz]?$`);
const ANY_RE = new RegExp(ANY.map(rx).join('|'));
/** The n-word and its spellings: l or y for i, q for g, a missing vowel, any ending. */
const N_RE = /n+[ily]+[gq]{2,}(?:e*r|a|u+h|e+t|l+e+t|i+e)/;
const N_BARE = /^n+[ily]+[gq]{2,}s*$/;
const N_NOVOWEL = /^n+[gq]{2,}(?:e+r+|a+h?)s*$/;
const N_SINGLE = /^n+i+[gq]+e+r+s*$/;
/** Ordinary words that contain the same letters: taken out before anything is looked for. */
const spare = (sk: string): string => sk.replace(/snigger|niggard/g, '_');
/** True when `re` finds something in `j` that lies across position `cut` (a word split in two to dodge the filter). */
const across = (re: RegExp, j: string, cut: number): boolean => { const m = re.exec(j); return !!m && m.index < cut && m.index + m[0].length > cut; };

function nWord(sk: string, pl: string): boolean {
  if (N_RE.test(sk) || N_BARE.test(sk) || N_NOVOWEL.test(sk)) return true;
  // "Niger" is a country; any other spelling that reads the same is not.
  return N_SINGLE.test(sk) && !/^nigers?$/.test(pl);
}
function slur(raw: string, pl: string): boolean {
  const sk = spare(raw);
  return sk.length >= 3 && (nWord(sk, pl) || ANY_RE.test(sk) || EXACT_RE.test(sk));
}

/** `text` with every slur replaced by asterisks. Words split by spaces or punctuation to dodge the filter are caught too. */
export function maskSlurs(text: string): string {
  const parts = text.split(/(\s+)/), idx: number[] = [], sk: string[] = [], pl: string[] = [];
  for (let i = 0; i < parts.length; i += 2) { if (!parts[i]) continue; idx.push(i); sk.push(skeleton(parts[i])); pl.push(plain(parts[i])); }
  const n = idx.length, bad = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) bad[i] = slur(sk[i], pl[i]);
  // Two halves of one word: only the spellings with no innocent reading, so "go ok" stays.
  for (let i = 0; i + 1 < n; i++) {
    if (bad[i] || bad[i + 1] || !sk[i] || !sk[i + 1]) continue;
    const j = spare(sk[i]) + spare(sk[i + 1]), cut = spare(sk[i]).length;
    if (across(N_RE, j, cut) || across(ANY_RE, j, cut) || N_BARE.test(j) || N_NOVOWEL.test(j) || N_SINGLE.test(j)) bad[i] = bad[i + 1] = true;
  }
  // Letters spaced out one or two at a time.
  for (let a = 0; a < n; a++) {
    if (!sk[a] || sk[a].length > 2) continue;
    let e = a;
    while (e + 1 < n && sk[e + 1] && sk[e + 1].length <= 2) e++;
    if (e - a >= 2) {
      const whole = sk.slice(a, e + 1).join('');
      if (N_RE.test(whole) || ANY_RE.test(whole)) for (let k = a; k <= e; k++) bad[k] = true;
      for (let s = a; s <= e; s++) for (let t = s + 2; t <= Math.min(e, s + 11); t++) {
        const w = sk.slice(s, t + 1).join('');
        if (w.length === t - s + 1 && slur(w, '')) for (let k = s; k <= t; k++) bad[k] = true;
      }
    }
    a = e;
  }
  if (!bad.includes(true)) return text;
  for (let i = 0; i < n; i++) if (bad[i]) parts[idx[i]] = '****';
  return parts.join('');
}

// ---- threats and personal details --------------------------------------------------------------

const YOU = '(?:you|u|ya|ur|your|youre|him|her|them)';
const HARM = '(?:kill|murder|shoot|stab|rape|hurt|beat|jump|strangle|find|hunt|get)';
const REAL = '(?:irl|in real life|in rl|in person|at (?:your|ur|his|her|their) (?:house|school|door)|after school|outside (?:your|ur|his|her|their) (?:house|school))';
/** Threats that reach outside the game. "I will kill you" is what the game is about and is not one of them. */
const THREATS: RegExp[] = [
  new RegExp(`\\b${HARM}\\w* ${YOU}\\b.{0,40}\\b${REAL}\\b`),
  new RegExp(`\\b${REAL}\\b.{0,40}\\b${HARM}\\w* ${YOU}\\b`),
  /\b(?:i|we) (?:know|found|have|got) where (?:you|u|ur|your|he|she|they) (?:live|lives|stay|sleep|go to school)\b/,
  /\b(?:i|we) (?:know|found|have|got) (?:your|ur|his|her|their) (?:address|house|home|school|ip|location)\b/,
  /\b(?:coming|come|going|pull up|pulling up|show up|showing up|turn up) (?:to|at|up to|up at) (?:your|ur|his|her|their) (?:house|school|door)\b/,
  /\b(?:shoot|shooting|bomb|bombing|blow) (?:up )?(?:the|your|ur|my|this|our|a) school\b/,
  /\bschool shoot/,
  /\bdoxx?(?:ed|ing)? (?:you|u|ur|your|him|her|them)\b/,
  // "Swat them out of the sky" is flying; calling the police to somebody's house is not.
  /\bswatt?(?:ed|ing)?\b.{0,30}\b(?:irl|for real|house|address|police|cops)\b/,
  /\b(?:rape|raping) (?:you|u|ur|your|him|her|them)\b/,
  // Telling someone to harm themselves.
  /\b(?:kys|kill (?:yo)?ur ?sel(?:f|ves)|kill ya ?self|(?:hang|shoot|drown|neck|unalive|end) (?:yo)?ur ?self)\b/,
];
export function isThreat(text: string): boolean {
  const t = text.toLowerCase().replace(/[’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return THREATS.some((r) => r.test(t));
}

const STREET = /\b\d{1,5} ((?:[a-z0-9.]+ ){1,3})(?:street|avenue|ave|road|boulevard|blvd|drive|lane|court|circle|terrace|highway|hwy|st|rd|ln|dr)\b/g;
/** Words that put a number and "road" in the same sentence without making an address ("2 tanks on the road"). */
const NOT_STREET = new Set(['on', 'the', 'in', 'at', 'down', 'by', 'to', 'of', 'a', 'an', 'near', 'and', 'is', 'are', 'up', 'off', 'from', 'left', 'more', 'for', 'this', 'that', 'my', 'your']);
const MAIL = /[a-z0-9._%+-]+ ?@ ?[a-z0-9-]+ ?(?:\.| dot ) ?(?:com|net|org|edu|gov|io|co|us|uk|ca|au|de|fr|me|info)\b|\b[a-z0-9._-]+ ?(?:\(at\)|\[at\]| at ) ?(?:gmail|yahoo|hotmail|outlook|icloud|aol|protonmail|proton)\b/;
const PHONE = /(?:\+?\d[\s().-]{0,2}){10,}/g;
const DETAILS = /\b(?:address|phone number|cell number|mobile number|real name|full name|last name|surname) is\b|\blives? (?:at|on) \d/;

/** A phone number, email, street or internet address, or a statement of somebody's name or address. */
export function hasPrivateInfo(text: string): boolean {
  const t = text.toLowerCase();
  if (MAIL.test(t) || DETAILS.test(t.replace(/[’'`]/g, ''))) return true;
  if (/\b\d{3}-\d{2}-\d{4}\b|\b\d{3}[-.]\d{4}\b/.test(t)) return true;
  for (const m of t.matchAll(PHONE)) { const d = m[0].replace(/\D/g, '').length; if (d >= 10 && d <= 15) return true; }
  const ip = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/.exec(t);
  if (ip && ip.slice(1).every((p) => Number(p) <= 255)) return true;
  for (const m of t.replace(/[,]/g, ' ').replace(/\s+/g, ' ').matchAll(STREET)) if (!m[1].trim().split(' ').some((w) => NOT_STREET.has(w))) return true;
  return false;
}

export type Verdict = { ok: true; text: string } | { ok: false; why: 'empty' | 'threat' | 'private' };
/** What the server does with a message: refuse it, or pass it on with slurs masked. */
export function moderate(raw: unknown): Verdict {
  const text = tidy(raw);
  if (!text) return { ok: false, why: 'empty' };
  if (isThreat(text)) return { ok: false, why: 'threat' };
  if (hasPrivateInfo(text)) return { ok: false, why: 'private' };
  return { ok: true, text: maskSlurs(text) };
}

// ---- optional profanity filter (a display preference, off unless the player asks for it) -------

const PROFANE = /\b(?:f+u+c+k+\w*|f+c+k+\w*|motherf\w*|sh+i+t+\w*|bullsh\w*|b+i+t+c+h+\w*|a+s+s+h+o+l+e+s?|ass|asses|dumbass\w*|jackass\w*|smartass\w*|bastards?|cunts?|dicks?|dickhead\w*|cocks?|cocksucker\w*|pussy|pussies|piss\w*|whores?|sluts?|slutty|goddamn\w*|damn\w*|crap\w*|wtf|stfu|lmfao)\b/gi;
export function maskProfanity(text: string): string {
  return text.replace(PROFANE, (m) => m[0] + '*'.repeat(m.length - 1));
}

// ---- rate limit -------------------------------------------------------------------------------

/** One sender's allowance: five messages at once, then one every two and a half seconds; no repeats; a pause for hammering. */
export class ChatLimiter {
  private tokens = 5; private at = 0; private last = ''; private lastAt = -1e9; private strikes = 0; private until = 0;
  check(now: number, text: string): ChatNote | null {
    if (now < this.until) return 'fast';
    this.tokens = Math.min(5, this.tokens + (now - this.at) / 2500); this.at = now;
    if (this.tokens < 1 || now - this.lastAt < 500) {
      if (++this.strikes >= 4) { this.until = now + 15_000; this.strikes = 0; }
      return 'fast';
    }
    const low = text.toLowerCase();
    if (low === this.last && now - this.lastAt < 10_000) return 'repeat';
    this.tokens -= 1; this.last = low; this.lastAt = now; this.strikes = 0;
    return null;
  }
}
