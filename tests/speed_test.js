// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from "bun:test";
import assert from "node:assert/strict";
import "../lib/speed.js";

const { SPEED_PRESETS, clampSpeed, formatSpeed, parseSpeed } =
  globalThis.YTShortsSpeed;

function assertTable(fn, rows) {
  for (const [input, expected] of rows) {
    assert.equal(fn(input), expected, `${fn.name}(${String(input)})`);
  }
}

test("clampSpeed limits, rounds and replaces non-finite input", () => {
  assertTable(clampSpeed, [
    [1, 1],
    [2.5, 2.5],
    [100, 16],
    [0.01, 0.1],
    [0.1 + 0.2, 0.3],
    [1.255, 1.25],
    [NaN, 1],
    [Infinity, 1],
    [-Infinity, 1],
  ]);
});

test("parseSpeed accepts positive numbers and rejects the rest", () => {
  assertTable(parseSpeed, [
    [1.5, 1.5],
    [100, 16],
    ["1.5", 1.5],
    ["  0.75  ", 0.75],
    [0, null],
    [-2, null],
    [Infinity, null],
    ["", null],
    ["abc", null],
    [null, null],
    [undefined, null],
    [{}, null],
    [[], null],
  ]);
});

test("formatSpeed trims trailing zeros", () => {
  assertTable(formatSpeed, [
    [1, "1x"],
    [2.0, "2x"],
    [10, "10x"],
    [1.5, "1.5x"],
    [1.25, "1.25x"],
    [NaN, "1x"],
  ]);
});

test("presets are ascending", () => {
  assert.deepEqual(
    SPEED_PRESETS,
    SPEED_PRESETS.toSorted((a, b) => a - b),
  );
});
