// Text chat rules: what is passed on, what is masked, what is refused, and how often a pilot may speak.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CHAT_MAX, CHAT_NOTES, ChatLimiter, hasPrivateInfo, isThreat, maskProfanity, maskSlurs, moderate, tidy } from '../src/shared/chat.ts';
import { UPDATES } from '../src/client/updates.ts';

const passes = (s: string): void => { const v = moderate(s); assert.ok(v.ok && v.text === s, `passes unchanged: ${s} -> ${JSON.stringify(v)}`); };
const masked = (s: string): void => { const v = moderate(s); assert.ok(v.ok && v.text !== s && v.text.includes('****'), `masked: ${s} -> ${JSON.stringify(v)}`); };
const refused = (s: string, why: string): void => { const v = moderate(s); assert.ok(!v.ok && v.why === why, `${why}: ${s} -> ${JSON.stringify(v)}`); };

test('chat: ordinary talk, swearing, jokes and trash talk pass untouched', () => {
  for (const s of [
    'gg wp', 'nice shot!', 'lol get wrecked noob', 'what the fuck was that', 'holy shit that was close', 'you suck so bad', 'damn this bitch is fast',
    'i am going to kill you', 'you are so dead', 'im coming for you', 'gonna bomb your base into the ground', 'shoot him down!!', 'kill them all',
    'i will find you and destroy you', 'swat them out of the sky', 'eat my missiles', 'ur trash kid', 'that was a dick move', 'stop camping the runway asshole',
    'cover me, 2 tanks on the road', '3 bandits at the airbase, 1 km out', 'score is 12-3', 'i have 4500 coins', 'meet at the 2 islands', 'ok gg ez no re',
    'my ping is 120', 'top speed 2200', 'who wants to 1v1', 'I need 200 more xp', 'see you in 5 minutes', '¡vamos! ñandú', '日本語も大丈夫',
  ]) passes(s);
});

test('chat: ordinary words that merely resemble slurs are left alone', () => {
  for (const s of [
    'the raccoon stole my bombs', 'a tycoon bought the cocoon', 'spicy chicken tonight', 'I flew from Niger to Nigeria', 'Nigerian pilots are good',
    'stop sniggering', 'a niggling doubt', 'he is niggardly with ammo', 'Japan has great planes', 'japanese zero', 'Pakistan and the Pakistani team',
    'a night knight', 'Nigel is here', 'chinking armour sounds', 'woop woop', 'go ok?', 'lets go ok', 'big german bomber', 'running gear', 'can i gg now',
    'honk honk', 'yiddish word', 'the cockpit is on fire', 'pass the class', 'assassin', 'Scunthorpe', 'snuggle', 'bigger gun', 'trigger discipline',
    'digger', 'jogger', 'only gg', 'wiggle', 'jigsaw', 'dagger', 'cooler', 'darkness', 'squawk 7700', 'kick him', 'paking lot', 'analyst', 'therapist',
  ]) passes(s);
});

test('chat: racial slurs are masked, and so are the usual ways of disguising them', () => {
  // The words are built here from pieces so that this file does not spell them out more than it must.
  const n = 'nig', hard = `${n}ger`, soft = `${n}ga`;
  for (const s of [
    hard, soft, `${hard}s`, `${soft}s`, `you ${hard}`, hard.toUpperCase(), `N${hard.slice(1)}!!`, 'n1gger', 'n!gger', 'nlgger', 'niqqer', 'ni99er', 'n1gg3r', 'nigg@',
    'niiiiggerrr', 'n i g g e r', 'n.i.g.g.e.r', 'n-i-g-g-e-r', 'n_i_g_g_a', 'ni gger', 'nig ger', 'ni gg er', 'n\u200bigger', 'nіgger', 'nigg', 'ngga', 'n1ger',
    `sand${hard}`, 'nigglet', 'chink', 'ch1nk', 'chinks', 'g00k', 'gook', 'kike', 'k1ke', 'spic', 'spics', 'coon', 'c00n', 'wetback', 'wet back', 'beaner',
    'paki', 'towelhead', 'towel head', 'raghead', 'ching chong', 'chingchong', 'jigaboo', 'porch monkey', 'f a g', 'faggot', 'f4ggot', 'c h i n k',
  ]) masked(`well ${s} then`);
  assert.equal(maskSlurs(`ok ${hard} ok`), 'ok **** ok', 'only the word itself is replaced');
  assert.equal(maskSlurs('n i g g e r lol'), '**** **** **** **** **** **** lol');
  assert.equal(maskSlurs('nothing here'), 'nothing here');
});

test('chat: real-world threats and telling someone to harm themselves are refused', () => {
  for (const s of [
    'i will kill you irl', 'im gonna find you in real life', 'irl i would stab you', 'i know where you live', 'we know where u live', 'I know your address',
    'i have your ip', 'coming to your house tonight', 'i will show up at your school', 'gonna shoot up the school', 'bomb the school tomorrow',
    'school shooting', 'i will dox you', 'doxxing him now', 'you are getting swatted, cops at your house', 'kys', 'KYS noob', 'kill yourself', 'go kill urself',
    'kill your self', 'hang yourself', 'i\'ll rape you', 'beat you after school', 'I\'m going to hurt you at your house',
  ]) { assert.ok(isThreat(s), s); refused(s, 'threat'); }
});

test('chat: personal details are refused; numbers that are part of the game are not', () => {
  for (const s of [
    'call me 555-867-5309', 'my number is (555) 867 5309', '+1 555 867 5309', '5558675309', 'text 867-5309', 'email me bob@example.com', 'bob @ gmail . com',
    'bob at gmail', 'his address is somewhere', 'he lives at 12 Oak Street', 'she lives on 4 Elm', '742 Evergreen Terrace', '1600 pennsylvania avenue',
    '12 oak st', 'her real name is Jane Doe', 'his last name is Smith', 'ip 192.168.1.20', 'ssn 123-45-6789', 'their phone number is secret',
  ]) { assert.ok(hasPrivateInfo(s), s); refused(s, 'private'); }
  for (const s of ['2 tanks on the road', '3 km down the road', '1 more on the lane', 'bombs 5 flares 3', 'room code 12345', 'at 12:30', '100%', 'v3.1 is out', '1.5 km', '9 kills 2 deaths'])
    assert.ok(!hasPrivateInfo(s), s);
});

test('chat: messages are single lines of plain text, at most 250 characters', () => {
  assert.equal(CHAT_MAX, 250);
  assert.equal(tidy('  hello \n\t world  '), 'hello world');
  assert.equal(tidy('a\u0000b\u0007c\u202ed'), 'a b c d');
  assert.equal([...tidy('x'.repeat(900))].length, 250);
  assert.equal([...tidy('😀'.repeat(400))].length, 250, 'counted in characters, not code units');
  for (const junk of [undefined, null, 7, {}, [], '', '   ', '\n\n', '\u200b\u200b']) { assert.equal(tidy(junk), ''); const v = moderate(junk); assert.ok(!v.ok && v.why === 'empty'); }
  // Markup is not special to the server: it stays text, and the page shows it as text.
  const html = '<img src=x onerror=alert(1)> <script>alert(2)</script> & "quotes"';
  passes(html);
  const page = readFileSync(new URL('../src/client/ui/chat.ts', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(page), 'the chat window never builds markup from text');
  assert.ok(/textContent/.test(page));
  assert.ok(tidy('z' + '\u0301'.repeat(60)).length <= 3, 'stacked accents are trimmed');
});

test('chat: the optional swear-word filter hides swearing and nothing else', () => {
  assert.equal(maskProfanity('what the fuck'), 'what the f***');
  assert.equal(maskProfanity('FUUUCK this shitty plane'), 'F***** this s***** plane');
  assert.equal(maskProfanity('you ass'), 'you a**');
  for (const s of ['the cockpit', 'pass the class', 'assassin', 'Scunthorpe', 'shirt', 'duck', 'hello', 'bass', 'dickens', 'gg wp']) assert.equal(maskProfanity(s), s);
});

test('chat: a pilot may send a burst of five, then one every two and a half seconds, with no repeats', () => {
  const l = new ChatLimiter();
  let t = 1_000_000;
  // Five in hand, and a little more trickles in while they are typed.
  for (let i = 0; i < 6; i++) { assert.equal(l.check(t, `m${i}`), null, `message ${i + 1}`); t += 600; }
  assert.equal(l.check(t, 'one too many'), 'fast');
  t += 2600;
  assert.equal(l.check(t, 'seven'), null);
  t += 3000;
  assert.equal(l.check(t, 'SEVEN'), 'repeat', 'the same text again, whatever the capitals');
  t += 11_000;
  assert.equal(l.check(t, 'seven'), null, 'allowed again later');
  t += 100;
  assert.equal(l.check(t, 'too soon'), 'fast', 'two messages a tenth of a second apart');
  // Hammering the key earns a pause.
  const h = new ChatLimiter();
  let n = 0;
  for (let i = 0; i < 40; i++) { if (h.check(t, `x${i}`) === null) n++; t += 100; }
  assert.ok(n <= 6, `${n} of 40 got through in four seconds`);
  assert.equal(h.check(t + 5000, 'still paused'), 'fast');
  assert.equal(h.check(t + 30_000, 'back'), null);
  // A minute of sensible chatting is never limited.
  const calm = new ChatLimiter();
  for (let i = 0; i < 20; i++) assert.equal(calm.check(t + 100_000 + i * 3000, `line ${i}`), null);
});

test('chat: every note has words for the player, and the Update Log announces chat', () => {
  for (const [k, v] of Object.entries(CHAT_NOTES)) assert.ok(v.length > 15, k);
  const i = UPDATES.findIndex((x) => x.title === 'Multiplayer Chat'), u = UPDATES[i], text = JSON.stringify(u).toLowerCase();
  assert.ok(i >= 0);
  assert.ok(Number(u.version) > Number(UPDATES[i + 1].version));
  for (const w of ['enter', 'team', 'mute', 'block', 'report', '250', 'guests']) assert.ok(text.includes(w), w);
});

test('chat: the Update Log announces the Enter, focus and button fixes', () => {
  const i = UPDATES.findIndex((x) => x.title === 'Chat Fixes'), u = UPDATES[i], text = JSON.stringify(u).toLowerCase();
  assert.equal(i, 0);
  assert.ok(Number(u.version) > Number(UPDATES[i + 1].version));
  for (const w of ['enter', 'chromebook', 'send button', 'escape', 'chat button']) assert.ok(text.includes(w), w);
});
