// Rubik's Cube solver — Kociemba two-phase IDA*, written from scratch.
// Node 22 stdlib only. Deterministic: every search is budgeted by node count,
// never by the wall clock, so two runs write byte-identical answers.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B. A basic quarter turn is (cp, co, ep, eo): applying it to
// a cube sends new[i] = old[perm[i]] (+ ori[i] for orientations).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose move A then B (apply A, then B) under the new[i] = old[perm[i]] rule.
function composeMove(A, B) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = B.cp[i];
    cp[i] = A.cp[j];
    co[i] = (A.co[j] + B.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = B.ep[i];
    ep[i] = A.ep[j];
    eo[i] = (A.eo[j] + B.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let acc = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    acc = composeMove(acc, BASIC[f]);
    MOVES.push(acc);
  }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase 2 may only turn U/D by quarters and R/L/F/B by halves.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------------------- facelet <-> cubie
// Facelet positions (0-based) of each corner / edge in the 54-letter string,
// faces in U,R,F,D,L,B order, nine facelets each, row by row.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply move m to a cubie cube in place.
function applyMove(c, m) {
  const M = MOVES[m];
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const j = M.cp[i];
    cp[i] = c.cp[j];
    co[i] = (c.co[j] + M.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const j = M.ep[i];
    ep[i] = c.ep[j];
    eo[i] = (c.eo[j] + M.eo[i]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// ------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Lehmer code of a permutation of 0..n-1 (values are a permutation of 0..n-1).
function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail.splice(d, 1)[0];
  }
  return p;
}

// -------------------------------------------------------------- coordinates
// twist: base-3 corner orientation of the first 7 corners (0..2186).
// flip: base-2 edge orientation of the first 11 edges (0..2047).
// slice: combination index of the 4 UD-slice edges (FR,FL,BL,BR = values
//   8..11) among the 12 edge slots (0..494).
// cp: corner permutation (0..40319); ep8: permutation of the 8 non-slice
//   edges (0..40319); sp: permutation of the 4 slice edges (0..23).
// The slice coordinate of the solved state: the four UD-slice edges sit in
// slots 8..11, whose combination index is C(8,1)+C(9,2)+C(10,3)+C(11,4).
const SLICE_SOLVED = 494;
function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let idx = 0;
  for (let j = 0; j < 4; j++) idx += Cnk(pos[j], j + 1);
  return idx;
}
function decodeTwist(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function decodeFlip(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; f = (f / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function decodeSlice(s) {
  // Invert idx = sum_j C(pos[j], j+1): recover the 4 slot positions.
  const pos = new Array(4);
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (Cnk(p + 1, j + 1) <= s) p++;
    pos[j] = p;
    s -= Cnk(p, j + 1);
  }
  const ep = new Array(12);
  const sliceVals = [8, 9, 10, 11];
  const otherVals = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0; let oi = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = sliceVals[si++]; }
    else ep[i] = otherVals[oi++];
  }
  return ep;
}

// -------------------------------------------------------------- move tables
let twistMove, flipMove, sliceMove, cpMove, epMove, spMove;
function buildMoveTables() {
  twistMove = new Int16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = decodeTwist(t);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const co2 = new Array(8);
      for (let i = 0; i < 8; i++) co2[i] = (co[M.cp[i]] + M.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(co2);
    }
  }
  flipMove = new Int16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = decodeFlip(f);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const eo2 = new Array(12);
      for (let i = 0; i < 12; i++) eo2[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      flipMove[f * 18 + m] = flipOf(eo2);
    }
  }
  sliceMove = new Int16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const ep = decodeSlice(s);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const ep2 = new Array(12);
      for (let i = 0; i < 12; i++) ep2[i] = ep[M.ep[i]];
      sliceMove[s * 18 + m] = sliceOf(ep2);
    }
  }
  cpMove = new Int32Array(40320 * 18);
  for (let c = 0; c < 40320; c++) {
    const cp = indexToPerm(c, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const cp2 = new Array(8);
      for (let i = 0; i < 8; i++) cp2[i] = cp[M.cp[i]];
      cpMove[c * 18 + m] = permToIndex(cp2);
    }
  }
  epMove = new Int32Array(40320 * 18);
  for (let e = 0; e < 40320; e++) {
    const ep = indexToPerm(e, 8);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      let ok = true;
      const ep2 = new Array(8);
      for (let i = 0; i < 8; i++) {
        const v = M.ep[i];
        if (v >= 8) { ok = false; break; }
        ep2[i] = ep[v];
      }
      epMove[e * 18 + m] = ok ? permToIndex(ep2) : 0;
    }
  }
  spMove = new Uint8Array(24 * 18);
  for (let s = 0; s < 24; s++) {
    const sp = indexToPerm(s, 4);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      let ok = true;
      const sp2 = new Array(4);
      for (let j = 0; j < 4; j++) {
        const v = M.ep[8 + j];
        if (v < 8) { ok = false; break; }
        sp2[j] = sp[v - 8];
      }
      spMove[s * 18 + m] = ok ? permToIndex(sp2) : 0;
    }
  }
}

// ------------------------------------------------------------ pruning tables
// BFS depths from the solved state. Phase 1 uses slice x twist and
// slice x flip; phase 2 uses slice-perm x corner-perm and slice-perm x edge-perm.
let prunST, prunSF, prunSCP, prunSEP;
function bfsPrun(size, start, stepFn) {
  const t = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  t[start] = 0; q[0] = start;
  let head = 0; let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = t[s];
    stepFn(s, (ns) => {
      if (t[ns] < 0) { t[ns] = d + 1; q[tail++] = ns; }
    });
  }
  return t;
}
function buildPruningTables() {
  prunST = bfsPrun(495 * 2187, SLICE_SOLVED * 2187, (s, visit) => {
    const sl = (s / 2187) | 0; const tw = s % 2187;
    for (let m = 0; m < 18; m++) visit(sliceMove[sl * 18 + m] * 2187 + twistMove[tw * 18 + m]);
  });
  prunSF = bfsPrun(495 * 2048, SLICE_SOLVED * 2048, (s, visit) => {
    const sl = (s / 2048) | 0; const fl = s % 2048;
    for (let m = 0; m < 18; m++) visit(sliceMove[sl * 18 + m] * 2048 + flipMove[fl * 18 + m]);
  });
  prunSCP = bfsPrun(24 * 40320, 0, (s, visit) => {
    const sp = (s / 40320) | 0; const cp = s % 40320;
    for (const m of P2_MOVES) visit(spMove[sp * 18 + m] * 40320 + cpMove[cp * 18 + m]);
  });
  prunSEP = bfsPrun(24 * 40320, 0, (s, visit) => {
    const sp = (s / 40320) | 0; const ep = s % 40320;
    for (const m of P2_MOVES) visit(spMove[sp * 18 + m] * 40320 + epMove[ep * 18 + m]);
  });
}

// ------------------------------------------------------------------- search
const BUDGET_EXCEEDED = Symbol('budget');
const P2_CAP = Symbol('p2cap');
// Fixed per-cube node budget: keeps the whole set inside the 60 s wall
// without ever reading the clock.
const NODE_BUDGET = 15000000;
const P2_NODE_CAP = 400000;
let nodes = 0;
let p2Start = 0;

function opposite(face) { return (face + 3) % 6; }

// Phase 1: enumerate, in increasing depth, the move lists that reach the
// G1 subgroup (oriented cube, slice edges in the slice). Yields only
// solutions of exactly maxDepth so the caller's iterative deepening never
// revisits a shorter solution.
function* dfs1(tw, fl, sl, depth, maxDepth, lastFace, path) {
  if (++nodes > NODE_BUDGET) throw BUDGET_EXCEEDED;
  const h = Math.max(prunST[sl * 2187 + tw], prunSF[sl * 2048 + fl]);
  if (depth + h > maxDepth) return;
  if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
    if (depth === maxDepth) yield path.slice();
    return;
  }
  if (depth === maxDepth) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && f === opposite(lastFace) && f > lastFace) continue;
    path.push(m);
    yield* dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
      depth + 1, maxDepth, f, path);
    path.pop();
  }
}

// Phase 2: IDA* inside G1. Returns the shortest move list up to `limit`,
// or null. Throws P2_CAP when one state eats too many nodes.
function dfs2(cp, ep, sp, depth, maxDepth, lastFace, path) {
  if (++nodes > NODE_BUDGET) throw BUDGET_EXCEEDED;
  if (nodes - p2Start > P2_NODE_CAP) throw P2_CAP;
  const h = Math.max(prunSCP[sp * 40320 + cp], prunSEP[sp * 40320 + ep]);
  if (!(h >= 0)) return null; // unreachable state: never descend (also guards NaN).
  if (depth + h > maxDepth) return null;
  if (cp === 0 && ep === 0 && sp === 0) return path.slice();
  if (depth === maxDepth) return null;
  for (const m of P2_MOVES) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (lastFace >= 0 && f === opposite(lastFace) && f > lastFace) continue;
    path.push(m);
    const r = dfs2(cpMove[cp * 18 + m], epMove[ep * 18 + m], spMove[sp * 18 + m],
      depth + 1, maxDepth, f, path);
    path.pop();
    if (r !== null) return r;
  }
  return null;
}
function phase2(cp, ep, sp, limit) {
  const h0 = Math.max(prunSCP[sp * 40320 + cp], prunSEP[sp * 40320 + ep]);
  if (!(h0 >= 0)) return null;
  for (let d = h0; d <= limit; d++) {
    p2Start = nodes;
    try {
      const r = dfs2(cp, ep, sp, 0, d, -1, []);
      if (r !== null) return r;
    } catch (e) {
      if (e === P2_CAP) return null;
      throw e;
    }
  }
  return null;
}

// Solve one cube. `targetLen` is the longest total solution accepted in
// this pass; returns the move list or null.
function solveCube(cube, targetLen) {
  const tw0 = twistOf(cube.co); const fl0 = flipOf(cube.eo); const sl0 = sliceOf(cube.ep);
  const cp0 = permToIndex(cube.cp);
  const ep80 = permToIndex(cube.ep.slice(0, 8));
  const sp0 = permToIndex(cube.ep.slice(8, 12).map((v) => v - 8));
  if (tw0 === 0 && fl0 === 0 && sl0 === SLICE_SOLVED && cp0 === 0 && ep80 === 0 && sp0 === 0) return [];
  let best = null;
  let bestLen = targetLen + 1;
  const h1 = Math.max(prunST[sl0 * 2187 + tw0], prunSF[sl0 * 2048 + fl0]);
  try {
    for (let d1 = h1; d1 <= 12; d1++) {
      if (d1 >= bestLen) break;
      for (const p1 of dfs1(tw0, fl0, sl0, 0, d1, -1, [])) {
        // Apply the phase-1 moves to the cube and read phase-2 coordinates.
        const c2 = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
        for (const m of p1) applyMove(c2, m);
        const cp2 = permToIndex(c2.cp);
        const ep2 = permToIndex(c2.ep.slice(0, 8));
        const sp2 = permToIndex(c2.ep.slice(8, 12).map((v) => v - 8));
        const lb2 = Math.max(prunSCP[sp2 * 40320 + cp2], prunSEP[sp2 * 40320 + ep2]);
        if (d1 + lb2 >= bestLen) continue;
        const p2 = phase2(cp2, ep2, sp2, bestLen - 1 - d1);
        if (p2 !== null) {
          best = p1.concat(p2);
          bestLen = best.length;
          if (bestLen <= 18) return best;
        }
      }
    }
  } catch (e) {
    if (e !== BUDGET_EXCEEDED) throw e;
    // Budget spent: keep the best solution found so far (may be null).
  }
  return best;
}

// --------------------------------------------------------------------- main
buildMoveTables();
buildPruningTables();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  nodes = 0;
  let moves = solveCube(cube, 22);
  if (moves === null) {
    // Fallback pass: accept a longer solution rather than no solution.
    nodes = 0;
    moves = solveCube(cube, 30);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'),
    moves === null ? '\n' : moves.map(moveName).join(' ') + '\n');
}
