/** Main menu, pause menu and lobby flows (quick play, server browser, private rooms). */
import { AIRCRAFT, CLASSES, SHIP_UPGRADE_INFO, UPGRADE_CATS, UPGRADE_INFO, upgradeFits, classInfo, cleanLevels, flaresOf, gunLockRange, ownsAircraft, upgradeCost, upgradeMax, upgradedDef, type AircraftDef, type UpgradeCat } from '../../shared/aircraft.ts';
import { RANKS, rankIndex } from '../../shared/ranks.ts';
import { RankBar, RankPanel, announcePromotion } from './rank.ts';
import { MODE_NAME, PROTOCOL_VERSION, type GameMode, type RoomInfo, type ServerMessage } from '../../shared/protocol.ts';
import { liveRetryMs, liveView, rankModes, type Popularity } from '../../shared/popularity.ts';
import { BATTLE_MAPS, MAP_INFO, battleMap, hasSea, validMap } from '../../shared/map.ts';
import type { Game } from '../game.ts';
import { LocalLink, WsLink, modeCounts, onPromoted, onSocial, probeServer, serverUrl } from '../net.ts';
import { LESSONS, lessonsDone, resetLessons } from '../tutorial.ts';
import { onSession as onAccountSession, session as accountSession, sessionToken } from '../account.ts';
import { onProfile, profile, savedToken } from '../profile.ts';
import { AccountPanels } from './account.ts';
import { markWelcomeSeen, shouldWelcome, welcomeSeen } from '../welcome.ts';
import { SocialPanel } from './social.ts';
import { TIER_NAMES, missionText, type MissionsView } from '../../shared/missions.ts';
import { SKINS, equippedSkin, ownsSkin, skinLocked } from '../../shared/skins.ts';
import { LIVERY } from '../render/models.ts';
import { XMAS, xmasOpen } from '../../shared/xmas.ts';
import { UPDATES, latestUpdate, markUpdatesRead, updateDate, updateUnread } from '../updates.ts';
import { ACTIONS, OBJ_TOGGLES, activeKeys, defaultArrowKeys, defaultKeys, keyName, saveSettings, type Action, type ControlMode, type ObjectiveLabels, type Quality, type Settings } from '../settings.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** Wires a row of buttons into a single-choice control; returns a setter. */
function seg(id: string, value: string, onChange: (v: string) => void): (v: string) => void {
  const root = $(id);
  const set = (v: string): void => { for (const b of root.querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === v); };
  root.addEventListener('click', (e) => {
    const v = (e.target as HTMLElement).closest('button')?.dataset.v;
    if (v) { set(v); onChange(v); }
  });
  set(value);
  return set;
}

/** What the status line under the menu reports; it always mirrors the real lobby connection. */
type Conn = 'connecting' | 'waking' | 'online' | 'disconnected' | 'unreachable' | 'offline' | 'outdated' | 'updating';
class VersionError extends Error {
  kind: 'outdated' | 'updating';
  constructor(kind: 'outdated' | 'updating') {
    super(kind === 'outdated' ? 'A newer version of the game is available. Please reload the page.' : 'The game server is being updated. Please try again in a minute.');
    this.kind = kind;
  }
}

const MODE_NOTES: Record<string, string> = {
  tdm: 'Two teams; the first to 30 kills wins.', ffa: 'Everyone for themselves; the first to 15 kills wins.',
  gw: 'Two teams, 15 minutes. Destroy the enemy\'s bases and headquarters while protecting your own. Nothing is rebuilt.',
};

/** The number each upgrade category changes, as shown in the hangar (current → next level). */
const UPGRADE_STAT: Record<UpgradeCat, (d: AircraftDef) => string> = {
  engine: (d) => `${Math.round(d.turnDrag * 100)}% turn drag`,
  speed: (d) => `${Math.round(d.maxSpeed * 3.6)} km/h`,
  accel: (d) => `${d.accel.toFixed(1)} m/s²`,
  agility: (d) => `${Math.round(d.pitchRate * 57.3)}°/s`,
  armor: (d) => `${d.hp} hull`,
  guns: (d) => `${d.gun.damage.toFixed(1)} dmg · ${d.gun.ammo} rds`,
  missiles: (d) => `${d.missiles} missiles · ${d.missileReload.toFixed(1)} s re-arm`,
  bombs: (d) => `${d.bombs} bombs · ${d.bombReload.toFixed(1)} s re-arm`,
  reload: (d) => `${d.gun.reload.toFixed(2)} s gun reload`,
  gunLock: (d) => `${gunLockRange(d).toLocaleString('en-US')} m`,
};

/** The same slots as a warship fills them. */
const SHIP_STAT: Partial<Record<UpgradeCat, (d: AircraftDef) => string>> = {
  armor: (d) => `${d.hp} hull · ${Math.round((1 - (d.ship?.armor ?? 1)) * 100)}% of gunfire stopped`,
  missiles: (d) => `${d.missiles} missiles`,
  reload: (d) => `${d.missileReload.toFixed(1)} s a launcher`,
  guns: (d) => `${d.gun.damage.toFixed(1)} a round · ${Math.round(d.ship?.shell.damage ?? 0)} a shell`,
  speed: (d) => `${Math.round(d.maxSpeed * 1.944)} knots`,
  gunLock: (d) => `${(d.ship?.lockRange ?? 0).toLocaleString('en-US')} m`,
};
const upInfo = (d: AircraftDef, cat: UpgradeCat): { name: string; desc: string } => (d.ship ? SHIP_UPGRADE_INFO[cat] : undefined) ?? UPGRADE_INFO[cat];
const upStat = (d: AircraftDef, cat: UpgradeCat): string => ((d.ship ? SHIP_STAT[cat] : undefined) ?? UPGRADE_STAT[cat])(d);

export class Menu {
  private game: Game;
  private s: Settings;
  private root = $('menu');
  private link: WsLink | null = null;
  private connecting = false;
  private op = 0;
  private createMode = 'tdm';
  private createMap = 0;
  private createVis = 'private';
  private createBots = 'on';
  private busyNow = false;
  private answer: ((ok: boolean) => void) | null = null;
  private lobbying: Promise<WsLink> | null = null;
  private quiet = false;
  /** The link currently carrying a match (its `hello` has been said; saying it again would be wrong mid-match). */
  private playing: WsLink | null = null;
  private setCamera: (v: string) => void = () => { /* set in the constructor */ };
  private rankBar!: RankBar; private ranks!: RankPanel;
  private capture: ((e: KeyboardEvent) => void) | null = null;
  private conn: Conn = 'connecting';
  private skinPick = 0; private skinFor = '';
  /** The aircraft on show in the Hangar; it may be one the pilot has not unlocked, unlike `s.aircraft`. */
  private view = 0;
  private classFilter = 'all';
  private missions: MissionsView | null = null; private missionsAt = 0; private asked = false;
  private pilots = -1;
  private retryTimer = 0;
  private updateTimer = 0;
  private cancelled = false;
  private accounts: AccountPanels;
  private social: SocialPanel;

  constructor(game: Game, settings: Settings) {
    this.game = game;
    this.s = settings;
    const save = (): void => { saveSettings(this.s); this.game.applySettings(); };

    const name = $<HTMLInputElement>('name');
    name.value = this.s.name;
    name.addEventListener('change', () => {
      if (name.disabled) return;
      this.s.name = name.value.replace(/\s+/g, ' ').trim().slice(0, 16) || this.s.name;
      name.value = this.s.name;
      saveSettings(this.s);
      $('name-note').hidden = true;
      // Tell the server straight away, so it can say whether the name is free for a guest to use.
      if (this.link?.open && !this.game.session) this.lobby(true).catch(() => { /* the status line reports it */ });
    });

    seg('quick-mode', this.s.quickMode, (v) => { this.s.quickMode = v as Settings['quickMode']; saveSettings(this.s); });
    seg('create-mode', this.createMode, (v) => { this.createMode = v; $('create-mode-note').textContent = MODE_NOTES[v] ?? ''; });
    $('create-mode-note').textContent = MODE_NOTES[this.createMode];
    const maps = $('create-map'), pm = $<HTMLSelectElement>('practice-map');
    for (const m of MAP_INFO.slice(0, BATTLE_MAPS)) {
      const b = maps.appendChild(document.createElement('button'));
      b.dataset.v = String(m.id);
      b.className = `m${m.id}`;
      b.appendChild(document.createElement('i'));
      b.append(m.name);
      const o = pm.appendChild(document.createElement('option'));
      o.value = String(m.id);
      o.textContent = m.name;
    }
    const mapNote = (): void => { $('create-map-note').textContent = `${MAP_INFO[this.createMap].blurb}${this.createVis === 'public' ? ' Public rooms move to another map after each match, by vote.' : ''}`; };
    seg('create-map', '0', (v) => { this.createMap = validMap(Number(v)); mapNote(); });
    mapNote();
    pm.value = String(this.s.practiceMap);
    pm.addEventListener('change', () => { this.s.practiceMap = battleMap(Number(pm.value)); saveSettings(this.s); });
    seg('create-vis', this.createVis, (v) => { this.createVis = v; mapNote(); });
    seg('create-bots', this.createBots, (v) => { this.createBots = v; });
    seg('set-quality', this.s.quality, (v) => { this.s.quality = v as Quality; save(); this.qualityNote(); });
    seg('set-objlabels', this.s.objLabels, (v) => { this.s.objLabels = v as ObjectiveLabels; save(); });
    seg('set-objrange', String(this.s.objRange), (v) => { this.s.objRange = Number(v); save(); });
    // Steering is offered twice (main menu and settings); both controls show the same choice.
    const steer = (v: string): void => { this.s.control = v as ControlMode; save(); setSteer(v); setControl(v); this.stopCapture(); this.buildBinds(); };
    const setSteer = seg('steer', this.s.control, steer), setControl = seg('set-control', this.s.control, steer);
    const range = (id: string, key: 'sensitivity' | 'fov' | 'volume' | 'sfxVol' | 'engineVol' | 'festiveVol' | 'chatOpacity' | 'chatSize' | 'chatSecs', fmt: (v: number) => string): void => {
      const input = $<HTMLInputElement>(id), out = $(`${id}-v`);
      input.value = String(this.s[key]);
      out.textContent = fmt(this.s[key]);
      input.addEventListener('input', () => { this.s[key] = Number(input.value); out.textContent = fmt(this.s[key]); save(); });
    };
    range('set-sens', 'sensitivity', (v) => `${v.toFixed(2)}×`);
    range('set-fov', 'fov', (v) => `${v}°`);
    range('set-vol', 'volume', (v) => `${Math.round(v * 100)}%`);
    const check = (id: string, key: 'invertY' | 'autoLevel' | 'showFps' | 'aimAssist' | 'engineOn' | 'minimap' | 'gunLock' | 'festive' | 'chat' | 'chatClean' | 'rankBar' | (typeof OBJ_TOGGLES)[number]): void => {
      const input = $<HTMLInputElement>(id);
      input.checked = this.s[key];
      input.addEventListener('change', () => { this.s[key] = input.checked; save(); });
    };
    range('set-sfx', 'sfxVol', (v) => `${Math.round(v * 100)}%`);
    range('set-engvol', 'engineVol', (v) => `${Math.round(v * 100)}%`);
    check('set-assist', 'aimAssist');
    check('set-gunlock', 'gunLock');
    for (const k of OBJ_TOGGLES) check(`set-${k.toLowerCase()}`, k);
    check('set-engine', 'engineOn');
    check('set-festive', 'festive');
    range('set-festvol', 'festiveVol', (v) => `${Math.round(v * 100)}%`);
    $('set-festvol').addEventListener('change', () => this.game.sfx.bells(2));
    check('set-invert', 'invertY');
    check('set-autolevel', 'autoLevel');
    this.setCamera = seg('set-camera', String(this.s.camera), (v) => { this.s.camera = Number(v); saveSettings(this.s); });
    check('set-minimap', 'minimap');
    check('set-fps', 'showFps');
    check('set-rankbar', 'rankBar');
    check('set-chat', 'chat');
    check('set-chatclean', 'chatClean');
    range('set-chatopacity', 'chatOpacity', (v) => `${Math.round(v * 100)}%`);
    range('set-chatsize', 'chatSize', (v) => `${v} px`);
    range('set-chatsecs', 'chatSecs', (v) => `${v} s`);
    const blocked = (): void => { const n = this.game.chat.blockedCount; $('set-chatblocked').textContent = n ? `${n} blocked player${n === 1 ? '' : 's'}` : 'No blocked players'; $<HTMLButtonElement>('set-chatunblock').disabled = n === 0; };
    $('set-chatunblock').addEventListener('click', () => { this.game.chat.unblockAll(); blocked(); });
    for (const b of document.querySelectorAll('[data-panel="settings"]')) b.addEventListener('click', blocked);
    blocked();

    this.root.addEventListener('click', (e) => {
      this.game.sfx.unlock();
      const b = (e.target as HTMLElement).closest('button');
      if (!b || !b.parentElement?.classList.contains('nav')) return;
      if (b.dataset.panel) this.openPanel(b.dataset.panel);
      else if (b.dataset.act) void this.act(b.dataset.act);
    });
    $('rooms-refresh').addEventListener('click', () => void this.refreshRooms());
    $('code-join').addEventListener('click', () => void this.joinCode($<HTMLInputElement>('code').value));
    $<HTMLInputElement>('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') void this.joinCode($<HTMLInputElement>('code').value); });
    $('create-go').addEventListener('click', () => {
      const roomName = $<HTMLInputElement>('room-name').value.trim() || `${this.pilotName()}'s room`;
      void this.enter('Creating your room…', { t: 'create', mode: this.createMode, name: roomName, pub: this.createVis === 'public', bots: this.createBots === 'on', map: this.createMap });
    });
    $('modal-ok').addEventListener('click', () => {
      if (this.busyNow) { this.op++; if (this.link !== this.playing) { this.cancelled = true; this.link?.close(); this.link = null; } }
      $('modal').hidden = true;
      this.settle(true);
    });
    $('modal-cancel').addEventListener('click', () => { $('modal').hidden = true; this.settle(false); });
    $('binds-reset').addEventListener('click', () => { Object.assign(activeKeys(this.s), this.s.control === 'arrows' ? defaultArrowKeys() : defaultKeys()); saveSettings(this.s); this.buildBinds(); });
    $('lessons-reset').addEventListener('click', () => { resetLessons(); this.buildLessons(); });
    this.rankBar = new RankBar($('menu-rank'));
    $('menu-rank').addEventListener('click', () => this.openPanel('ranks'));
    this.ranks = new RankPanel({ online: (label, msg, reply) => this.online(label, msg, reply), callsign: () => this.s.name });
    onPromoted((m) => announcePromotion(m, () => this.game.sfx.promotion()));
    onProfile(() => this.showProfile(true));
    this.accounts = new AccountPanels({
      relink: () => { if (!this.game.session) this.lobby(true).catch(() => { /* reported on the status line */ }); },
      alert: (text) => this.alert(text), ask: (text, yes) => this.ask(text, yes), callsign: () => this.s.name,
      openRanks: () => this.openPanel('ranks'),
    });
    this.social = new SocialPanel({
      alert: (text) => this.alert(text), ask: (text, yes) => this.ask(text, yes), flying: () => !!this.game.session,
      openAccount: () => this.openPanel('account'),
      joinFriend: (name) => { if (!this.game.session) void this.enter(`Joining ${name}'s match…`, { t: 'joinFriend', name }); else this.alert('Leave your current match first.'); },
    });
    // The squadron boards live with the squadrons; the Leaderboards panel points the way.
    const toSquads = $('lb-board').appendChild(document.createElement('button'));
    toSquads.textContent = 'Squadrons ›';
    toSquads.addEventListener('click', () => { this.openPanel('social'); this.social.showTop(); });
    onSocial((m) => {
      if (m.t === 'social') { this.social.nudge(m.k, m.from); return; }
      // The party leader has entered a match: follow from the menu, never out of a match already being flown.
      if (!this.game.session && !this.busyNow) void this.enter(`Following ${m.by} into a match…`, { t: 'join', code: m.code });
    });
    setInterval(() => this.tickMissions(), 20_000);
    addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.game.session || !$('modal').hidden) return;
      if (this.root.hidden) this.game.pause(); else { this.hide(); this.game.resume(); }
    });

    seg('hangar-tab', 'upgrades', (v) => { $('hangar-upgrades').hidden = v !== 'upgrades'; $('hangar-paint').hidden = v !== 'paint'; this.previewSkin(); });
    $('skin-go').addEventListener('click', () => void this.paint());
    $('unlock-go').addEventListener('click', () => void this.unlock());
    $('testfly-go').addEventListener('click', () => this.practice(this.view));
    this.buildEvent();
    this.buildUpdates();
    this.buildAircraft();
    this.buildBinds();
    this.showProfile();
    this.qualityNote();
    $('server-status').addEventListener('click', () => { if (this.conn === 'outdated') { const u = new URL(location.href); u.searchParams.set('u', String(Math.floor(Date.now() / 1000))); location.replace(u.toString()); } else if (this.conn !== 'online') this.stayOnline(); });
    addEventListener('online', () => this.stayOnline());
    addEventListener('offline', () => { if (!this.link?.open) this.setConn('offline'); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.stayOnline(); });
    setInterval(() => { if (!this.root.hidden && !this.game.session && document.visibilityState === 'visible') this.stayOnline(); }, 30_000);
    // Live popularity: asked for as the game loads, then every 15 seconds while the main menu is on screen.
    $('nav-dev').addEventListener('click', () => void this.act('dev'));
    $('live-list').addEventListener('click', (e) => { const m = (e.target as HTMLElement).closest('button')?.dataset.mode; if (m) void this.joinMode(m as GameMode); });
    $('live-retry').addEventListener('click', () => void this.refreshLive(true));
    document.addEventListener('visibilitychange', () => void this.refreshLive());
    addEventListener('online', () => void this.refreshLive(true));
    void this.refreshLive();
    this.stayOnline();
    this.game.onSessionEnd = (reason) => this.showMain(reason);
    this.game.onPause = () => this.showPause();

    const room = new URLSearchParams(location.search).get('room');
    if (room) {
      $<HTMLInputElement>('code').value = room.toUpperCase().slice(0, 5);
      this.openPanel('browser');
      void this.joinCode(room);
    }
    this.welcome(!!room);
    this.whatsNew(!!room);
  }

  /** Invites a pilot who is not signed in to create an account: once per browser, and never again after an answer. */
  private welcome(joining: boolean): void {
    const box = $('welcome'), close = (): void => { box.hidden = true; };
    const seen = (): void => { markWelcomeSeen(); close(); };
    const form = (tab: 'login' | 'register'): void => { close(); this.openPanel('account'); this.accounts.start(tab); };
    $('welcome-create').addEventListener('click', () => form('register'));
    $('welcome-login').addEventListener('click', () => form('login'));
    // A guest who has answered sees what is new next; someone on their way to the account form is left to it.
    $('welcome-guest').addEventListener('click', () => { seen(); this.whatsNew(false); });
    // Whoever has signed in knows about accounts: logging out later does not bring the invitation back.
    onAccountSession((why) => { if (why === 'in') seen(); });
    if (accountSession()) markWelcomeSeen();
    if (!shouldWelcome({ signedIn: !!accountSession(), seen: welcomeSeen(), accounts: !!serverUrl() && profile()?.accounts !== false, joining })) return;
    box.hidden = false;
    $('welcome-create').focus();
  }

  /** The name shown on this pilot's aircraft: the account's username when signed in, else the guest callsign. */
  private pilotName(): string { return accountSession()?.name ?? this.s.name; }

  // ---- visibility -------------------------------------------------------------------------

  showMain(message?: string): void {
    this.playing = null;
    if (this.link && !this.link.open && !this.connecting) { this.link.close(); this.link = null; }
    this.root.hidden = false;
    this.root.classList.remove('paused');
    $('nav-main').hidden = false;
    $('nav-pause').hidden = true;
    $('name-field').hidden = false;
    this.buildLessons();
    this.openPanel('');
    this.previewSkin();
    if (message) this.alert(message);
    this.stayOnline();
    void this.refreshLive();
  }

  showPause(): void {
    this.root.hidden = false;
    this.root.classList.add('paused');
    $('nav-main').hidden = true;
    $('nav-pause').hidden = false;
    $('name-field').hidden = true;
    $('btn-invite').hidden = !this.game.session?.inviteCode();
    $('btn-lessons').hidden = !this.game.tutorial;
    this.openPanel('');
  }

  hide(): void {
    this.root.hidden = true;
    $('welcome').hidden = true;
    $('whatsnew').hidden = true;
  }

  private openPanel(name: string): void {
    for (const p of this.root.querySelectorAll<HTMLElement>('.panel')) p.hidden = p.id !== `panel-${name}`;
    for (const b of this.root.querySelectorAll<HTMLElement>('.nav button[data-panel]')) b.classList.toggle('active', b.dataset.panel === name);
    if (name === 'browser') void this.refreshRooms();
    if (name === 'settings') this.setCamera(String(this.s.camera));
    if (name === 'aircraft') this.showAircraft();
    if (name === 'training') this.buildLessons();
    if (name === 'event') this.showEvent();
    if (name === 'updates') this.readUpdates();
    if (name === 'ranks') this.ranks.show();
    this.accounts?.open(name);
    this.social?.open(name);
    this.previewSkin();
    this.stopCapture();
  }

  /** The Flight School panel: every lesson with its tick, and a button to start, continue or replay. */
  private buildLessons(): void {
    const done = lessonsDone(), list = $('lessons'), next = LESSONS.findIndex((l) => !done.has(l.id)), now = this.game.tutorial?.current ?? -1;
    list.replaceChildren();
    LESSONS.forEach((l, i) => {
      const row = list.appendChild(document.createElement('div'));
      row.className = done.has(l.id) ? 'lesson done' : 'lesson';
      row.appendChild(document.createElement('i')).textContent = done.has(l.id) ? '✓' : String(i + 1);
      const text = row.appendChild(document.createElement('div'));
      text.appendChild(document.createElement('b')).textContent = l.name + (i === now ? '  (flying now)' : '');
      text.appendChild(document.createElement('small')).textContent = l.blurb;
      const go = row.appendChild(document.createElement('button'));
      go.textContent = i === now ? 'Restart' : done.has(l.id) ? 'Replay' : 'Start';
      go.addEventListener('click', () => this.startLesson(i));
    });
    $('lessons-note').textContent = `${done.size} of ${LESSONS.length} completed`;
    $('nav-training').textContent = done.size === 0 ? 'start here' : done.size >= LESSONS.length ? '✓' : `${done.size}/${LESSONS.length}`;
    const go = $<HTMLButtonElement>('lessons-go');
    go.textContent = done.size === 0 ? 'Start Flight School' : next < 0 ? 'Fly every lesson again' : `Continue: ${LESSONS[next].name}`;
    go.onclick = () => this.startLesson(next < 0 ? 0 : next);
  }

  private startLesson(i: number): void {
    if (this.game.session && !this.game.tutorial) return;
    this.hide();
    if (this.game.tutorial) { this.game.tutorial.go(i); this.game.resume(); }
    else this.game.startTutorial(this.pilotName(), i);
  }

  private settle(ok: boolean): void {
    const a = this.answer;
    this.answer = null;
    $('modal-cancel').hidden = true;
    a?.(ok);
  }

  /** Yes/no question; resolves true when confirmed. */
  private ask(text: string, yes: string): Promise<boolean> {
    this.settle(false);
    this.busyNow = false;
    $('modal-text').textContent = text;
    $('modal-spin').hidden = true;
    $('modal-ok').textContent = yes;
    $('modal-cancel').hidden = false;
    $('modal').hidden = false;
    return new Promise((resolve) => { this.answer = resolve; });
  }

  private busy(text: string): void {
    this.settle(false);
    this.busyNow = true;
    $('modal-text').textContent = text;
    $('modal-spin').hidden = false;
    $('modal-ok').textContent = 'Cancel';
    $('modal').hidden = false;
  }

  private alert(text: string): void {
    this.settle(false);
    this.busyNow = false;
    $('modal-text').textContent = text;
    $('modal-spin').hidden = true;
    $('modal-ok').textContent = 'OK';
    $('modal').hidden = false;
  }

  // ---- actions ----------------------------------------------------------------------------

  private async act(name: string): Promise<void> {
    switch (name) {
      case 'quick':
        await this.enter('Finding a match…', { t: 'quick', mode: this.s.quickMode });
        break;
      case 'practice':
        this.practice(this.s.aircraft);
        break;
      case 'dev':
        // Shown to one account only, and answered by the server for that account only.
        (await import('./dev.ts')).openDevPanel();
        break;
      case 'resume':
        this.hide();
        this.game.resume();
        break;
      case 'leave':
        this.game.leave();
        break;
      case 'invite': {
        const code = this.game.session?.inviteCode();
        if (!code) break;
        const url = new URL(location.href);
        url.search = '';
        url.searchParams.set('room', code);
        const server = new URLSearchParams(location.search).get('server');
        if (server) url.searchParams.set('server', server);
        try {
          await navigator.clipboard.writeText(url.href);
          this.alert(`Invite link copied. Room code: ${code}`);
        } catch {
          this.alert(`Room code: ${code}\n${url.href}`);
        }
        break;
      }
    }
  }

  // ---- live popularity ----------------------------------------------------------------------

  /** The last counts the server gave and when; failed asks in a row; the ask under way; the next ask. */
  private live: Popularity | null = null; private liveAt = 0; private liveFails = 0;
  private liveAsk: AbortController | null = null; private liveTimer = 0;

  /**
   * Asks the server how many people are flying each mode: at once, then every 15 seconds while the main menu is on
   * screen, and sooner (2, 4, 8 seconds) after a failed ask. The card is up from the start and says what it is waiting
   * for; nothing is asked while the menu is not being looked at. `now`: the Retry button, which also cuts short an ask
   * that is still waiting.
   */
  private async refreshLive(now = false): Promise<void> {
    const url = serverUrl();
    $('live').hidden = !url;
    if (!url || this.root.hidden || this.game.session || document.visibilityState !== 'visible') return;
    if (this.liveAsk) { if (!now) return; this.liveAsk.abort(); }
    clearTimeout(this.liveTimer);
    const ask = this.liveAsk = new AbortController();
    this.paintLive();
    // A server asleep on the free plan answers its first request only once it has woken (up to a minute or so), so
    // the first ask waits longer; one that never answered within 8 seconds is not counted on.
    const p = await modeCounts(url, this.live ? 8000 : 25_000, ask.signal);
    if (this.liveAsk !== ask) return;
    this.liveAsk = null;
    if (p) { this.live = p; this.liveAt = Date.now(); this.liveFails = 0; this.showLive(p); }
    else this.liveFails++;
    this.paintLive();
    this.liveTimer = window.setTimeout(() => void this.refreshLive(), liveRetryMs(this.liveFails));
  }

  /** The card's state: connecting, current counts, or the last counts dimmed and marked as outdated. */
  private paintLive(): void {
    const v = liveView(this.live, this.liveAt, this.liveFails, !!this.liveAsk, Date.now());
    $('live').classList.toggle('stale', v.state === 'stale');
    $('live').classList.toggle('waiting', v.state === 'waiting');
    $('live-online').textContent = v.online;
    $('live-msg').textContent = v.msg;
    $('live-note').hidden = !v.msg;
    $('live-retry').hidden = !v.retry;
  }

  private showLive(p: Popularity): void {
    const { list, top } = rankModes(p.modes), rows: HTMLElement[] = [];
    for (const x of list) {
      const row = document.createElement('div'), name = document.createElement('b'), info = document.createElement('small'), go = document.createElement('button');
      row.className = x.m === top ? 'live-row top' : 'live-row';
      name.textContent = MODE_NAME[x.m];
      if (x.m === top) { const tag = document.createElement('em'); tag.textContent = 'Most Popular'; name.append(tag); }
      info.textContent = `${x.players} player${x.players === 1 ? '' : 's'} · ${x.matches} public match${x.matches === 1 ? '' : 'es'}`;
      go.textContent = 'Join'; go.dataset.mode = x.m; go.title = `Join ${MODE_NAME[x.m]}`;
      row.append(name, info, go);
      rows.push(row);
    }
    $('live-list').replaceChildren(...rows);
  }

  /** Straight into a public match of the chosen mode. */
  private joinMode(mode: GameMode): Promise<void> {
    return mode === 'xmas' ? this.enter('Finding an escort…', { t: 'event' }) : this.enter('Finding a match…', { t: 'quick', mode });
  }

  // ---- connection ---------------------------------------------------------------------------

  private setConn(state: Conn, seconds = 0): void {
    this.conn = state;
    const text: Record<Conn, [string, string]> = {
      connecting: ['wait', 'Connecting to the multiplayer server…'],
      waking: ['wait', `Waking the multiplayer server (it sleeps when nobody is playing). About a minute… ${seconds}s`],
      online: ['ok', this.pilots >= 0 ? `Multiplayer online · ${this.pilots} pilot${this.pilots === 1 ? '' : 's'} flying` : 'Multiplayer online'],
      disconnected: ['wait', 'Connection lost. Reconnecting…'],
      unreachable: ['bad', 'Multiplayer server unreachable. Retrying automatically (click to retry now). Practice Mode works offline.'],
      offline: ['bad', 'This device is offline. Practice Mode still works.'],
      outdated: ['wait', 'A new version of the game is out. Updating automatically… (click to reload now)'],
      updating: ['wait', 'The game server is being updated. Retrying shortly…'],
    };
    const line = $('server-status');
    line.className = `status-line ${text[state][0]}${state === 'unreachable' || state === 'outdated' ? ' act' : ''}`;
    line.textContent = text[state][1];
    line.dataset.state = state;
    if (state === 'outdated') this.autoUpdate();
    else if (state === 'online') { try { sessionStorage.removeItem('pw.updates'); sessionStorage.removeItem('pw.updateAt'); } catch { /* nothing was stored */ } }
  }

  /**
   * The server is newer than this page (the game was updated while it was open, or the browser kept
   * an old copy). The page fetches the new version by itself: never out of a match or a practice
   * flight, and only a few times, in case the new pages are still being published.
   */
  private autoUpdate(): void {
    if (this.game.session || this.updateTimer) return;
    let last = 0, n = 0;
    try { last = Number(sessionStorage.getItem('pw.updateAt')) || 0; n = Number(sessionStorage.getItem('pw.updates')) || 0; } catch { /* no storage: one try per visit */ }
    if (n >= 6) { $('server-status').textContent = 'A newer version of the game is available. Click here to reload.'; return; }
    this.updateTimer = window.setTimeout(() => {
      this.updateTimer = 0;
      if (this.game.session || this.conn !== 'outdated') return;
      try { sessionStorage.setItem('pw.updateAt', String(Date.now())); sessionStorage.setItem('pw.updates', String(n + 1)); } catch { /* as above */ }
      // A changed address makes the browser and the host fetch the page afresh instead of reusing a stored copy.
      const url = new URL(location.href);
      url.searchParams.set('u', String(Math.floor(Date.now() / 1000)));
      location.replace(url.toString());
    }, n === 0 ? 1500 : Math.max(1500, 40_000 - (Date.now() - last)));
  }

  /** Makes sure the lobby connection is up (or being retried) and the status line says so. */
  private stayOnline(): void {
    clearTimeout(this.retryTimer);
    if (this.link?.open) {
      this.setConn('online');
      if (this.link !== this.playing) this.watch(this.link);
      void this.countPilots();
      return;
    }
    if (this.conn === 'outdated') this.autoUpdate();
    if (this.lobbying || this.conn === 'outdated') return;
    if (navigator.onLine === false) { this.setConn('offline'); return; }
    this.lobby(true).catch(() => { /* reported on the status line; retried by the timer */ });
  }

  /** A lobby connection that drops is reported and re-established without the player doing anything. */
  private watch(link: WsLink): void {
    link.onStatus = (st) => {
      if (st !== 'closed' || this.link !== link) return;
      this.link = null;
      this.setConn('disconnected');
      clearTimeout(this.retryTimer);
      this.retryTimer = window.setTimeout(() => this.stayOnline(), 1500);
    };
  }

  private async countPilots(): Promise<void> {
    const url = serverUrl();
    const h = url ? await probeServer(url) : null;
    if (!h?.ok) return;
    this.pilots = h.players;
    if (this.conn === 'online') this.setConn('online');
  }

  /** Opens (or reuses) the lobby connection and introduces this player to the server. */
  private lobby(quiet = false): Promise<WsLink> {
    if (!quiet) this.quiet = false;
    if (!this.lobbying) {
      this.quiet = quiet;
      clearTimeout(this.retryTimer);
      if (this.conn !== 'waking' && !this.link?.open) this.setConn(this.conn === 'disconnected' ? 'disconnected' : 'connecting');
      this.lobbying = this.openLobby().then((link) => {
        this.setConn('online');
        if (link !== this.playing) this.watch(link);
        void this.countPilots();
        return link;
      }, (e: unknown) => {
        const kind = e instanceof VersionError ? e.kind : this.cancelled ? 'connecting' : navigator.onLine === false ? 'offline' : 'unreachable';
        this.setConn(kind);
        // Recoverable failures are retried: quickly after a cancel, otherwise every 15 s (10 s during a server update).
        if (kind !== 'outdated') this.retryTimer = window.setTimeout(() => this.stayOnline(), this.cancelled ? 1200 : kind === 'updating' ? 10_000 : 15_000);
        this.cancelled = false;
        throw e;
      }).finally(() => { this.lobbying = null; });
    }
    return this.lobbying;
  }

  private async openLobby(): Promise<WsLink> {
    const url = serverUrl();
    if (!url) throw new Error('Online play has not been set up yet. Practice Mode works offline.');
    let link = this.link;
    if (link && link.open && link === this.playing) return link;
    if (!link || !link.open) {
      link = new WsLink(url);
      this.link = link;
      this.connecting = true;
      try {
        const l = link;
        await l.connect((stage, seconds) => {
          if (this.link !== l) return;
          this.setConn(stage, seconds);
          if (stage === 'waking' && !this.quiet) this.busy(`Waking up the server. It sleeps when nobody is playing, so this can take about a minute… ${seconds}s`);
        });
      } catch {
        link.close();
        if (this.link === link) this.link = null;
        throw new Error(navigator.onLine === false ? 'This device is offline. Practice Mode still works.'
          : 'Could not reach the multiplayer server. The game keeps retrying in the background. Practice Mode works offline.');
      } finally {
        this.connecting = false;
      }
    }
    // The signed save is how the server recognises a returning player: no account, nothing to type.
    const hello = await link.request({ t: 'hello', name: this.s.name, aircraft: this.s.aircraft, save: savedToken(), tok: sessionToken() || undefined }, 'hello');
    if (hello.t === 'hello' && hello.v !== PROTOCOL_VERSION) throw new VersionError(hello.v > PROTOCOL_VERSION ? 'outdated' : 'updating');
    return link;
  }

  /** Runs a lobby request behind a "please wait" dialog; resolves null if it failed or was cancelled. */
  private async online(label: string, msg: Record<string, unknown>, reply: string): Promise<ServerMessage | null> {
    const op = ++this.op;
    this.busy(label);
    try {
      const link = await this.lobby();
      const r = await link.request(msg, reply);
      if (op !== this.op) return null;
      $('modal').hidden = true;
      return r;
    } catch (e) {
      if (op === this.op) this.alert(e instanceof Error ? e.message : 'Something went wrong.');
      return null;
    }
  }

  private async enter(label: string, msg: Record<string, unknown>): Promise<void> {
    const w = await this.online(label, msg, 'welcome');
    if (w?.t !== 'welcome' || !this.link?.open) return;
    this.hide();
    this.playing = this.link;
    this.game.start(this.link, w);
  }

  private async joinCode(raw: string): Promise<void> {
    const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    if (code.length !== 5) { this.alert('Room codes are 5 letters or numbers.'); return; }
    await this.enter(`Joining room ${code}…`, { t: 'join', code });
  }

  private async refreshRooms(): Promise<void> {
    const r = await this.online('Loading rooms…', { t: 'list' }, 'rooms');
    if (r?.t !== 'rooms') return;
    const body = $('rooms');
    body.replaceChildren();
    $('rooms-empty').hidden = r.rooms.length > 0;
    for (const room of r.rooms.sort((a, b) => b.players - a.players)) body.appendChild(this.roomRow(room));
  }

  private roomRow(room: RoomInfo): HTMLTableRowElement {
    const tr = document.createElement('tr');
    const cell = (text: string): void => { tr.appendChild(document.createElement('td')).textContent = text; };
    cell(room.name);
    cell(MODE_NAME[room.mode] ?? room.mode);
    const map = MAP_INFO[validMap(room.map)], td = tr.appendChild(document.createElement('td'));
    td.appendChild(document.createElement('i')).className = `chip m${map.id}`;
    td.append(map.name);
    cell(`${room.players} / ${room.max}${room.bots ? ` + ${room.bots} AI` : ''}`);
    const left = Math.ceil(room.timeLeft / 1000);
    cell(room.phase === 'playing' ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left` : room.phase === 'ended' ? 'Results' : 'Waiting');
    const btn = document.createElement('button');
    btn.className = 'small';
    btn.textContent = room.players >= room.max ? 'Full' : 'Join';
    btn.disabled = room.players >= room.max;
    btn.addEventListener('click', () => void this.enter(`Joining ${room.name}…`, { t: 'join', code: room.code }));
    tr.appendChild(document.createElement('td')).appendChild(btn);
    return tr;
  }

  // ---- hangar and settings ----------------------------------------------------------------

  /** Starts Practice Mode in any aircraft: the range is where locked aircraft can be tried before buying. */
  private practice(aircraft: number): void {
    if (this.game.session) return;
    // A warship needs a sea: over a land map the range moves to the Archipelago for the session.
    const map = AIRCRAFT[aircraft]?.ship && !hasSea(this.s.practiceMap) ? 0 : this.s.practiceMap;
    const link = new LocalLink(this.pilotName(), aircraft, false, map);
    this.hide();
    this.game.start(link, { t: 'welcome', id: link.playerId, token: '', code: '', name: 'Practice Range', mode: 'practice', isPublic: false, map });
  }

  private owns(a: AircraftDef): boolean { return ownsAircraft(a, profile()?.air); }

  private buildAircraft(): void {
    const tabs = $('hangar-class');
    for (const [v, label] of [['all', 'All'], ...CLASSES.map((c) => [c.id, c.plural])] as [string, string][]) {
      const b = tabs.appendChild(document.createElement('button'));
      b.dataset.v = v;
      b.textContent = label;
    }
    seg('hangar-class', 'all', (v) => { this.classFilter = v; this.showCards(); });
    const list = $('aircraft-list');
    for (const a of AIRCRAFT) {
      const b = document.createElement('button');
      b.dataset.id = String(a.id);
      b.textContent = a.name;
      b.appendChild(document.createElement('small')).textContent = a.role;
      b.appendChild(document.createElement('small')).className = 'tag';
      b.addEventListener('click', () => this.pickAircraft(a.id));
      list.appendChild(b);
    }
    if (!this.owns(AIRCRAFT[this.s.aircraft])) this.s.aircraft = 0;
    this.pickAircraft(this.s.aircraft, true);
  }

  /** Marks every card: which aircraft is on show, which one the pilot flies, and what the locked ones cost. */
  private showCards(): void {
    for (const b of $('aircraft-list').querySelectorAll('button')) {
      const a = AIRCRAFT[Number(b.dataset.id)], own = this.owns(a);
      // A secret aircraft is not listed until it is owned.
      b.hidden = (this.classFilter !== 'all' && a.cls !== this.classFilter) || (!!a.secret && !own);
      b.classList.toggle('on', a.id === this.view);
      b.classList.toggle('locked', !own);
      b.classList.toggle('flying', a.id === this.s.aircraft);
      b.classList.toggle('event', !!a.event);
      b.querySelector('.tag')!.textContent = a.id === this.s.aircraft ? 'Flying' : a.event ? (own ? a.event : 'Event reward') : own ? '' : `${a.price} coins`;
    }
  }

  private pickAircraft(id: number, initial = false): void {
    const a = AIRCRAFT[id], own = this.owns(a), practising = this.game.session?.practice === true;
    this.view = id;
    if (own) this.s.aircraft = id;
    this.showAircraft();
    if (initial) return;
    if (own) saveSettings(this.s);
    // Online only an unlocked aircraft may be flown; on the practice range anything goes.
    if (this.game.session && (own || practising)) this.game.session.setAircraft(id);
    this.previewSkin();
  }

  /** Everything the Hangar says about the aircraft on show, compared with the one the pilot flies. */
  private showAircraft(): void {
    const a = AIRCRAFT[this.view], mine = AIRCRAFT[this.s.aircraft], own = this.owns(a), p = profile(), cls = classInfo(a.cls);
    const practising = this.game.session?.practice === true;
    this.showCards();
    $('nav-aircraft').textContent = mine.name;
    const info = $('aircraft-info');
    info.replaceChildren();
    info.appendChild(document.createElement('h3')).textContent = `${a.name} · ${a.role}`;
    if (a.event) { const badge = info.appendChild(document.createElement('div')); badge.className = 'event-badge'; badge.textContent = `★ ${a.event.toUpperCase()} · EVENT EXCLUSIVE`; }
    const trait = info.appendChild(document.createElement('div'));
    trait.className = 'trait';
    trait.textContent = `${cls.name} · ${cls.trait}`;
    if (a.perk) { const perk = info.appendChild(document.createElement('div')); perk.className = 'trait perk'; perk.textContent = `★ ${a.perk}`; }
    info.appendChild(document.createElement('p')).textContent =
      a.blurb + (a.ship ? ' Warships sail in Team Deathmatch, Ground War and Practice on the two island maps, launched from your side\'s naval base; a side may have two crewed ships at sea at once. Anywhere else you fly the Skylance.' : '')
      + (this.game.session && (own || practising) ? ' Your choice applies the next time you respawn.' : '');
    const stats: [string, number, number][] = [
      ['Speed', a.rating.speed, mine.rating.speed], ['Agility', a.rating.agility, mine.rating.agility],
      ['Armour', a.rating.armor, mine.rating.armor], ['Firepower', a.rating.firepower, mine.rating.firepower],
    ];
    for (const [label, v, ref] of stats) {
      const row = info.appendChild(document.createElement('div'));
      row.className = 'stat';
      row.appendChild(document.createElement('span')).textContent = label;
      const bar = row.appendChild(document.createElement('i'));
      bar.appendChild(document.createElement('b')).style.width = `${v * 10}%`;
      if (a !== mine) { const tick = bar.appendChild(document.createElement('u')); tick.style.left = `${ref * 10}%`; tick.title = mine.name; }
    }
    // Exact figures with upgrades applied, and the difference from the aircraft being flown.
    const now = upgradedDef(a, p?.up[a.key]), ref = upgradedDef(mine, p?.up[mine.key]);
    const nums = info.appendChild(document.createElement('div'));
    nums.className = 'nums';
    const figures: [string, number, number, string][] = a.ship ? [
      ['Top speed', Math.round(now.maxSpeed * 1.944), Math.round(ref.maxSpeed * 1.944), ' knots'], ['Hull', now.hp, ref.hp, ''],
      ['Missiles', now.missiles, ref.missiles, ''], ['Shells', now.bombs, ref.bombs, ''], ['Launchers', now.pylons.length, ref.pylons.length, ''],
    ] : [
      ['Top speed', Math.round(now.maxSpeed * 3.6), Math.round(ref.maxSpeed * 3.6), ' km/h'], ['Hull', now.hp, ref.hp, ''],
      ['Missiles', now.missiles, ref.missiles, ''], ['Bombs', now.bombs, ref.bombs, ''], ['Flares', flaresOf(now), flaresOf(ref), ''],
    ];
    figures.forEach(([label, v, r, unit], i) => {
      if (i > 0) nums.append(' · ');
      nums.append(`${label} `);
      nums.appendChild(document.createElement('b')).textContent = `${v}${unit}`;
      if (a !== mine && v !== r && !a.ship === !mine.ship) {
        const d = nums.appendChild(document.createElement('span'));
        d.className = v > r ? 'up1' : 'dn1';
        d.textContent = ` ${v > r ? '+' : '−'}${Math.abs(v - r)}`;
      }
    });
    if (a !== mine) nums.append(!a.ship === !mine.ship ? `  (white marks and differences: your ${mine.name})` : `  (white marks: your ${mine.name})`);
    // What the pilot has done in this aircraft in online matches, as the server recorded it.
    const rec = p?.pa?.[a.key], record = info.appendChild(document.createElement('div'));
    record.className = 'nums record';
    record.textContent = rec && rec.some((v) => v > 0)
      ? `Your record in the ${a.name}: ${rec[0]} kills · shot down ${rec[1]} times · ${rec[2]} ground targets · ${rec[3].toLocaleString('en-US')} XP`
      : `No online record in the ${a.name} yet.`;

    $('aircraft-lock').hidden = own;
    $('hangar-owned').hidden = !own;
    if (!own) {
      const go = $<HTMLButtonElement>('unlock-go');
      go.textContent = `Unlock · ${a.price} coins`;
      go.disabled = !p || p.coins < a.price;
      // An event reward is never sold: it is earned in its event, or not at all once that has ended.
      go.hidden = !!a.event;
      $('testfly-go').hidden = !!this.game.session;
      $('unlock-info').textContent = a.event ? (xmasOpen() ? `Not for sale. Win ${XMAS.name} once (Christmas Event on the main menu) and it is yours for good.` : `This was the reward for ${XMAS.name} (${a.event}). The event has ended; it can still be test-flown.`)
        : !p ? 'Go online once to open your pilot profile.'
          : p.coins < a.price ? `You need ${a.price - p.coins} more coins.`
            : practising ? 'You are test-flying it on the range; unlock it to fly it online.' : 'Yours for good once unlocked, whatever your rank.';
    }
    this.showUpgrades();
    this.showSkins();
  }

  private async unlock(): Promise<void> {
    const a = AIRCRAFT[this.view], p = profile();
    if (!p || this.owns(a) || a.event) return;
    if (!(await this.ask(`Unlock the ${a.name}?
${classInfo(a.cls).name} · ${a.role}
Cost: ${a.price} coins (you will have ${p.coins - a.price} left). It is yours for good.`, `Unlock for ${a.price}`))) return;
    const r = await this.online('Unlocking…', { t: 'unlock', a: a.id }, 'profile');
    if (r?.t === 'profile' && this.owns(a)) { this.game.sfx.lockOn(); this.pickAircraft(a.id); }
  }

  // ---- Christmas event ---------------------------------------------------------------------

  /** The way into the event: shown only while it is open (the server's clock has the last word on entry). */
  private buildEvent(): void {
    const open = xmasOpen(), ends = new Date(XMAS.end - 86_400_000);
    const until = `until ${ends.getUTCDate()} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][ends.getUTCMonth()]} ${ends.getUTCFullYear()}`;
    document.body.classList.toggle('xmas', open);
    $('nav-event').hidden = $('event-banner').hidden = !open;
    $('event-banner-ends').textContent = `Limited time: ${until}`;
    $('event-ends').textContent = `Limited time · ${until}`;
    $('event-rule').textContent = `A private escort is for you alone or for friends: share its room code and they can join with Server Browser › Join with Code. The reward goes to every pilot who is there at the finish and has flown the escort for at least ${XMAS.minActive} seconds. It is given once and kept for good.`;
    $('event-banner').addEventListener('click', () => this.openPanel('event'));
    $('event-go').addEventListener('click', () => void this.enter('Finding an escort…', { t: 'event' }));
    $('event-alone').addEventListener('click', () => void this.enter('Readying your escort…', { t: 'event', alone: true }));
    $('event-fly').addEventListener('click', () => this.practice(AIRCRAFT.find((a) => a.key === XMAS.reward)?.id ?? 0));
  }

  private showEvent(): void {
    const reward = AIRCRAFT.find((a) => a.key === XMAS.reward);
    $('event-own').textContent = reward && this.owns(reward) ? '✓ You own it. It is in your Hangar under Event aircraft.' : 'Bring Santa home once and it is yours for good, in every game mode.';
  }

  // ---- update log ---------------------------------------------------------------------------

  /** One update as a card: title, version, date, then what is new, improved and fixed. */
  private updateCard(u: (typeof UPDATES)[number], isNew: boolean): HTMLElement {
    const card = document.createElement('article');
    card.className = `update${u.festive ? ' festive' : ''}`;
    const head = card.appendChild(document.createElement('header'));
    head.appendChild(document.createElement('h3')).textContent = u.title;
    const ver = head.appendChild(document.createElement('span'));
    ver.className = 'ver'; ver.textContent = `v${u.version}`;
    if (isNew) { const n = head.appendChild(document.createElement('span')); n.className = 'new'; n.textContent = 'NEW'; }
    const when = head.appendChild(document.createElement('time'));
    when.dateTime = u.date; when.textContent = updateDate(u.date);
    if (u.summary) card.appendChild(document.createElement('p')).textContent = u.summary;
    for (const [label, items] of [['New features', u.features], ['Improvements', u.improvements], ['Bug fixes', u.fixes]] as [string, string[] | undefined][]) {
      if (!items?.length) continue;
      card.appendChild(document.createElement('h4')).textContent = label;
      const ul = card.appendChild(document.createElement('ul'));
      for (const item of items) ul.appendChild(document.createElement('li')).textContent = item;
    }
    return card;
  }

  private buildUpdates(): void {
    const unread = updateUnread();
    $('updates-list').replaceChildren(...UPDATES.map((u, i) => this.updateCard(u, i === 0 && unread)));
    $('updates-note').textContent = `${UPDATES.length} updates · newest first`;
    $('nav-updates').textContent = unread ? 'NEW' : '';
    $('wn-ok').addEventListener('click', () => this.closeWhatsNew());
    $('wn-more').addEventListener('click', () => { this.closeWhatsNew(); this.openPanel('updates'); });
  }

  /** The Update Log has been opened (or the card dismissed): the newest update no longer counts as unread. */
  private readUpdates(): void {
    if (!updateUnread()) return;
    markUpdatesRead();
    $('nav-updates').textContent = '';
  }

  private closeWhatsNew(): void {
    $('whatsnew').hidden = true;
    this.readUpdates();
  }

  /** Shows the newest update once to a pilot who has not seen it, after any account invitation has been answered. */
  private whatsNew(joining: boolean): void {
    if (joining || !updateUnread() || !$('welcome').hidden || !$('whatsnew').hidden || this.game.session) return;
    const u = latestUpdate();
    $('wn-kicker').textContent = `NEW UPDATE · v${u.version} · ${updateDate(u.date)}`;
    $('wn-title').textContent = u.title;
    $('wn-sub').textContent = u.summary ?? '';
    $('wn-list').replaceChildren(...(u.features ?? []).slice(0, 5).map((f) => { const li = document.createElement('li'); li.textContent = f; return li; }));
    $('whatsnew').hidden = false;
    $('wn-ok').focus();
  }

  // ---- coins and upgrades -----------------------------------------------------------------

  private showProfile(fromServer = false): void {
    const coins = profile()?.coins, xp = profile()?.stats?.xp;
    $('menu-rank').hidden = xp === undefined;
    if (xp !== undefined) this.rankBar.set(xp);
    if (!$('panel-ranks').hidden) this.ranks.show();
    $('coin-count').textContent = $('hangar-coins').textContent = coins === undefined ? '–' : String(coins);
    // A different pilot signed in on this browser may not own the aircraft that was selected.
    if (!this.owns(AIRCRAFT[this.s.aircraft])) { this.s.aircraft = 0; saveSettings(this.s); }
    this.showAircraft();
    if (fromServer) this.showMissions();
  }

  /** Daily missions card. Only ever shows what the server sent during this visit; the countdown runs on a local timer, not the device clock. */
  private showMissions(): void {
    const view = profile()?.missions, box = $('missions-list');
    if (!view) return;
    const before = this.missions;
    this.missions = view;
    this.missionsAt = performance.now();
    box.replaceChildren();
    view.list.forEach((m, i) => {
      const done = m.p >= m.goal, row = document.createElement('div');
      row.className = `mission${done ? ' done' : ''}${m.c ? ' paid' : ''}`;
      const text = document.createElement('div'), tier = document.createElement('span');
      tier.className = `tier t${m.tier}`; tier.textContent = TIER_NAMES[m.tier];
      text.append(tier, document.createElement('br'), missionText(m));
      const pay = document.createElement('div');
      pay.className = 'pay';
      if (done && !m.c) {
        const b = document.createElement('button');
        b.textContent = `Claim ${m.coins}`;
        b.addEventListener('click', () => void this.claim(i, b));
        pay.append(b);
      } else pay.textContent = m.c ? 'Claimed ✓' : `${m.coins} coins`;
      const bar = document.createElement('div'), fill = document.createElement('i'), count = document.createElement('div');
      bar.className = 'bar'; fill.style.width = `${Math.round((100 * m.p) / m.goal)}%`; bar.append(fill);
      count.className = 'count'; count.textContent = done ? (m.c ? 'Complete' : 'Complete: claim your reward') : `${m.p} / ${m.goal}`;
      row.append(text, pay, bar, count);
      box.append(row);
      // Finished while flying: say so on the HUD (the reward waits in the menu).
      const was = before?.list[i];
      if (done && !m.c && was && was.kind === m.kind && was.goal === m.goal && was.p < was.goal && this.game.session) {
        this.game.hud.notice('Daily mission complete', `${missionText(m)} · claim ${m.coins} coins in the menu`);
        this.game.sfx.lockOn();
      }
    });
    this.tickMissions();
  }

  private tickMissions(): void {
    const out = $('missions-left');
    if (!this.missions) { out.textContent = this.conn === 'online' ? '' : 'needs the server'; return; }
    const left = this.missions.left - (performance.now() - this.missionsAt);
    if (left <= 0) { out.textContent = 'new missions ready'; if (this.link?.open && !this.asked) { this.asked = true; this.link.sendJson({ t: 'claim', i: -1 }); } return; }
    this.asked = false;
    const h = Math.floor(left / 3_600_000), min = Math.floor((left % 3_600_000) / 60_000);
    out.textContent = `resets in ${h > 0 ? `${h}h ` : ''}${min}m`;
  }

  private async claim(i: number, button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    try {
      const link = await this.lobby(true);
      link.sendJson({ t: 'claim', i });
      this.game.sfx.lockOn();
    } catch { button.disabled = false; }
  }

  /** Paint schemes for the selected aircraft: click one to see it on the aircraft, then buy or equip it. */
  private showSkins(): void {
    const box = $('skins'), p = profile(), a = AIRCRAFT[this.view];
    if (!box || !a) return;
    const worn = equippedSkin(p?.skins, a.key), rank = rankIndex(p?.stats?.xp ?? 0);
    if (this.skinFor !== a.key) { this.skinFor = a.key; this.skinPick = worn; }
    const livery = [`#${LIVERY[a.key][0].toString(16).padStart(6, '0')}`, `#${LIVERY[a.key][1].toString(16).padStart(6, '0')}`];
    $('paint-note').textContent = !p ? 'Go online once to open your pilot profile.' : `for the ${a.name} · looks only, no effect on performance`;
    box.replaceChildren();
    for (const sk of SKINS) {
      const b = box.appendChild(document.createElement('button')), chips = b.appendChild(document.createElement('span'));
      b.classList.toggle('on', sk.id === this.skinPick);
      b.title = sk.note;
      chips.className = 'chips';
      for (const c of sk.id === 0 ? livery : sk.colors.map((h) => `#${h.toString(16).padStart(6, '0')}`)) chips.appendChild(document.createElement('i')).style.background = c;
      b.appendChild(document.createElement('span')).textContent = sk.name;
      // A rank reward is never sold: it is simply there to wear once its rank is reached.
      const tag = b.appendChild(document.createElement('small')), own = sk.rank !== undefined ? !skinLocked(sk, rank) : ownsSkin(p?.skins, a.key, sk.id);
      tag.textContent = sk.id === worn ? 'Equipped' : own ? (sk.rank !== undefined ? 'Rank reward' : 'Owned') : sk.rank !== undefined ? `${RANKS[sk.rank].mark} ${RANKS[sk.rank].name}` : `${sk.price} coins`;
      tag.className = sk.id === worn ? 'eq' : own ? 'own' : '';
      b.addEventListener('click', () => { this.skinPick = sk.id; this.showSkins(); this.previewSkin(); });
    }
    const sk = SKINS[this.skinPick], locked = skinLocked(sk, rank), own = sk.rank !== undefined ? !locked : ownsSkin(p?.skins, a.key, sk.id), go = $<HTMLButtonElement>('skin-go');
    go.textContent = sk.id === worn ? 'Equipped' : own ? `Equip ${sk.name}` : locked ? `Reach ${RANKS[sk.rank!].name}` : `Buy ${sk.name} · ${sk.price} coins`;
    go.disabled = sk.id === worn || !p || locked || (!own && p.coins < sk.price);
    $('skin-info').textContent = sk.id === worn ? sk.note : !p ? '' : locked ? `A reward for reaching the rank of ${RANKS[sk.rank!].name}. It cannot be bought.` : !own && p.coins < sk.price ? `You need ${sk.price - p.coins} more coins.`
      : this.game.session ? `${sk.note}. Applies the next time you respawn.` : sk.note;
  }

  /**
   * Shows the selected aircraft in the picked paint scheme: circling behind the main menu, or, during
   * a match, turning on the small stage in the pause-menu Hangar.
   */
  private previewSkin(): void {
    const painting = !$('panel-aircraft').hidden && !$('hangar-paint').hidden;
    // The event panel shows what there is to win: the sleigh, circling beside it.
    if (!this.game.session && !$('panel-event').hidden) {
      this.game.clearStage();
      this.game.setPreview(true);
      this.game.setShowcase(AIRCRAFT.find((a) => a.key === XMAS.reward)?.id ?? 0, 0);
      return;
    }
    if (this.game.session) {
      if (painting && !this.root.hidden) this.game.setStage(this.view, this.skinPick); else this.game.clearStage();
      return;
    }
    this.game.clearStage();
    this.game.setPreview(painting);
    this.game.setShowcase(this.view, painting ? this.skinPick : equippedSkin(profile()?.skins, AIRCRAFT[this.view].key));
  }

  private async paint(): Promise<void> {
    const a = AIRCRAFT[this.view], sk = SKINS[this.skinPick], p = profile();
    if (!p) return;
    if (sk.rank === undefined && !ownsSkin(p.skins, a.key, sk.id)
      && !(await this.ask(`Buy the ${sk.name} paint scheme for the ${a.name}?\nIt changes how the aircraft looks, nothing else.\nCost: ${sk.price} coins (you will have ${p.coins - sk.price} left).`, `Buy for ${sk.price}`))) return;
    const r = await this.online('Painting…', { t: 'skin', a: a.id, s: sk.id }, 'profile');
    if (r?.t === 'profile') { this.game.sfx.lockOn(); this.previewSkin(); }
  }

  private showUpgrades(): void {
    const box = $('upgrades'), p = profile(), base = AIRCRAFT[this.view];
    if (!box || !base) return;
    const levels = cleanLevels(p?.up[base.key]), now = upgradedDef(base, levels);
    $('upgrade-note').textContent = !p ? 'Go online once to open your account-free pilot profile.'
      : p.persist ? `for the ${base.name}` : `for the ${base.name} · this server is not keeping long-term saves`;
    box.replaceChildren();
    UPGRADE_CATS.forEach((cat, i) => {
      // A warship is upgraded in six of the slots, under its own names.
      if (!upgradeFits(base, i)) return;
      // Gun Lock Range counts from level 1 (what every aircraft has); the rest count their purchases from 0.
      const lv = levels[i], max = upgradeMax(i), from = cat === 'gunLock' ? 1 : 0, cost = upgradeCost(lv, i), info = upInfo(base, cat);
      const row = box.appendChild(document.createElement('div'));
      row.className = 'up';
      row.title = info.desc;
      row.appendChild(document.createElement('span')).textContent = info.name;
      const pips = row.appendChild(document.createElement('i'));
      for (let n = 0; n < max + from; n++) pips.appendChild(document.createElement('b')).className = n < lv + from ? 'on' : '';
      const stat = row.appendChild(document.createElement('em'));
      stat.textContent = upStat(now, cat);
      const btn = row.appendChild(document.createElement('button'));
      btn.className = 'small';
      if (lv >= max) { btn.textContent = 'Maxed'; btn.disabled = true; return; }
      const next = levels.slice();
      next[i]++;
      const after = upStat(upgradedDef(base, next), cat);
      stat.textContent += ` → ${after}`;
      btn.textContent = `${cost} coins`;
      btn.disabled = !p || p.coins < cost;
      btn.addEventListener('click', () => void this.buy(base, i, lv + 1 + from, cost, `${upStat(now, cat)} → ${after}`));
    });
  }

  private async buy(a: AircraftDef, cat: number, level: number, cost: number, change: string): Promise<void> {
    const info = upInfo(a, UPGRADE_CATS[cat]);
    const left = (profile()?.coins ?? 0) - cost;
    if (!(await this.ask(`Upgrade ${a.name} · ${info.name} to level ${level}?\n${change}\nCost: ${cost} coins (you will have ${left} left).`, `Buy for ${cost}`))) return;
    const r = await this.online('Purchasing…', { t: 'buy', a: a.id, cat }, 'profile');
    if (r?.t === 'profile') this.game.sfx.lockOn();
  }

  // ---- key bindings -----------------------------------------------------------------------

  /** The keys of the flight controls in use: WASD flight and arrow-key flight each keep their own set. */
  private buildBinds(): void {
    const box = $('binds'), arrows = this.s.control === 'arrows', keys = activeKeys(this.s);
    $('binds-scheme').textContent = arrows ? 'Showing the keys for Arrow keys flight (the arrows fly, W and S are the throttle). WASD flight keeps its own keys.' : 'Showing the keys for WASD flight and the trackpad and mouse modes. Arrow keys flight keeps its own keys.';
    box.replaceChildren();
    for (const [id, label] of ACTIONS) {
      const row = box.appendChild(document.createElement('label'));
      row.textContent = label;
      const b = row.appendChild(document.createElement('button'));
      b.className = 'small';
      b.textContent = keyName(keys[id]);
      b.addEventListener('click', () => this.rebind(id, b));
    }
  }

  private stopCapture(): void {
    if (!this.capture) return;
    removeEventListener('keydown', this.capture, true);
    this.capture = null;
    this.buildBinds();
  }

  /** Waits for the next key press and binds it to `id`; a key already in use swaps with the old one. */
  private rebind(id: Action, button: HTMLButtonElement): void {
    this.stopCapture();
    button = [...$('binds').querySelectorAll('button')][ACTIONS.findIndex((a) => a[0] === id)] ?? button;
    button.textContent = 'Press a key…';
    button.classList.add('on');
    this.capture = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== 'Escape' && e.code) {
        const keys = activeKeys(this.s), old = keys[id];
        for (const [other] of ACTIONS) if (other !== id && keys[other] === e.code) keys[other] = old;
        keys[id] = e.code;
        saveSettings(this.s);
      }
      this.stopCapture();
    };
    addEventListener('keydown', this.capture, true);
  }

  private qualityNote(): void {
    $('quality-note').textContent = this.s.quality === 'auto' ? `Auto picked ${this.game.quality.level.toUpperCase()} for this device and adjusts resolution to hold the frame rate.` : '';
  }
}
