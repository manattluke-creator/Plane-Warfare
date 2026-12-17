/**
 * Decides how finely each part of the ground is drawn. The simulation collides with a smooth height
 * function; the picture is flat triangles, so wherever the triangles are too coarse the visible ground
 * and the ground an aircraft actually hits drift apart. This plans a quadtree of square blocks, each
 * BLOCK x BLOCK cells: it starts coarse and keeps splitting the block whose triangles stray farthest
 * from the true height until the triangle budget is spent. Ground under military sites and runways is
 * split first wherever a structure would otherwise float or sink, so structures stand on what is drawn. Every point is covered by exactly one block.
 *
 * Pure maths (no rendering code), so tests and tools can run it.
 */
export const BLOCK = 8;
const N = BLOCK + 1;
/** Triangles wholly below this are under water (or under the far plain) and are never drawn. */
export const DROWNED = -3;

/** A spot where the drawn ground must match the true ground closely: under a structure, along the edge of a paved area. */
export interface Exact { x: number; z: number }

export interface Leaf {
  x: number; z: number; size: number; depth: number;
  /** Heights at the (BLOCK+1)² corners, row by row (z outer, x inner). */
  hs: Float32Array;
  /** Largest gap between the triangles and the true ground: anywhere in the block, and at the exact spots inside it. */
  err: number; errExact: number;
  /** Per cell: how far the true ground rises above the cell's triangles (0 where it does not). */
  up: Float32Array;
  tris: number;
  /** Edges whose neighbour is a different size, so a skirt must hide the seam: 1 = north (-z), 2 = south, 4 = west (-x), 8 = east. */
  skirt: number;
}

export interface PlanOptions {
  /** Half-width of the square of ground that is modelled, and of the part of it aircraft may fly over. */
  half: number; focus: number;
  /** Triangles to spend (skirts are extra, a few percent). */
  budget: number;
  minDepth: number; maxDepth: number;
  /** Blocks closer to the truth than this are left alone. */
  tol: number;
  exact: Exact[]; exactTol: number; exactDepth: number;
  /** Sea map: whatever lies under water is not drawn and does not count. */
  sea: boolean;
  /**
   * Raise the drawn ground by up to this much wherever the true ground would otherwise poke above it, so
   * an aircraft never strikes ground it cannot see. `level` marks the places that must stay as they are
   * (runways, the pads structures stand on), with a margin of one cell so the triangles that reach into them stay true.
   */
  lift: number; level: (x: number, z: number, margin: number) => boolean;
  /**
   * The height of the pad or plateau at a point within `margin` of one, NaN elsewhere. Corners that close to
   * level ground are drawn at its height, so the triangles that straddle its rim stay flat right up to the
   * rim and structures stand on the ground at any cell size. What that costs is a pad drawn up to one cell
   * too wide, which counts as error like any other and is refined in its turn.
   */
  flat: (x: number, z: number, margin: number) => number;
}

export interface TerrainPlan {
  leaves: Leaf[]; tris: number; half: number;
  /** Height of the drawn ground at (x, z): the triangle actually under that point. */
  surface: (x: number, z: number) => number;
}

/** Height of the two-triangle cell with corners a (x0,z0), b (x1,z0), c (x0,z1), e (x1,z1), split along b–c, at (u, v) in 0..1. */
export const cellHeight = (a: number, b: number, c: number, e: number, u: number, v: number): number =>
  (u + v <= 1 ? a + (b - a) * u + (c - a) * v : e + (c - e) * (1 - u) + (b - e) * (1 - v));

export function planTerrain(height: (x: number, z: number) => number, o: PlanOptions): TerrainPlan {
  const make = (x: number, z: number, size: number, depth: number): Leaf => {
    const s = size / BLOCK, hs = new Float32Array(N * N), near = o.exact.filter((e) => e.x >= x && e.x < x + size && e.z >= z && e.z < z + size);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const px = x + i * s, pz = z + j * s, f = o.flat(px, pz, s);
      hs[j * N + i] = f === f ? f : height(px, pz);
    }
    const up = new Float32Array(BLOCK * BLOCK);
    let err = 0, errExact = 0, tris = 0, cell = 0;
    const probe = (px: number, pz: number, drawn: number): void => {
      const h = height(px, pz);
      if (o.sea && h < DROWNED + 1 && drawn < DROWNED + 1) return;
      const d = Math.abs(h - drawn);
      if (d > err) err = d;
      if (h - drawn > up[cell]) up[cell] = h - drawn;
    };
    for (const e of near) {
      const i = Math.min(BLOCK - 1, Math.floor((e.x - x) / s)), j = Math.min(BLOCK - 1, Math.floor((e.z - z) / s));
      const d = Math.abs(height(e.x, e.z) - cellHeight(hs[j * N + i], hs[j * N + i + 1], hs[(j + 1) * N + i], hs[(j + 1) * N + i + 1], (e.x - x) / s - i, (e.z - z) / s - j));
      if (d > errExact) errExact = d;
    }
    for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const a = hs[j * N + i], b = hs[j * N + i + 1], c = hs[(j + 1) * N + i], e = hs[(j + 1) * N + i + 1];
      const x0 = x + i * s, z0 = z + j * s;
      cell = j * BLOCK + i;
      if (!(a < DROWNED && b < DROWNED && c < DROWNED)) tris++;
      if (!(b < DROWNED && c < DROWNED && e < DROWNED)) tris++;
      // The middle of the cell lies on its diagonal; the middles of its edges and of both triangles catch the rest.
      probe(x0 + s / 2, z0 + s / 2, (b + c) / 2);
      probe(x0 + s / 2, z0, (a + b) / 2);
      probe(x0, z0 + s / 2, (a + c) / 2);
      probe(x0 + s / 4, z0 + s / 4, (2 * a + b + c) / 4);
      probe(x0 + (3 * s) / 4, z0 + (3 * s) / 4, (2 * e + b + c) / 4);
      if (i === BLOCK - 1) probe(x0 + s, z0 + s / 2, (b + e) / 2);
      if (j === BLOCK - 1) probe(x0 + s / 2, z0 + s, (c + e) / 2);
    }
    return { x, z, size, depth, hs, err, errExact, up, tris, skirt: 0 };
  };

  const open: Leaf[] = [];
  const n0 = 1 << o.minDepth, size0 = (o.half * 2) / n0;
  let tris = 0;
  for (let j = 0; j < n0; j++) for (let i = 0; i < n0; i++) { const l = make(-o.half + i * size0, -o.half + j * size0, size0, o.minDepth); open.push(l); tris += l.tris; }
  // Exact areas first (they are not optional), then the worst block anywhere until the budget is spent.
  // Ground beyond the combat area is only scenery: it is refined last.
  const weight = (l: Leaf): number => (Math.max(Math.abs(l.x + l.size / 2), Math.abs(l.z + l.size / 2)) - l.size / 2 > o.focus ? 0.15 : 1);
  const must = (l: Leaf): boolean => l.errExact > o.exactTol && l.depth < o.exactDepth;
  const urgency = (l: Leaf): number => (l.err > o.tol && l.depth < o.maxDepth ? l.err * l.size * weight(l) : 0);
  for (;;) {
    let at = open.findIndex(must);
    if (at < 0) {
      if (tris >= o.budget) break;
      let best = 0;
      for (let i = 0; i < open.length; i++) { const u = urgency(open[i]); if (u > best) { best = u; at = i; } }
      if (at < 0) break;
    }
    const l = open[at], h = l.size / 2;
    open[at] = open[open.length - 1]; open.pop();
    tris -= l.tris;
    for (const [dx, dz] of [[0, 0], [h, 0], [0, h], [h, h]]) { const c = make(l.x + dx, l.z + dz, h, l.depth + 1); open.push(c); tris += c.tris; }
  }

  // Index by depth and grid position, to find neighbours and to look a point up.
  const key = (depth: number, i: number, j: number): number => depth * 4194304 + j * 2048 + i;
  const at = new Map<number, Leaf>();
  const cellOf = (l: Leaf): [number, number] => [Math.round((l.x + o.half) / l.size), Math.round((l.z + o.half) / l.size)];
  for (const l of open) { const [i, j] = cellOf(l); at.set(key(l.depth, i, j), l); }
  for (const l of open) {
    const [i, j] = cellOf(l), n = 1 << l.depth;
    const same = (di: number, dj: number): boolean => { const a = i + di, b = j + dj; return a < 0 || b < 0 || a >= n || b >= n ? false : at.has(key(l.depth, a, b)); };
    l.skirt = (same(0, -1) ? 0 : 1) | (same(0, 1) ? 0 : 2) | (same(-1, 0) ? 0 : 4) | (same(1, 0) ? 0 : 8);
  }
  const maxDepth = open.reduce((d, l) => Math.max(d, l.depth), 0);
  if (o.lift > 0) {
    // Each corner rises by the largest shortfall of the cells around it. Blocks that share a corner must agree on it, so the amounts are pooled by position.
    const fine = (o.half * 2) / (1 << maxDepth) / BLOCK, lifts = new Map<number, number>();
    const spot = (x: number, z: number): number => Math.round((x + o.half) / fine) * 131072 + Math.round((z + o.half) / fine);
    for (const l of open) {
      const s = l.size / BLOCK;
      for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
        const u = Math.min(o.lift, l.up[j * BLOCK + i]);
        if (u < 0.3) continue;
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const k = spot(l.x + (i + di) * s, l.z + (j + dj) * s); if ((lifts.get(k) ?? 0) < u) lifts.set(k, u); }
      }
    }
    for (const l of open) {
      const s = l.size / BLOCK;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x = l.x + i * s, z = l.z + j * s, u = lifts.get(spot(x, z));
        if (u && !(o.sea && l.hs[j * N + i] < 1) && !o.level(x, z, s)) l.hs[j * N + i] += u;
      }
    }
  }
  const surface = (x: number, z: number): number => {
    const fx = (x + o.half) / (o.half * 2), fz = (z + o.half) / (o.half * 2);
    if (fx < 0 || fz < 0 || fx >= 1 || fz >= 1) return height(x, z);
    for (let d = o.minDepth; d <= maxDepth; d++) {
      const n = 1 << d, l = at.get(key(d, Math.floor(fx * n), Math.floor(fz * n)));
      if (!l) continue;
      // Clamped both ways: a point a rounding error short of a block's edge must not read outside the block.
      const s = l.size / BLOCK, i = Math.max(0, Math.min(BLOCK - 1, Math.floor((x - l.x) / s))), j = Math.max(0, Math.min(BLOCK - 1, Math.floor((z - l.z) / s)));
      return cellHeight(l.hs[j * N + i], l.hs[j * N + i + 1], l.hs[(j + 1) * N + i], l.hs[(j + 1) * N + i + 1], (x - l.x) / s - i, (z - l.z) / s - j);
    }
    return height(x, z);
  };
  return { leaves: open, tris, half: o.half, surface };
}
