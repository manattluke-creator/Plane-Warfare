/**
 * Military sites. Each site is one mesh holding all of its structures, so a site costs one draw call
 * when it is in view and nothing at all when it is behind the camera or beyond the view distance (one
 * mesh per kind of structure, spread over the whole map, could never be culled and sent every structure
 * to the graphics chip every frame). Structures never move, so their daylight is worked out when they
 * are built and they are drawn unlit. A structure that is damaged or destroyed has its own stretch of
 * the site's vertices rewritten: darker when badly damaged, a scorched, flattened wreck when destroyed.
 *
 * A site is made to stand out from the country round it: it stands on a cleared compound whose colour
 * contrasts with the map's ground, a painted band rings it in the colour of whoever holds it (blue for
 * the pilot's own side, red for the enemy, amber for anyone's), headquarters and airbases fly a banner
 * from a tall mast, and structures keep more of their colour through the haze than the terrain does.
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, PlaneGeometry,
  RingGeometry, SphereGeometry, type Material, type Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GROUND_TARGETS, MAP, SITES, type TargetType } from '../../shared/map.ts';
import { prep } from './models.ts';
import { FLAT_LIGHT, bakeDaylight, daylight } from './light.ts';
import { paving } from './world.ts';

const NAVY = 0x7f8a94, CONCRETE = 0x8f9189, OLIVE = 0x5f6b45, DARK = 0x3c4238, STEEL = 0x9aa1a8, WHITE = 0xdedcd2, CRATE = 0x8a6b43, CANVAS = 0x76804f, ROOF = 0x6b4a3a;
const H = Math.PI / 2;
/** Triangular prism lying along z with its ridge up: roofs and tents. */
const prism = (w: number, h: number, len: number, color: number, y: number, x = 0, z = 0): BufferGeometry =>
  prep(new CylinderGeometry(1, 1, len, 3, 1), color, [x, y + h / 3, z], [-H, 0, 0], [w / 1.732, 1, h / 1.5]);

const GEOMETRY: Record<TargetType, BufferGeometry> = {
  command: mergeGeometries([
    prep(new BoxGeometry(26, 9, 18), CONCRETE, [0, 4.5, 0]),
    prep(new BoxGeometry(28, 1.4, 20), 0x6f736c, [0, 9.7, 0]),
    prep(new BoxGeometry(10, 5, 9), 0x9a9c93, [-6, 12.9, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 12, 5), STEEL, [8, 16, -5]),
    prep(new CylinderGeometry(2.2, 2.2, 0.5, 8), WHITE, [8, 19, -5], [0.6, 0, 0]),
    prep(new BoxGeometry(6, 4, 1), DARK, [0, 2, -9.3]),
  ])!,
  bunker: mergeGeometries([
    prep(new BoxGeometry(22, 7, 18), CONCRETE, [0, 3.5, 0]),
    prep(new BoxGeometry(26, 1.6, 22), 0x767a72, [0, 7.8, 0]),
    prep(new BoxGeometry(7, 3.5, 7), CONCRETE, [-4, 10.3, 2]),
    prep(new BoxGeometry(10, 2.5, 1), DARK, [0, 4.2, -9.2]),
  ])!,
  hangar: mergeGeometries([
    prep(new CylinderGeometry(11, 11, 30, 8, 1, false, 0, Math.PI), 0x7d8478, [0, 0, 0], [H, 0, H]),
    prep(new BoxGeometry(16, 8, 0.8), DARK, [0, 4, -15.2]),
    prep(new BoxGeometry(22, 1.2, 0.8), STEEL, [0, 0.6, 15.2]),
  ])!,
  depot: mergeGeometries([
    prep(new BoxGeometry(22, 7, 14), 0x7b7566, [0, 3.5, 0]),
    prism(24, 4, 15, 0x5d5a52, 7),
    prep(new BoxGeometry(5, 4, 5), CRATE, [14, 2, -3]),
    prep(new BoxGeometry(4, 3, 4), 0x75603f, [14, 1.5, 3]),
  ])!,
  barracks: mergeGeometries([
    prep(new BoxGeometry(11, 4.5, 26), 0x6f7858, [0, 2.25, 0]),
    prism(12.5, 3, 27, 0x4f5740, 4.5),
    prep(new BoxGeometry(2.4, 3, 0.6), DARK, [0, 1.5, -13.2]),
  ])!,
  house: mergeGeometries([
    prep(new BoxGeometry(12, 6.5, 10), 0xc9bfa6, [0, 3.25, 0]),
    prism(13.5, 4, 11, ROOF, 6.5),
    prep(new BoxGeometry(7, 1.6, 2), 0x8d866f, [0, 0.8, -6.5]),
    prep(new BoxGeometry(2, 2.6, 0.5), DARK, [0, 1.3, -5.1]),
  ])!,
  radar: mergeGeometries([
    prep(new BoxGeometry(9, 4, 9), CONCRETE, [0, 2, 0]),
    prep(new CylinderGeometry(1, 1.4, 12, 6), STEEL, [0, 10, 0]),
    prep(new SphereGeometry(7, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2.4), WHITE, [0, 15, 3], [-1.9, 0, 0]),
  ])!,
  fuel: mergeGeometries([
    prep(new CylinderGeometry(7, 7, 9, 10), 0xcfd3d0, [0, 4.5, 0]),
    prep(new ConeGeometry(7, 2, 10), 0xa8adaa, [0, 10, 0]),
    prep(new BoxGeometry(15, 1, 1), 0xb9412f, [0, 6, 0]),
    prep(new CylinderGeometry(0.5, 0.5, 8, 5), STEEL, [9, 1, 0], [0, 0, H]),
  ])!,
  aa: mergeGeometries([
    prep(new CylinderGeometry(6.5, 7.5, 2, 8), 0x8d866f, [0, 1, 0]),
    prep(new BoxGeometry(4.5, 3, 5), OLIVE, [0, 3.5, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 9, 5), DARK, [-0.9, 7.2, -3], [-0.75, 0, 0]),
    prep(new CylinderGeometry(0.35, 0.35, 9, 5), DARK, [0.9, 7.2, -3], [-0.75, 0, 0]),
  ])!,
  tank: mergeGeometries([
    prep(new BoxGeometry(7, 2.2, 11), OLIVE, [0, 1.6, 0]),
    prep(new BoxGeometry(8, 1.2, 11.6), DARK, [0, 0.6, 0]),
    prep(new BoxGeometry(4.2, 1.8, 5), 0x6a774d, [0, 3.6, 0.8]),
    prep(new CylinderGeometry(0.4, 0.4, 7.5, 5), DARK, [0, 3.8, -4.6], [H, 0, 0]),
  ])!,
  truck: mergeGeometries([
    prep(new BoxGeometry(5, 3, 3.6), OLIVE, [0, 2.6, -3.6]),
    prep(new BoxGeometry(5.2, 3.6, 7), CANVAS, [0, 3, 2]),
    prep(new BoxGeometry(5.4, 1.1, 10.6), DARK, [0, 0.7, 0]),
  ])!,
  tower: mergeGeometries([
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [-2.4, 6, -2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [2.4, 6, -2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [-2.4, 6, 2.4]),
    prep(new BoxGeometry(0.7, 12, 0.7), 0x6b5a44, [2.4, 6, 2.4]),
    prep(new BoxGeometry(6.4, 2.6, 6.4), 0x7a6a50, [0, 13.3, 0]),
    prep(new ConeGeometry(5.4, 2.6, 4), 0x4f5740, [0, 17.6, 0], [0, Math.PI / 4, 0]),
  ])!,
  tent: mergeGeometries([
    prism(11, 5, 13, CANVAS, 0),
    prep(new BoxGeometry(2, 2.4, 0.4), DARK, [0, 1.2, -6.6]),
  ])!,
  // Vessels lie along z with the bow at -z; the waterline is at y = 0.
  ship: mergeGeometries([
    prep(new BoxGeometry(11, 5, 50), NAVY, [0, 1.6, 0]),
    prep(new ConeGeometry(5.5, 12, 4), NAVY, [0, 1.6, -31], [-H, Math.PI / 4, 0], [1, 1, 0.64]),
    prep(new BoxGeometry(11.6, 0.5, 50.6), 0x6c2f2a, [0, -0.6, 0]),
    prep(new BoxGeometry(8, 5, 14), 0xa9b0b6, [0, 6.6, 3]),
    prep(new BoxGeometry(5.5, 3.5, 7), 0xb9c0c6, [0, 10.8, 1]),
    prep(new CylinderGeometry(1.5, 1.9, 6, 8), 0x4a4f55, [0, 11.5, 9]),
    prep(new CylinderGeometry(0.3, 0.3, 11, 5), STEEL, [0, 17.5, 0]),
    prep(new BoxGeometry(5, 0.4, 0.4), STEEL, [0, 20, 0]),
    prep(new CylinderGeometry(2.6, 3, 2.2, 8), 0x8d949a, [0, 5.2, -13]),
    prep(new CylinderGeometry(0.4, 0.4, 9, 5), DARK, [0, 6, -18], [H, 0, 0]),
    prep(new CylinderGeometry(2.6, 3, 2.2, 8), 0x8d949a, [0, 5.2, 18]),
    prep(new CylinderGeometry(0.4, 0.4, 9, 5), DARK, [0, 6, 23], [H, 0, 0]),
  ])!,
  boat: mergeGeometries([
    prep(new BoxGeometry(5.5, 2.6, 19), NAVY, [0, 0.9, 0]),
    prep(new ConeGeometry(2.75, 6, 4), NAVY, [0, 0.9, -12.4], [-H, Math.PI / 4, 0], [1, 1, 0.66]),
    prep(new BoxGeometry(4, 2.6, 6), 0xb4bbc1, [0, 3.5, 1]),
    prep(new CylinderGeometry(0.2, 0.2, 5, 5), STEEL, [0, 7, 1]),
    prep(new BoxGeometry(1.6, 1.4, 1.6), DARK, [0, 2.9, -5.5]),
    prep(new CylinderGeometry(0.2, 0.2, 4, 5), DARK, [0, 3.4, -8], [H, 0, 0]),
  ])!,
};

const SHED = mergeGeometries([prep(new BoxGeometry(10, 5, 9), 0xffffff, [0, 2.5, 0]), prism(11.5, 3.2, 10, 0x9a6a55, 5)])!;
/** Who holds a site, as the pilot sees it. */
export const HELD_ENEMY = 0, HELD_FRIEND = 1, HELD_OPEN = 2;
const TINT = [new Color(1.42, 0.74, 0.68), new Color(0.72, 0.9, 1.36), new Color(1, 1, 1)];
// A site anyone may attack is banded red like an enemy's, to match its marker on the HUD: red is a target, blue is not.
const BAND = [new Color(0xe5392b), new Color(0x2f8fe8), new Color(0xe5392b)], BAND_GONE = new Color(0x6f7479);
const WRECK = new Color(0.16, 0.15, 0.14);
/** Metres past the view distance a site already in view is kept. */
export const CULL_SLACK = 300;
/** Sites that decide a battle: they fly a banner. */
const MAJOR = new Set(['hq', 'airbase', 'harbor']);

/**
 * Structures share one unlit material. Haze takes them later than it takes the terrain (it starts 60%
 * farther out and is complete only where sites stop being drawn), so a base is a dark, distinct shape on
 * a hazy hillside instead of fading into it.
 */
export const siteMaterial = new MeshBasicMaterial({ vertexColors: true });
siteMaterial.onBeforeCompile = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', `#ifdef USE_FOG
	float fogFactor = smoothstep( fogNear * 1.6, fogFar * 1.085, vFogDepth );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`);
};

/** Perceived brightness of a colour, 0..1. */
const brightness = (hex: number): number => (0.299 * ((hex >> 16) & 255) + 0.587 * ((hex >> 8) & 255) + 0.114 * (hex & 255)) / 255;
/** On pale ground (sand, snow) compounds are dark and buildings light; on dark ground the other way round. */
const paleGround = (): boolean => brightness(MAP.look.ground) > 0.6;

/** The cleared ground every site stands on, merged into one mesh. */
function floorGeometry(): BufferGeometry | null {
  const parts: BufferGeometry[] = [], color = paleGround() ? 0x5d5a52 : 0xb7af94;
  for (const s of SITES) {
    if (s.kind === 'fleet') continue;
    if (s.hx) parts.push(prep(new PlaneGeometry(s.hx * 2 + 12, s.hz * 2 + 32), color, [s.x, s.y + 0.1, s.z], [-H, 0, 0]));
    else parts.push(prep(new CircleGeometry(s.r - 2, 28), s.kind === 'village' ? 0xd3dde6 : color, [s.x, s.y + 0.1, s.z], [-H, 0, 0]));  // a village green under trodden snow
  }
  return parts.length ? bakeDaylight(mergeGeometries(parts)!) : null;
}

/**
 * Roads, the band painted round each site and the banners of the major ones, as one mesh. `spans` lists,
 * per site, the vertices that take the holder's colour.
 */
function marksGeometry(spans: [number, number][]): BufferGeometry | null {
  const parts: BufferGeometry[] = [], road = paleGround() ? 0x3f3d39 : 0x55534c;
  let n = 0;
  const add = (g: BufferGeometry): void => { parts.push(g); n += g.getAttribute('position').count; };
  for (const s of SITES) {
    spans[s.id] = [n, n];
    if (s.kind === 'fleet') continue;
    const y = s.y + 0.2;
    // The holder's colour first, so it is one run of vertices.
    if (s.hx) {
      const w = s.hx + 9, d = s.hz + 19;
      for (const sz of [-1, 1]) add(prep(new PlaneGeometry(w * 2 + 6, 6), 0xffffff, [s.x, y, s.z + sz * d], [-H, 0, 0]));
      for (const sx of [-1, 1]) add(prep(new PlaneGeometry(6, d * 2 - 6), 0xffffff, [s.x + sx * w, y, s.z], [-H, 0, 0]));
    } else if (s.kind !== 'village') add(prep(new RingGeometry(s.r - 10, s.r - 2.5, 40), 0xffffff, [s.x, y, s.z], [-H, 0, 0]));  // a village is nobody's objective: no band
    if (MAJOR.has(s.kind)) add(prep(new BoxGeometry(17, 9.5, 0.9), 0xffffff, [s.x, s.y + 41, s.z + 9], [0, H, 0]));
    spans[s.id][1] = n;
    if (MAJOR.has(s.kind)) add(prep(new BoxGeometry(1.3, 47, 1.3), 0xd9dde0, [s.x, s.y + 23.5, s.z]));
    const strip = (len: number, turn: number): void => { add(prep(new PlaneGeometry(9, len), road, [s.x, y, s.z], [-H, 0, -(s.rot + turn)])); };
    if (s.hx) {
      strip(s.hz * 2 + 30, 0);
      for (const f of [-0.5, 0, 0.5]) add(prep(new PlaneGeometry(s.hx * 2 + 10, 8), road, [s.x, y, s.z + f * s.hz * 1.6], [-H, 0, 0]));
    } else {
      strip(s.r * 2 - 30, 0);
      strip(s.r * 2 - 30, H);
    }
  }
  // Daylight goes into the colours here; the holder's colours are lit the same way when they are painted in.
  return parts.length ? bakeDaylight(mergeGeometries(parts)!) : null;
}

const lit = { r: 0, g: 0, b: 0 };

export class TargetsView {
  readonly group = new Group();
  /** Per site: its mesh and the vertex arrays behind it. */
  private sites: { mesh: Mesh; pos: Float32Array; col: Float32Array }[] = [];
  /** Target id -> first vertex of that structure in its site's mesh. */
  private first: number[] = [];
  /** 2 = intact, 1 = badly damaged, 0 = destroyed. */
  private state: number[] = GROUND_TARGETS.map(() => 2);
  private shown: boolean[] = SITES.map(() => true);
  /** Ground War: every site belongs to one side or the other. `team` is the pilot's own, or -1 where there are no sides. */
  private sides = false; private team = -1;
  private standing: number[] = SITES.map((s) => s.targets.length);
  private spans: [number, number][] = []; private marks: Mesh | null = null;
  private c = new Color();

  constructor() {
    const shedN = SHED.getAttribute('position').count, k = paleGround() ? 1.25 : 1;
    for (const s of SITES) {
      let n = 0;
      for (const id of s.targets) { this.first[id] = n; n += GEOMETRY[GROUND_TARGETS[id].type].getAttribute('position').count; }
      const pos = new Float32Array((n + s.decor.length * shedN) * 3), col = new Float32Array(pos.length), geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(pos, 3));
      geo.setAttribute('color', new BufferAttribute(col, 3));
      const mesh = new Mesh(geo, siteMaterial);
      this.sites[s.id] = { mesh, pos, col };
      for (const id of s.targets) this.apply(id);
      // Sheds and huts that cannot be destroyed.
      s.decor.forEach((d, i) => {
        if (s.kind === 'town') this.c.setRGB(0.86 * k, 0.8 * k, 0.68 * k); else this.c.setRGB(0.5 * k, 0.52 * k, 0.46 * k);
        this.put(s.id, n + i * shedN, SHED, d[0], s.y - 0.2, d[1], d[2], 1, this.c);
      });
      geo.computeBoundingSphere();
      this.group.add(mesh);
    }
    // Compound, then its markings, each a layer above the terrain (see `paving`): one draw call apiece.
    const floor = floorGeometry(), marks = marksGeometry(this.spans);
    if (floor) { const m = new Mesh(floor, paving(1)); m.frustumCulled = false; this.group.add(m); }
    if (marks) { this.marks = new Mesh(marks, paving(2)); this.marks.frustumCulled = false; this.group.add(this.marks); this.paint(); }
  }

  /**
   * Writes one building into a site's vertices: `shape` turned by `rot` about the vertical, squashed to `sy` of
   * its height, standing at (x, y, z), its colours multiplied by `tint` and by the daylight on each face.
   */
  private put(site: number, first: number, shape: BufferGeometry, x: number, y: number, z: number, rot: number, sy: number, tint: Color): void {
    const { pos, col, mesh } = this.sites[site];
    const sp = shape.getAttribute('position').array as Float32Array, sc = shape.getAttribute('color').array as Float32Array, c = Math.cos(rot), sn = Math.sin(rot);
    for (let i = 0, o = first * 3; i < sp.length; i += 9, o += 9) {
      for (let v = 0; v < 9; v += 3) {
        const lx = sp[i + v], lz = sp[i + v + 2];
        pos[o + v] = x + lx * c + lz * sn; pos[o + v + 1] = y + sp[i + v + 1] * sy; pos[o + v + 2] = z - lx * sn + lz * c;
      }
      const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2], vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz) || 1;
      daylight(nx / len, ny / len, nz / len, lit);
      for (let v = 0; v < 9; v += 3) { col[o + v] = sc[i + v] * tint.r * lit.r; col[o + v + 1] = sc[i + v + 1] * tint.g * lit.g; col[o + v + 2] = sc[i + v + 2] * tint.b * lit.b; }
    }
    mesh.geometry.getAttribute('position').needsUpdate = true;
    mesh.geometry.getAttribute('color').needsUpdate = true;
  }

  /** HELD_FRIEND, HELD_ENEMY or HELD_OPEN for whoever owns `g`, from the pilot's point of view. */
  private held(g: { team: number; side: number }): number {
    const own = this.sides ? g.side : g.team;
    return own < 0 || this.team < 0 ? HELD_OPEN : own === this.team ? HELD_FRIEND : HELD_ENEMY;
  }

  /** Colours every site's band and banner for its holder; a site with nothing left standing goes grey. */
  private paint(): void {
    if (!this.marks) return;
    const col = this.marks.geometry.getAttribute('color') as BufferAttribute;
    for (const s of SITES) {
      const [from, to] = this.spans[s.id], c = this.standing[s.id] > 0 ? BAND[this.held(s)] : BAND_GONE;
      // The band lies flat and the banner is lit as if it did: a holder's colour should read the same everywhere.
      for (let i = from; i < to; i++) col.setXYZ(i, c.r * FLAT_LIGHT.r, c.g * FLAT_LIGHT.g, c.b * FLAT_LIGHT.b);
    }
    col.needsUpdate = true;
  }

  /** Rewrites structure `id` in its current state. */
  private apply(id: number): void {
    const g = GROUND_TARGETS[id], st = this.state[id];
    if (st === 0) this.c.copy(WRECK);
    else this.c.copy(TINT[this.held(g)]).multiplyScalar(st === 1 ? 0.5 : paleGround() ? 1.22 : 1);
    this.put(g.site, this.first[id], GEOMETRY[g.type], g.x, g.y - 0.3, g.z, g.rot, st === 0 ? 0.25 : 1, this.c);
  }

  /**
   * Who holds what, as this pilot sees it. `sides`: Ground War, where everything has a side (otherwise only the
   * home bases do). `team`: the pilot's team, or -1 when there are no teams and every site is anyone's target.
   */
  setSides(sides: boolean, team = -1): void {
    if (this.sides === sides && this.team === team) return;
    this.sides = sides; this.team = team;
    for (const g of GROUND_TARGETS) this.apply(g.id);
    this.paint();
  }

  /** Frees everything; the view belongs to one map and is rebuilt for the next. */
  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      if (mesh.material !== siteMaterial) (mesh.material as Material).dispose();
    });
  }

  isAlive(id: number): boolean { return this.state[id] > 0; }

  /** `hp` is the remaining health in percent; 0 shows the wreck. */
  setHp(id: number, hp: number): void {
    const st = hp <= 0 ? 0 : hp < 50 ? 1 : 2;
    const g = GROUND_TARGETS[id];
    if (!g || this.state[id] === st) return;
    const fell = (this.state[id] > 0 ? 1 : 0) - (st > 0 ? 1 : 0);
    this.state[id] = st;
    this.apply(id);
    if (fell) { const was = this.standing[g.site]; this.standing[g.site] -= fell; if ((was > 0) !== (this.standing[g.site] > 0)) this.paint(); }
  }

  set(id: number, alive: boolean): void { this.setHp(id, alive ? 100 : 0); }

  reset(): void {
    for (const g of GROUND_TARGETS) if (this.state[g.id] !== 2) { this.state[g.id] = 2; this.apply(g.id); }
    this.standing = SITES.map((s) => s.targets.length);
    this.paint();
  }

  /**
   * Hides the sites beyond `viewDist` (call a few times a second). A site that has come into range stays
   * until it is a good way out again, so one on the edge of the view never flickers in and out.
   */
  cull(cam: Vector3, viewDist: number): void {
    for (const s of SITES) {
      const d = Math.hypot(s.x - cam.x, s.z - cam.z) - s.r - viewDist;
      this.sites[s.id].mesh.visible = this.shown[s.id] = this.shown[s.id] ? d < CULL_SLACK : d < 0;
    }
  }

  /** Sites whose structures are being drawn (for tests). */
  shownSites(): number { return this.shown.filter(Boolean).length; }
}
