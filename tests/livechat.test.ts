/** The chat window that never vanishes, and the Live Now card that is up from the start and never makes up counts. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { UPDATES } from '../src/client/updates.ts';
import { POPULARITY_MS, liveRetryMs, liveView, type Popularity } from '../src/shared/popularity.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const P: Popularity = { online: 7, modes: [{ m: 'tdm', players: 4, matches: 1 }, { m: 'ffa', players: 3, matches: 1 }] };

test('live now: connecting until the first answer, never a zero the server did not give', () => {
  const t = 1_000_000;
  let v = liveView(null, 0, 0, true, t);
  assert.deepEqual([v.state, v.online, v.retry], ['waiting', '', false]);
  assert.match(v.msg, /^Connecting to server/);
  v = liveView(null, 0, 3, false, t);
  assert.deepEqual([v.state, v.online, v.retry], ['waiting', '', true], 'still no count, and a Retry button');
  assert.match(v.msg, /waking up/);
  for (let f = 0; f < 10; f++) for (const asking of [true, false]) assert.ok(!/\d/.test(liveView(null, 0, f, asking, t).online), 'no number before the server answered');
});

test('live now: current counts, then the same counts marked outdated when the server stops answering', () => {
  const t = 5_000_000;
  let v = liveView(P, t, 0, false, t + 1000);
  assert.deepEqual([v.state, v.online, v.msg, v.retry], ['fresh', '7 online', '', false]);
  v = liveView(P, t, 1, false, t + 20_000);
  assert.deepEqual([v.state, v.online, v.retry], ['stale', 'Outdated', true]);
  assert.match(v.msg, /not answering.*under a minute ago/);
  assert.match(liveView(P, t, 4, true, t + 3 * 60_000).msg, /^Reconnecting.*3 minutes ago/);
  assert.match(liveView(P, t, 2, false, t + 90_000).msg, /1 minute ago/);
  // Back from a long match: the old counts are outdated until the first new answer, even before any ask has failed.
  assert.equal(liveView(P, t, 0, true, t + 10 * 60_000).state, 'stale');
});

test('live now: asks every 15 seconds, sooner after a failure', () => {
  assert.equal(POPULARITY_MS, 15_000);
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(liveRetryMs), [15_000, 2000, 4000, 8000, 15_000, 15_000]);
});

test('live now: on the page from the start, on small windows too, with a Retry button', () => {
  const html = read('index.html'), css = read('src/style.css'), menu = read('src/client/ui/menu.ts');
  const card = /<aside id="live"[^>]*>/.exec(html)?.[0] ?? '';
  assert.ok(card && !/\bhidden\b/.test(card), 'the card is not hidden until an answer comes');
  assert.match(html, /id="live-msg">Connecting to server…/);
  assert.match(html, /id="live-retry"/);
  assert.ok(!/max-height:\s*600px\)\s*\{\s*\.live\s*\{\s*display:\s*none/.test(css), 'short windows (most Chromebooks) keep the card');
  assert.ok(!/setInterval\(\(\) => void this\.refreshLive/.test(menu), 'one ask at a time, scheduled after the last one');
  assert.match(menu, /refreshLive\(true\)/, 'Retry asks at once');
});

test('chat: only messages fade; the header and Chat button never do, and only Send, Enter, Escape or ✕ close the box', () => {
  const css = read('src/style.css'), chat = read('src/client/ui/chat.ts');
  assert.ok(!/\.chat\.idle/.test(css), 'no rule fades the whole window');
  assert.ok(!/\.chat-head[^{]*\{[^}]*opacity:\s*0/.test(css), 'the header is never faded');
  assert.match(css, /\.chat-line\.fading \{ opacity: 0; \}/);
  assert.match(css, /\.chat:not\(\.live\) \.chat-line\.old \{ display: none; \}/);
  assert.match(chat, /'chat-close'/);
  assert.ok(!/outsideAt/.test(chat), 'a click elsewhere does not close the box');
});

test('chat and live now: the Update Log describes the fixes', () => {
  const i = UPDATES.findIndex((x) => x.title === 'Chat & Live Now Fixes'), u = UPDATES[i], text = JSON.stringify(u).toLowerCase();
  assert.equal(i, 0);
  assert.ok(Number(u.version) > Number(UPDATES[1].version));
  for (const w of ['chat button', 'fade', 'live now', 'connecting to server', 'retry', 'outdated', 'escape', 'chromebook']) assert.ok(text.includes(w), w);
});
