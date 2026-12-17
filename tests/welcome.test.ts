/** The account invitation: who is asked, and that an answer is remembered. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
const { markWelcomeSeen, shouldWelcome, welcomeSeen } = await import('../src/client/welcome.ts');

const fresh = { signedIn: false, seen: false, accounts: true, joining: false };

test('a new guest is invited once; signed-in pilots, answered browsers, account-less servers and invite links are not', () => {
  assert.equal(shouldWelcome(fresh), true);
  assert.equal(shouldWelcome({ ...fresh, signedIn: true }), false);
  assert.equal(shouldWelcome({ ...fresh, seen: true }), false);
  assert.equal(shouldWelcome({ ...fresh, accounts: false }), false);
  assert.equal(shouldWelcome({ ...fresh, joining: true }), false);
});

test('continuing as a guest is remembered, and changes nothing else that is stored', () => {
  store.clear();
  store.set('planeWarfare.save.v1', 'guest-save');
  store.set('planeWarfare.settings.v1', '{"v":2}');
  assert.equal(welcomeSeen(), false);
  markWelcomeSeen();
  assert.equal(welcomeSeen(), true);
  assert.equal(shouldWelcome({ ...fresh, seen: welcomeSeen() }), false);
  assert.equal(store.get('planeWarfare.save.v1'), 'guest-save');
  assert.equal(store.get('planeWarfare.settings.v1'), '{"v":2}');
  assert.equal(store.size, 3);
});

test('blocked storage never breaks the menu: the invitation is simply asked again', () => {
  const real = globalThis.localStorage;
  Object.assign(globalThis, { localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } });
  try {
    assert.doesNotThrow(markWelcomeSeen);
    assert.equal(welcomeSeen(), false);
  } finally { Object.assign(globalThis, { localStorage: real }); }
});
