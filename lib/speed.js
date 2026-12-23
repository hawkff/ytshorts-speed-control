/**
 * Speed limits and math shared by the content script and the popup.
 *
 * Copyright (C) 2026 hawkff
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * A classic script: MV3 content scripts can't load ES modules without a
 * bundler, so the API is attached to `globalThis`.
 */
(() => {
  "use strict";

  // Browsers support roughly 0.0625x-16x.
  const SPEED_MIN = 0.1;
  const SPEED_MAX = 16;
  const DEFAULT_SPEED = 1;
  const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];

  /**
   * Limit a speed to the supported range, rounded to two decimals. Non-finite
   * input becomes the default, so a media element never gets NaN.
   */
  function clampSpeed(value) {
    if (!Number.isFinite(value)) return DEFAULT_SPEED;
    const limited = Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
    return Math.round(limited * 100) / 100;
  }

  /** Parse user input or stored data into a valid speed, or null. */
  function parseSpeed(input) {
    const value = Number(input);
    return Number.isFinite(value) && value > 0 ? clampSpeed(value) : null;
  }

  /** Label for a speed, e.g. 1.5 -> "1.5x". */
  function formatSpeed(value) {
    return `${clampSpeed(value)}x`;
  }

  globalThis.YTShortsSpeed = {
    SPEED_MIN,
    SPEED_MAX,
    DEFAULT_SPEED,
    SPEED_PRESETS,
    clampSpeed,
    parseSpeed,
    formatSpeed,
  };
})();
