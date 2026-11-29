# Rubik's Cube Solver

[![Rubik's Cube Solver](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/chiidaichii1-boop/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/chiidaichii1-boop/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver for the make.fun bounty "Build the best Rubik's Cube solver, 29 November 2026".

## How it works

`main.ts` (Node 22, stdlib only) implements Herbert Kociemba's two-phase
algorithm from scratch as an iterative-deepening A* search:

- **Phase 1** reaches the G1 subgroup (all corners and edges oriented, the
  four UD-slice edges in the slice) using the twist (2187), flip (2048) and
  UD-slice (495) coordinates with combined slice×twist and slice×flip
  pruning tables built at startup by breadth-first search.
- **Phase 2** solves inside G1 with quarter turns of U/D and half turns of
  R/L/F/B, using corner-permutation (40320), edge-permutation (40320) and
  slice-permutation (24) coordinates with combined slice×corner and
  slice×edge pruning tables.
- Phase-1 solutions are enumerated in increasing depth and each is finished
  by a phase-2 search, keeping the shortest total solution found. The search
  is budgeted by a fixed node count per cube — never by the clock — so two
  executions write byte-identical answers.

## Running it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `/input/<id>/cube.txt` for `i001`–`i010` (54-letter facelet strings,
Kociemba order U,R,F,D,L,B) and writes `/output/<id>/solution.txt` for each.
