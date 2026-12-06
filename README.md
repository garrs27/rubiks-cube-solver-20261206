# Rubik's Cube Solver — make.fun "Build the best Rubik's Cube solver, 6 December 2026"

A single-file, dependency-free Rubik's Cube solver in TypeScript (`main.ts`,
Node 22, standard library only). It answers a set of 10 scrambled cubes in one
run, well inside the 60 s wall budget.

## How it works

Herbert Kociemba's **two-phase algorithm**, run in "best" mode:

- **Phase 1** drives the cube into the subgroup H (corners oriented, edges
  oriented, slice edges in the slice) using the twist (3^7 = 2187), flip
  (2^11 = 2048) and slice (C(12,4) = 495) coordinates, with BFS pruning
  tables for the (slice, twist) and (slice, flip) pairs.
- **Phase 2** solves inside H using corner permutation (8! = 40320),
  permutation of the 8 non-slice edges (8! = 40320) and permutation of the 4
  slice edges (4! = 24), again with BFS pruning tables.
- All tables are **computed at run time** (a few seconds at startup); the
  repository ships no lookup data, so it stays far under the 1 MiB cap.
- The search enumerates phase-1 paths by increasing depth; for every phase-1
  solution it tries phase-2 completions from the shortest possible length
  upward, and the best total found so far keeps shrinking the search. It is
  **node-count budgeted** (never wall-clock budgeted), so two runs write
  byte-identical output, as `run_deterministic` demands. A 50 s emergency
  valve exists only as a backstop and never fires on a normal run.

The house baseline (make.fun's two-phase 1.0.0) stops at its *first* solution
of at most 22 moves. This solver searches on for the *shortest* two-phase
solution — on the kit's practice set that is worth **663,744 points vs the
baseline's 585,405** (average 19.8 moves vs 21.7).

## Contract

- Input: `/input/<id>/cube.txt` — a 54-letter facelet string in Kociemba's
  order (faces U, R, F, D, L, B). Environment overrides `MAKEFUN_INPUT_DIR`
  / `MAKEFUN_OUTPUT_DIR` (defaults `/input` / `/output`).
- Output: `/output/<id>/solution.txt` — moves separated by white space, each
  a face letter with an optional `2` (half turn) or `'` (counter-clockwise
  quarter turn). U, U2 and U' each count one move (half-turn metric).
- Scoring per cube: 200 + 800 · min(1, par / moves)², par = scramble length − 2.

## Local verification

```
# Practice set (kit's grade-local, process driver):
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot <this directory> --driver process
# -> finished, score 663744, passed 1, answered 10/10,
#    slowest execution 10.9 s of the 60 s budget, L1 regrade reproduced byte for byte.

# Random scrambles (25 cubes, 16–25 move scrambles, generator's rules):
# 25/25 solved, avg 19.88 moves, max 21, min 17; two runs byte-identical.
```

## Files

- `main.ts` — the whole solver (cube model, coordinates, move/pruning tables,
  two-phase search, I/O).
- `LICENSE` — MIT.
