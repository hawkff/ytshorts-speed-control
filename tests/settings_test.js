// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from "bun:test";
import assert from "node:assert/strict";
import "../lib/settings.js";

const { normalizeSettings } = globalThis.YTShortsSettings;

test("normalizeSettings keeps only a real opt-in", () => {
  for (const [input, enableOnWatch] of [
    [undefined, false],
    [null, false],
    ["string", false],
    [{}, false],
    [{ enableOnWatch: "yes" }, false],
    [{ enableOnWatch: false }, false],
    [{ enableOnWatch: true, unknown: 1 }, true],
  ]) {
    assert.deepEqual(normalizeSettings(input), { enableOnWatch });
  }
});
