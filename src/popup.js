/**
 * Popup UI logic for YT Shorts Speed Control.
 *
 * Copyright (C) 2026 hawkff
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Saves changes in local extension storage and sends them to the active tab's
 * content script.
 */
(() => {
  "use strict";

  const Speed = globalThis.YTShortsSpeed;
  const { normalizeSettings } = globalThis.YTShortsSettings;
  const extensionApi = globalThis.browser ?? globalThis.chrome;

  const els = {
    status: document.getElementById("status"),
    current: document.getElementById("current-speed"),
    slider: document.getElementById("slider"),
    presets: document.getElementById("presets"),
    customForm: document.getElementById("custom-form"),
    customInput: document.getElementById("custom-input"),
    reset: document.getElementById("reset"),
    enableOnWatch: document.getElementById("enable-on-watch"),
  };

  async function getActiveTab() {
    const [tab] = await extensionApi.tabs.query({
      active: true,
      currentWindow: true,
    });
    return tab;
  }

  /** Resolves to null when no content script answers (not a YouTube tab). */
  async function sendToTab(message) {
    try {
      const tab = await getActiveTab();
      return await extensionApi.tabs.sendMessage(tab.id, message);
    } catch (_err) {
      return null;
    }
  }

  function setStatus(text, isWarn) {
    els.status.textContent = text;
    els.status.classList.toggle("warn", isWarn);
  }

  /** Show a speed in the readout and as the slider's spoken value. */
  function showSpeed(speed) {
    const label = Speed.formatSpeed(speed);
    els.current.textContent = label;
    // The thumb snaps to the slider's own steps and range, so assistive tech
    // would otherwise read 1.35 for 1.33x, or 4 for 8x.
    els.slider.ariaValueText = label;
  }

  function renderSpeed(speed) {
    showSpeed(speed);
    els.slider.value = String(speed);
    for (const btn of els.presets.querySelectorAll(".preset-btn")) {
      const active = Number(btn.dataset.speed) === speed;
      btn.classList.toggle("active", active);
      // Color alone does not tell a screen reader which preset is on.
      btn.ariaPressed = String(active);
    }
  }

  function renderSettings(settings) {
    els.enableOnWatch.checked = settings.enableOnWatch;
  }

  /**
   * One saved value. A change renders at once, is saved, then goes to the page.
   * Changes run one at a time, so an older one never lands after a newer one,
   * and only the latest reports its outcome. If neither step worked, the UI
   * returns to the last value that did.
   */
  function createField({ key, type, noun, fallback, render, saved, unsaved }) {
    let settled = null;
    let requests = 0;
    let pending = false;
    let queue = Promise.resolve();

    async function commit(value) {
      const isSaved = await extensionApi.storage.local
        .set({ [key]: value })
        .then(
          () => true,
          () => false,
        );
      const isApplied = (await sendToTab({ type, value }))?.ok === true;
      if (isSaved || isApplied) settled = value;
      return { isSaved, isApplied };
    }

    return {
      isEdited: () => requests > 0,
      /** Set the startup value without undoing an edit made meanwhile. */
      start(value) {
        settled ??= value;
        if (!pending) render(settled);
      },
      /** Resolves to true if the change took effect and is still the latest. */
      async change(value) {
        requests += 1;
        const request = requests;
        pending = true;
        render(value);
        queue = queue.then(() => commit(value));
        const { isSaved, isApplied } = await queue;
        if (request !== requests) return false;
        pending = false;

        if (isSaved && isApplied) {
          setStatus(saved(value), false);
        } else if (isApplied) {
          setStatus(unsaved, true);
        } else if (isSaved) {
          setStatus(
            `${saved(value)} Open or reload YouTube to apply it.`,
            true,
          );
        } else {
          render(settled ?? fallback);
          setStatus(`Couldn't save or apply that ${noun}.`, true);
        }
        return isSaved || isApplied;
      },
    };
  }

  const speedField = createField({
    key: "speed",
    type: "SET_SPEED",
    noun: "speed",
    fallback: Speed.DEFAULT_SPEED,
    render: renderSpeed,
    saved: (speed) => `Saved ${Speed.formatSpeed(speed)}.`,
    unsaved: "Speed set for this tab, but couldn't save the speed.",
  });

  const settingsField = createField({
    key: "settings",
    type: "SET_SETTINGS",
    noun: "setting",
    fallback: normalizeSettings(),
    render: renderSettings,
    saved: () => "Setting saved.",
    unsaved: "Applied for this tab, but couldn't save the setting.",
  });

  function buildPresets() {
    for (const speed of Speed.SPEED_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset-btn";
      btn.dataset.speed = String(speed);
      btn.textContent = Speed.formatSpeed(speed);
      btn.addEventListener("click", () => speedField.change(speed));
      els.presets.appendChild(btn);
    }
  }

  function wireControls() {
    // Preview while dragging; commit on release.
    els.slider.addEventListener("input", () => {
      showSpeed(Number(els.slider.value));
    });
    els.slider.addEventListener("change", () =>
      speedField.change(Number(els.slider.value)),
    );

    els.customForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const submitted = els.customInput.value;
      const speed = Speed.parseSpeed(submitted);
      if (speed === null) {
        setStatus(
          `Enter a speed between ${Speed.SPEED_MIN} and ${Speed.SPEED_MAX}.`,
          true,
        );
        return;
      }
      const applied = await speedField.change(speed);
      // Keep a rejected value, or one typed meanwhile, for the user to edit.
      if (applied && els.customInput.value === submitted) {
        els.customInput.value = "";
      }
    });

    els.reset.addEventListener("click", () =>
      speedField.change(Speed.DEFAULT_SPEED),
    );

    els.enableOnWatch.addEventListener("change", () =>
      settingsField.change({ enableOnWatch: els.enableOnWatch.checked }),
    );
  }

  async function bootstrap() {
    buildPresets();
    wireControls();

    const [stored, tab, state] = await Promise.all([
      extensionApi.storage.local.get(["speed", "settings"]).catch(() => ({})),
      getActiveTab().catch(() => null),
      sendToTab({ type: "GET_STATE" }),
    ]);

    // Prefer the live state from the content script; fall back to storage.
    const speed =
      Speed.parseSpeed(state?.speed) ??
      Speed.parseSpeed(stored.speed) ??
      Speed.DEFAULT_SPEED;
    const settings = normalizeSettings(state?.settings ?? stored.settings);
    speedField.start(speed);
    settingsField.start(settings);
    // An edit made meanwhile owns the status line.
    if (
      speedField.isEdited() ||
      settingsField.isEdited() ||
      els.status.textContent
    ) {
      return;
    }

    if (!/^https:\/\/(www|m)\.youtube\.com\//.test(tab?.url)) {
      setStatus("Open a YouTube tab to control playback.", true);
    } else if (!state) {
      // The tab was open before the extension loaded.
      setStatus("Reload this tab to control playback.", true);
    } else if (state.isShorts || (state.isWatch && settings.enableOnWatch)) {
      setStatus(`Selected speed: ${Speed.formatSpeed(speed)}.`, false);
    } else if (state.isWatch) {
      setStatus("Enable below to control regular videos.", false);
    } else {
      setStatus("Speed applies on Shorts (and videos, if enabled).", false);
    }
  }

  bootstrap();
})();
