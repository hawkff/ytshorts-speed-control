// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import "../../lib/speed.js";
import "../../lib/settings.js";
import { flush, replaceGlobals } from "./globals.js";

// Each run imports the script under a new query string, which makes the module
// loader evaluate a fresh copy, like a page load.
let runs = 0;

/** A video double: playing, sourced and fully visible unless told otherwise. */
export class FakeVideo extends EventTarget {
  paused = false;
  ended = false;
  readyState = 4;
  currentSrc = "https://example.test/video.mp4";
  rect = { left: 100, top: 100, width: 400, height: 400 };
  /** What closest() finds: the player that owns this video. */
  player = null;
  rateWrites = [];
  pauseCalls = 0;
  playCalls = 0;
  rectReads = 0;
  #rate = 1;

  constructor(overrides = {}) {
    super();
    Object.assign(this, overrides);
  }
  get playbackRate() {
    return this.#rate;
  }
  set playbackRate(value) {
    this.#rate = value;
    this.rateWrites.push(value);
  }
  getBoundingClientRect() {
    this.rectReads += 1;
    const { left, top, width, height } = this.rect;
    return { ...this.rect, right: left + width, bottom: top + height };
  }
  closest() {
    return this.player;
  }
  pause() {
    this.pauseCalls += 1;
    this.paused = true;
  }
  async play() {
    this.playCalls += 1;
    this.paused = false;
  }
  emit(type) {
    this.dispatchEvent(new Event(type));
  }
}

/** Element double; `editable` is the answer to the text-field selector. */
export class FakeElement {
  style = {};
  editable = false;
  matches() {
    return this.editable;
  }
}

/**
 * Run a fresh copy of the real content script against browser doubles, pass
 * its environment to `body`, then restore the globals.
 *
 * Options: `path` (default a Short), `videos`, `stored`, `body` (the
 * document's), and `storageRead`, a promise that replaces the startup read.
 */
export async function withContentScript(options, body) {
  const { path = "/shorts/example", videos = [], stored = {} } = options;
  const window = new EventTarget();
  const timers = new Map();
  const frames = [];
  const elements = [];
  const storageWrites = [];
  let nextHandle = 1;
  let queryCount = 0;
  let onMessage;
  let onStorageChange;
  let onMutation = () => {};

  const addTimer = (kind) => (callback, delay) => {
    timers.set(nextHandle, { kind, callback, delay, handle: nextHandle });
    return nextHandle++;
  };
  const clearTimer = (handle) => timers.delete(handle);
  const location = {};
  const document = {
    body: options.body ?? null,
    fullscreenElement: null,
    querySelectorAll() {
      queryCount += 1;
      return videos;
    },
    getElementById: (id) => elements.find((el) => el.id === id) ?? null,
    createElement() {
      elements.push(new FakeElement());
      return elements.at(-1);
    },
  };

  const env = {
    document,
    storageWrites,
    get queryCount() {
      return queryCount;
    },
    get pendingFrames() {
      return frames.length;
    },
    timers: (kind, delay) =>
      [...timers.values()].filter((t) => t.kind === kind && t.delay === delay),
    runTimer({ kind, handle, callback }) {
      if (kind === "timeout") timers.delete(handle);
      callback();
    },
    runFrames() {
      for (const callback of frames.splice(0)) callback();
    },
    /** Change the URL without any navigation event. */
    setPath(next) {
      location.pathname = next.split("?")[0];
      location.href = `https://www.youtube.com${next}`;
    },
    navigate(next) {
      env.setPath(next);
      window.dispatchEvent(new Event("yt-navigate-finish"));
    },
    mutate: () => onMutation(),
    /** Resolves with the script's response. */
    send: (type, value) =>
      new Promise((resolve) => onMessage({ type, value }, {}, resolve)),
    /** Resolves with the event once the script has acted on it. */
    async press(key, { code = "", target = null, altGraph, ...init } = {}) {
      const event = new Event("keydown", { cancelable: true });
      Object.assign(event, { key, code, ...init });
      event.getModifierState = () => altGraph === true;
      Object.defineProperty(event, "target", { value: target });
      window.dispatchEvent(event);
      await flush();
      return event;
    },
    async changeStorage(changes) {
      onStorageChange(changes, "local");
      await flush();
    },
  };
  env.setPath(path);

  const restore = replaceGlobals({
    browser: {
      runtime: {
        onMessage: { addListener: (listener) => (onMessage = listener) },
      },
      storage: {
        local: {
          get: async () => options.storageRead ?? stored,
          set: async (value) => void storageWrites.push(value),
        },
        onChanged: { addListener: (listener) => (onStorageChange = listener) },
      },
    },
    document,
    location,
    Element: FakeElement,
    MutationObserver: class {
      constructor(callback) {
        onMutation = callback;
      }
      observe() {}
    },
    innerWidth: 1000,
    innerHeight: 1000,
    requestAnimationFrame: (callback) => frames.push(callback),
    setTimeout: addTimer("timeout"),
    clearTimeout: clearTimer,
    setInterval: addTimer("interval"),
    clearInterval: clearTimer,
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
  });
  try {
    await import(`../../src/content.js?run=${++runs}`);
    await flush();
    await body(env);
  } finally {
    await flush();
    restore();
  }
}
