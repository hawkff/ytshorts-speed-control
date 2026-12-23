/**
 * Settings shared by the content script and the popup (a classic script, like
 * lib/speed.js).
 *
 * Copyright (C) 2026 hawkff
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
(() => {
  "use strict";

  /** Turn stored data or a message into valid settings; also the defaults. */
  function normalizeSettings(incoming) {
    // Off by default: regular videos (/watch) are opt-in.
    return { enableOnWatch: incoming?.enableOnWatch === true };
  }

  globalThis.YTShortsSettings = { normalizeSettings };
})();
