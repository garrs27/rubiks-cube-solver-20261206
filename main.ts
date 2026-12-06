// Rubik's Cube solver — Kociemba two-phase search, written from scratch in this
// session for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// Approach: Herbert Kociemba's two-phase algorithm, run in "best" mode. Phase 1
// drives the cube into the subgroup H (corners oriented, edges oriented, slice
// edges in the slice) using the twist / flip / slice coordinates with BFS
// pruning tables; phase 2 solves inside H using corner-permutation /
// edge-permutation / slice-permutation coordinates, again with BFS pruning
// tables. All tables are computed at run time (nothing is shipped as data),
// and the search keeps the best solution it finds while its per-cube node
// budget lasts. The house baseline stops at its first solution of at most 22
// moves; this solver searches on for the shortest two-phase solution, which
// is where the extra points come from: a solved cube earns
// 200 + 800 * min(1, par / moves)^2, par 14..16.
//
// Contract (competition rules): Node 22 runs `node /bot/main.ts`; one run answers
// a set of 10 instances in at most 60 s. Each instance is /input/<id>/cube.txt,
// a 54-letter facelet string in Kociemba's order (faces U, R, F, D, L, B). The
// answer is /output/<id>/solution.txt: moves separated by white space, each a
// face letter with an optional 2 (half turn) or ' (counter-clockwise quarter
// turn); U, U2 and U' each count one move in the half-turn metric.
//
// Usage (local): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Cube model: cubie form. Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB
// (0..7); edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11).
// cp[i] = which cubie sits at position i; co[i] its orientation (0..2).
// ep[i] = which edge cubie sits at position i; eo[i] its orientation (0..1).
// A move is face * 3 + power: power 0 quarter turn, 1 half turn, 2 counter.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six clockwise face turns, as cubie permutations + orientation deltas.
// These are the cube's geometry: a U turn cycles the four U corners
// (URF->UBR->ULB->UFL) and the four U edges, orientations untouched; an R turn
// cycles its corners and edges and twists the corners it moves, and so on.
// (cp[to] = the cubie that moves into position `to`; co[to] = the twist added
// to the corner arriving there; same pattern for edges.)
const BASIC = [
  { // U
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // R
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // F
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  { // D
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // L
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // B
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
] as const;

type Move = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

// Compose two moves: apply `a`, then `b`.
function composeMove(a: Move, b: Move): Move {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES: Move[] = [];
for (let face = 0; face < 6; face++) {
  const base = BASIC[face] as unknown as Move;
  MOVES.push(base);
  MOVES.push(composeMove(base, base));
  MOVES.push(composeMove(composeMove(base, base), base));
}
// Phase-2 moves: only U, D quarter/half/counter and R, L, F, B half turns.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const moveName = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A cube in cubie form, as plain arrays (fast to copy by hand in the search).
interface CubeState {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCube(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c: CubeState): CubeState {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply move m to cube c in place (same convention as the move tables above:
// newCp[to] = cp[m.cp[to]], newCo[to] = (co[m.cp[to]] + m.co[to]) % 3).
function applyMove(c: CubeState, m: number): void {
  const mv = MOVES[m];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = mv.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mv.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + mv.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

function isSolved(c: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet string <-> cubie form. Kociemba's order: faces U, R, F, D, L, B,
// nine facelets each, row by row as seen from outside with U up (F at the
// bottom of U's picture, F at the top of D's). Solved cube:
// UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB.
// ---------------------------------------------------------------------------

const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): CubeState | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

function toFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates. Phase 1: twist (corner orientations, 3^7 = 2187), flip (edge
// orientations, 2^11 = 2048) and slice (which 4 of the 12 edge slots hold the
// slice edges FR, FL, BL, BR; C(12,4) = 495). Phase 2: corner permutation
// (8! = 40320), permutation of the 8 non-slice edges (8! = 40320) and
// permutation of the 4 slice edges among the slice slots (4! = 24).
// ---------------------------------------------------------------------------

// Factorials and binomials for the Lehmer-code / combinatorial rankings.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// All 4-subsets of {0..11} in increasing numeric order, as sorted position lists.
const SLICE_COMBOS: number[][] = [];
{
  const mask = (a: number, b: number, c: number, d: number): number =>
    (1 << a) | (1 << b) | (1 << c) | (1 << d);
  for (let a = 0; a < 9; a++)
    for (let b = a + 1; b < 10; b++)
      for (let c = b + 1; c < 11; c++)
        for (let d = c + 1; d < 12; d++)
          SLICE_COMBOS.push([a, b, c, d]);
  SLICE_COMBOS.sort((x, y) => mask(...(y as [number, number, number, number])) - mask(...(x as [number, number, number, number])));
  // Sorted by mask DESCENDING so the solved arrangement [8, 9, 10, 11]
  // (the largest mask) is index 0: the phase-1 goal is slice === 0, so the
  // solved cube must carry that index. Any fixed ordering of the 495
  // combinations is a valid coordinate; only the zero point is pinned.
}
const SLICE_INDEX = new Map<string, number>();
SLICE_COMBOS.forEach((combo, i) => SLICE_INDEX.set(combo.join(','), i));

function twistOf(c: CubeState): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c: CubeState): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
// Index of the set of slots holding slice edges (ep values 8..11).
function sliceOf(c: CubeState): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return SLICE_INDEX.get(pos.join(','))!;
}
// Lehmer code of a permutation of 0..n-1.
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function cornPermOf(c: CubeState): number {
  return permIndex(c.cp);
}
// Permutation of the 8 non-slice edges (ep values 0..7), in slot order.
function edge8PermOf(c: CubeState): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] < 8) p.push(c.ep[i]);
  return permIndex(p);
}
// Permutation of the 4 slice edges (ep values 8..11), in slot order, as 0..3.
function slice4PermOf(c: CubeState): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) p.push(c.ep[i] - 8);
  return permIndex(p);
}

// Representative cubes: one cube per coordinate value, everything else solved.
function cubeFromTwist(t: number): CubeState {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    c.co[i] = t % 3;
    sum += c.co[i];
    t = (t / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeFromFlip(f: number): CubeState {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    c.eo[i] = f % 2;
    sum += c.eo[i];
    f = (f / 2) | 0;
  }
  c.eo[11] = sum % 2;
  return c;
}
function cubeFromSlice(s: number): CubeState {
  const c = solvedCube();
  const slots = SLICE_COMBOS[s];
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let r = 0;
  for (let i = 0; i < 12; i++) {
    if (slots.includes(i)) c.ep[i] = 8 + slots.indexOf(i);
    else c.ep[i] = rest[r++];
  }
  return c;
}
function cubeFromPerm(p: number[], n: number): number[] {
  // Inverse Lehmer code: permutation whose index is p.
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out: number[] = [];
  let rest = p;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (rest / f) | 0;
    rest -= k * f;
    out.push(avail.splice(k, 1)[0]);
  }
  return out;
}
function cubeFromCornPerm(cpIdx: number): CubeState {
  const c = solvedCube();
  c.cp = cubeFromPerm(cpIdx, 8);
  return c;
}
function cubeFromEdge8Perm(epIdx: number): CubeState {
  const c = solvedCube();
  const perm = cubeFromPerm(epIdx, 8);
  c.ep = [...perm, 8, 9, 10, 11];
  return c;
}
function cubeFromSlice4Perm(spIdx: number): CubeState {
  const c = solvedCube();
  const perm = cubeFromPerm(spIdx, 4).map((v) => v + 8);
  c.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...perm];
  return c;
}

// Move tables, built once from the representative cubes above.
const TWIST_MOVE = new Int32Array(2187 * 18);
const FLIP_MOVE = new Int32Array(2048 * 18);
const SLICE_MOVE = new Int32Array(495 * 18);
const CORN_MOVE = new Int32Array(40320 * 10);
const EDGE8_MOVE = new Int32Array(40320 * 10);
const SLICE4_MOVE = new Int32Array(24 * 10);

function buildMoveTables(): void {
  for (let t = 0; t < 2187; t++) {
    const base = cubeFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      TWIST_MOVE[t * 18 + m] = twistOf(c);
    }
  }
  for (let f = 0; f < 2048; f++) {
    const base = cubeFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      FLIP_MOVE[f * 18 + m] = flipOf(c);
    }
  }
  for (let s = 0; s < 495; s++) {
    const base = cubeFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCube(base);
      applyMove(c, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(c);
    }
  }
  for (let p = 0; p < 40320; p++) {
    const baseC = cubeFromCornPerm(p);
    const baseE = cubeFromEdge8Perm(p);
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const c1 = cloneCube(baseC);
      applyMove(c1, m);
      CORN_MOVE[p * 10 + k] = cornPermOf(c1);
      const c2 = cloneCube(baseE);
      applyMove(c2, m);
      EDGE8_MOVE[p * 10 + k] = edge8PermOf(c2);
    }
  }
  for (let p = 0; p < 24; p++) {
    const base = cubeFromSlice4Perm(p);
    for (let k = 0; k < 10; k++) {
      const c = cloneCube(base);
      applyMove(c, P2_MOVES[k]);
      SLICE4_MOVE[p * 10 + k] = slice4PermOf(c);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS distances from solved in the coordinate graphs.
// sliceTwistPrun[slice * 2187 + twist], sliceFlipPrun[slice * 2048 + flip],
// sliceCornPrun[slice4 * 40320 + cornPerm], sliceEdgePrun[slice4 * 40320 + edge8].
// A table entry is the exact distance in its coordinate pair, hence an
// admissible (never over-estimating) heuristic for the search.
// ---------------------------------------------------------------------------

function bfsPrune(
  countA: number,
  countB: number,
  moveCount: number,
  nextA: (v: number, m: number) => number,
  nextB: (v: number, m: number) => number,
): Int8Array {
  // Coordinate pair (a, b); index = a * countB + b. BFS from (0, 0).
  const size = countA * countB;
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const packed = queue[head++];
    const a = (packed / countB) | 0;
    const b = packed % countB;
    const d = table[packed];
    for (let m = 0; m < moveCount; m++) {
      const idx = nextA(a, m) * countB + nextB(b, m);
      if (table[idx] < 0) {
        table[idx] = d + 1;
        queue[tail++] = idx;
      }
    }
  }
  return table;
}

let SLICE_TWIST_PRUN: Int8Array;
let SLICE_FLIP_PRUN: Int8Array;
let SLICE_CORN_PRUN: Int8Array;
let SLICE_EDGE_PRUN: Int8Array;

function buildPruningTables(): void {
  SLICE_TWIST_PRUN = bfsPrune(
    495, 2187, 18,
    (s, m) => SLICE_MOVE[s * 18 + m],
    (t, m) => TWIST_MOVE[t * 18 + m],
  );
  SLICE_FLIP_PRUN = bfsPrune(
    495, 2048, 18,
    (s, m) => SLICE_MOVE[s * 18 + m],
    (f, m) => FLIP_MOVE[f * 18 + m],
  );
  SLICE_CORN_PRUN = bfsPrune(
    24, 40320, 10,
    (s, k) => SLICE4_MOVE[s * 10 + k],
    (p, k) => CORN_MOVE[p * 10 + k],
  );
  SLICE_EDGE_PRUN = bfsPrune(
    24, 40320, 10,
    (s, k) => SLICE4_MOVE[s * 10 + k],
    (p, k) => EDGE8_MOVE[p * 10 + k],
  );
  if (process.env.DEBUG_SOLVER) {
    const stats = (t: Int8Array): string => {
      let missing = 0;
      let max = 0;
      for (let i = 0; i < t.length; i++) {
        if (t[i] < 0) missing++;
        else if (t[i] > max) max = t[i];
      }
      return `size=${t.length} missing=${missing} maxDepth=${max}`;
    };
    console.error('prune sliceTwist', stats(SLICE_TWIST_PRUN));
    console.error('prune sliceFlip ', stats(SLICE_FLIP_PRUN));
    console.error('prune sliceCorn ', stats(SLICE_CORN_PRUN));
    console.error('prune sliceEdge ', stats(SLICE_EDGE_PRUN));
  }
}

// ---------------------------------------------------------------------------
// Search. Node-count budgeted (never wall-clock budgeted) so two runs write
// byte-identical output: run_deterministic demands it. The only clock use is
// a 50 s emergency valve that keeps the best solution found so far; with the
// budgets below it never fires in practice (a local grade-local run takes
// about a third of the 60 s wall budget).
//
// The search is Kociemba's two-phase search, run in "best" mode: phase 1
// enumerates paths into the subgroup H by increasing depth; for every
// phase-1 solution, phase 2 is tried from its shortest possible length
// upward, and the best total found so far keeps shrinking the search. Two
// canonical-form rules lose no solution (same-face neighbours collapse into
// one move; opposite-face neighbours commute, so every solution has a
// canonical form obeying them):
//   - never the same face twice running;
//   - two opposite faces only in the order U D, R L, F B.
// A phase-1 solution whose last move is itself a phase-2 move is skipped:
// dropping that move still lands in H (phase-2 moves preserve H), so the
// same full solution is found from the shorter phase 1 instead.
// ---------------------------------------------------------------------------

const MAX_P1_DEPTH = 12;
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // opposite face of face f

function faceOf(m: number): number {
  return (m / 3) | 0;
}

// True when move m is a phase-2 move (U/D any power, or a half turn of R/L/F/B).
const P2_SET = new Array<boolean>(18).fill(false);
for (const m of P2_MOVES) P2_SET[m] = true;

// Moves allowed after a move of face prevFace (prevFace -1: every move),
// precomputed per last face so the inner loop does no face arithmetic.
const ALLOWED_AFTER: number[][] = [];
const ALLOWED_P2_AFTER: number[][] = [];
for (let prev = -1; prev < 6; prev++) {
  const all: number[] = [];
  const p2: number[] = [];
  for (let m = 0; m < 18; m++) {
    const f = faceOf(m);
    if (f === prev) continue;
    if (OPPOSITE[f] === prev && f < prev) continue;
    all.push(m);
  }
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const f = faceOf(m);
    if (f === prev) continue;
    if (OPPOSITE[f] === prev && f < prev) continue;
    p2.push(k);
  }
  ALLOWED_AFTER[prev + 1] = all;
  ALLOWED_P2_AFTER[prev + 1] = p2;
}

interface SearchBudget {
  nodes: number;
  limit: number;
  aborted: boolean;
}

function newBudget(limit: number): SearchBudget {
  return { nodes: 0, limit, aborted: false };
}

class TwoPhase {
  // Scratch paths (move numbers), reused across searches.
  private p1Path: number[] = new Array(MAX_P1_DEPTH + 1);
  private p2Path: number[] = new Array(32);
  private p2Found: number[] | null = null;
  // Best solution of the current searchBest call.
  private best: number[] | null = null;
  private bestLen = Infinity;

  // Phase-2 DFS: solve (corn, edge8, slice4) within depthLeft moves.
  // Returns true and fills this.p2Found (actual move numbers) on success.
  private searchP2(
    ctx: SearchBudget,
    corn: number,
    edge8: number,
    slice4: number,
    depthLeft: number,
    prevFace: number,
    depth: number,
  ): boolean {
    if (ctx.aborted) return false;
    if (++ctx.nodes > ctx.limit) {
      ctx.aborted = true;
      return false;
    }
    if (corn === 0 && edge8 === 0 && slice4 === 0) {
      this.p2Found = this.p2Path.slice(0, depth);
      return true;
    }
    const hCorn = SLICE_CORN_PRUN[slice4 * 40320 + corn];
    const hEdge = SLICE_EDGE_PRUN[slice4 * 40320 + edge8];
    const h = hCorn > hEdge ? hCorn : hEdge;
    if (h > depthLeft) return false;
    if (depthLeft === 0) return false;
    for (const k of ALLOWED_P2_AFTER[prevFace + 1]) {
      const m = P2_MOVES[k];
      const nc = CORN_MOVE[corn * 10 + k];
      const ne = EDGE8_MOVE[edge8 * 10 + k];
      const ns = SLICE4_MOVE[slice4 * 10 + k];
      this.p2Path[depth] = m;
      if (this.searchP2(ctx, nc, ne, ns, depthLeft - 1, faceOf(m), depth + 1)) {
        return true;
      }
      if (ctx.aborted) return false;
    }
    return false;
  }

  // Try phase 2 from a phase-1 solution of length d1 (path in this.p1Path).
  // Phase-2 depth runs from its heuristic minimum upward while the total
  // can still beat the best found so far.
  private tryPhase2(ctx: SearchBudget, cube: CubeState, d1: number): void {
    if (d1 > 0 && P2_SET[this.p1Path[d1 - 1]]) return; // redundant, see header
    const mid = cloneCube(cube);
    for (let i = 0; i < d1; i++) applyMove(mid, this.p1Path[i]);
    const corn = cornPermOf(mid);
    const edge8 = edge8PermOf(mid);
    const slice4 = slice4PermOf(mid);
    const hCorn = SLICE_CORN_PRUN[slice4 * 40320 + corn];
    const hEdge = SLICE_EDGE_PRUN[slice4 * 40320 + edge8];
    const d2min = hCorn > hEdge ? hCorn : hEdge;
    for (let d2 = d2min; d1 + d2 < this.bestLen; d2++) {
      this.p2Found = null;
      const ok = this.searchP2(ctx, corn, edge8, slice4, d2, -1, 0);
      if (ctx.aborted) return;
      if (ok && this.p2Found !== null) {
        this.best = [...this.p1Path.slice(0, d1), ...this.p2Found];
        this.bestLen = d1 + this.p2Found.length;
        return;
      }
    }
  }

  // Phase-1 DFS to exactly d1 moves, trying phase 2 at every solution.
  // Enumerates every phase-1 path of that depth (it does not stop at the
  // first solution: a later path may give a shorter total).
  private searchP1Best(
    ctx: SearchBudget,
    cube: CubeState,
    twist: number,
    flip: number,
    slice: number,
    depth: number,
    d1: number,
    prevFace: number,
  ): void {
    if (ctx.aborted) return;
    if (++ctx.nodes > ctx.limit) {
      ctx.aborted = true;
      return;
    }
    const h1 = SLICE_TWIST_PRUN[slice * 2187 + twist];
    const h2 = SLICE_FLIP_PRUN[slice * 2048 + flip];
    if ((h1 > h2 ? h1 : h2) > d1 - depth) return;
    if (depth === d1) {
      if (twist === 0 && flip === 0 && slice === 0) this.tryPhase2(ctx, cube, d1);
      return;
    }
    for (const m of ALLOWED_AFTER[prevFace + 1]) {
      this.p1Path[depth] = m;
      this.searchP1Best(
        ctx, cube,
        TWIST_MOVE[twist * 18 + m],
        FLIP_MOVE[flip * 18 + m],
        SLICE_MOVE[slice * 18 + m],
        depth + 1, d1, faceOf(m),
      );
      if (ctx.aborted) return;
    }
  }

  // The best solution of at most maxLen moves the node budget finds, or null.
  searchBest(
    cube: CubeState,
    maxLen: number,
    nodeLimit: number,
  ): { moves: number[] | null; nodes: number; aborted: boolean } {
    const ctx = newBudget(nodeLimit);
    this.best = null;
    this.bestLen = maxLen + 1;
    const twist0 = twistOf(cube);
    const flip0 = flipOf(cube);
    const slice0 = sliceOf(cube);
    for (let d1 = 0; d1 <= MAX_P1_DEPTH && d1 < this.bestLen; d1++) {
      this.searchP1Best(ctx, cube, twist0, flip0, slice0, 0, d1, -1);
      if (ctx.aborted) break;
    }
    return { moves: this.best, nodes: ctx.nodes, aborted: ctx.aborted };
  }
}

// ---------------------------------------------------------------------------
// Per-cube orchestration: get a solution, then spend the remaining node
// budget shortening it. Deterministic: every limit is a node count, never a
// clock reading, so two runs of the program write identical bytes.
// ---------------------------------------------------------------------------

// Node budget per cube. Tuned so a local grade-local run of a 10-cube set
// takes about a third of the 60 s wall budget (see README).
const NODES_PER_CUBE = 40_000_000;

function solveCube(solver: TwoPhase, cube: CubeState): number[] | null {
  // One best-search for the shortest solution of at most 22 moves the
  // budget finds. (Every cube has a two-phase solution of at most 22; the
  // house baseline stops at its first one, this search keeps shortening.)
  let r = solver.searchBest(cube, 22, NODES_PER_CUBE);
  if (process.env.DEBUG_SOLVER) {
    console.error('  best22 nodes=%d moves=%s aborted=%s', r.nodes, r.moves?.length ?? '-', r.aborted);
  }
  if (r.moves !== null) return r.moves;
  // Nothing within 22 moves in budget (should not happen) — widen the cap
  // with a second search rather than leaving the cube unsolved.
  r = solver.searchBest(cube, 26, NODES_PER_CUBE);
  if (process.env.DEBUG_SOLVER) {
    console.error('  best26 nodes=%d moves=%s aborted=%s', r.nodes, r.moves?.length ?? '-', r.aborted);
  }
  return r.moves;
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

const START_MS = Date.now();
// Emergency valve only: if the whole run is about to blow the 60 s wall
// budget (it should not, with the node budgets above), remaining cubes get a
// small budget instead of none. This is the only clock-dependent branch, and
// it never fires on a normal run, so normal runs stay deterministic.
const EMERGENCY_MS = 50_000;

function main(): void {
  buildMoveTables();
  buildPruningTables();
  const solver = new TwoPhase();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    let moves: number[] | null = null;
    if (cube !== null) {
      if (process.env.DEBUG_SOLVER) console.error('%s start t=%dms', id, Date.now() - START_MS);
      if (Date.now() - START_MS > EMERGENCY_MS) {
        const r = solver.searchBest(cube, 22, 3_000_000);
        moves = r.moves;
      } else {
        moves = solveCube(solver, cube);
      }
      if (process.env.DEBUG_SOLVER) console.error('%s done t=%dms moves=%s', id, Date.now() - START_MS, moves?.length ?? '-');
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(
      join(outputDir, id, 'solution.txt'),
      (moves ?? []).map(moveName).join(' ') + '\n',
    );
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main();

export {
  BASIC, MOVES, P2_MOVES, moveName, solvedCube, cloneCube, applyMove, isSolved,
  fromFacelets, toFacelets, twistOf, flipOf, sliceOf, cornPermOf, edge8PermOf,
  slice4PermOf, buildMoveTables, buildPruningTables, TwoPhase, solveCube,
};
