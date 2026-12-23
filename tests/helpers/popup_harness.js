// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import "../../lib/speed.js";
import "../../lib/settings.js";
import { flush, replaceGlobals } from "./globals.js";

// A new query string per run makes the module loader evaluate a fresh copy,
// like opening the popup.
let runs = 0;
const html = await Bun.file(`${import.meta.dir}/../../src/popup.html`).text();

function createFakeElement() {
  const listeners = new Map();
  const classes = new Set();
  return {
    textContent: "",
    value: "",
    checked: false,
    dataset: {},
    children: [],
    classList: {
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    querySelectorAll() {
      return this.children;
    },
    appendChild(child) {
      this.children.push(child);
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    /** Fire an event; resolves when its (possibly async) handler is done. */
    dispatch: async (type) => listeners.get(type)({ preventDefault() {} }),
  };
}

/**
 * Run a fresh copy of the real popup script against browser doubles, pass its
 * environment to `body`, then restore the globals.
 *
 * Options:
 * - `url`: the active tab's address (default a YouTube Short).
 * - `stored`: the startup storage read, or a promise for it.
 * - `state`: the GET_STATE response, or a promise for it. Without it no content
 *   script answers.
 * - `onSave(call)` / `onSend(call)`: run for each save and each change sent to
 *   the page, with the call number; throw or reject to make it fail.
 */
export async function withPopup(options, body) {
  const { url = "https://www.youtube.com/shorts/example", stored = {} } =
    options;
  const els = {};
  const saves = [];
  const messages = [];
  let sends = 0;

  const env = {
    els,
    saves,
    messages,
    get speed() {
      return els["current-speed"].textContent;
    },
    get watchEnabled() {
      return els["enable-on-watch"].checked;
    },
    get status() {
      const { textContent, classList } = els.status;
      return { text: textContent, warn: classList.contains("warn") };
    },
    get presets() {
      return els.presets.children;
    },
    submitCustom(value) {
      els["custom-input"].value = value;
      return els["custom-form"].dispatch("submit");
    },
    toggleWatch(checked) {
      els["enable-on-watch"].checked = checked;
      return els["enable-on-watch"].dispatch("change");
    },
  };

  const restore = replaceGlobals({
    browser: {
      tabs: {
        query: async () => [{ id: 1, url }],
        async sendMessage(_tabId, message) {
          messages.push(message);
          if (message.type === "GET_STATE") {
            if ("state" in options) return options.state;
            throw new Error("no content script");
          }
          await options.onSend?.(++sends);
          return { ok: true };
        },
      },
      storage: {
        local: {
          get: async () => stored,
          async set(value) {
            saves.push(value);
            await options.onSave?.(saves.length);
          },
        },
      },
    },
    document: {
      getElementById(id) {
        if (!html.includes(`id="${id}"`)) return null;
        els[id] ??= createFakeElement();
        return els[id];
      },
      createElement: createFakeElement,
    },
  });
  try {
    await import(`../../src/popup.js?run=${++runs}`);
    await flush();
    await body(env);
  } finally {
    await flush();
    restore();
  }
}
