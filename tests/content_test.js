// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  FakeElement,
  FakeVideo,
  withContentScript,
} from "./helpers/content_harness.js";

const WATCH = "/watch?v=example";
const OFFSCREEN = { left: 1100, top: 0, width: 400, height: 400 };
const NO_LAYOUT = { left: 0, top: 0, width: 0, height: 0 };

/** Test the content script on one playing video with a saved speed of 2x. */
function testOnVideo(name, body, options = {}) {
  test(name, () => {
    const video = new FakeVideo();
    return withContentScript(
      { videos: [video], stored: { speed: 2 }, ...options },
      (env) => body(env, video),
    );
  });
}

const pauseSweeps = (env) => env.timers("interval", 100);

// ---- Choosing the video ---------------------------------------------------

testOnVideo("a lone video gets the saved speed, unmeasured", (_env, video) => {
  assert.deepEqual(video.rateWrites, [2]);
  // getBoundingClientRect forces a layout; one candidate needs no ranking.
  assert.equal(video.rectReads, 0);
});

for (const [name, skipped, chosen] of [
  ["visible beats an earlier off-screen one", { rect: OFFSCREEN }, {}],
  [
    "the largest visible one wins",
    { rect: { left: 50, top: 50, width: 200, height: 200 } },
    { rect: { left: 300, top: 100, width: 500, height: 500 } },
  ],
  [
    "without layout, playing beats merely sourced",
    { rect: NO_LAYOUT, paused: true },
    { rect: NO_LAYOUT, currentSrc: "" },
  ],
]) {
  test(`active video: ${name}`, async () => {
    const other = new FakeVideo(skipped);
    const active = new FakeVideo(chosen);
    const options = { videos: [other, active], stored: { speed: 2 } };
    await withContentScript(options, async (env) => {
      assert.deepEqual(other.rateWrites, []);
      assert.deepEqual(active.rateWrites, [2]);

      // P must pick the same video as the speed does.
      const wasPlaying = !active.paused;
      await env.press("p");
      assert.equal(other.pauseCalls, 0);
      assert.equal(active.pauseCalls, wasPlaying ? 1 : 0);
    });
  });
}

// ---- Startup --------------------------------------------------------------

test("changes during startup beat the older storage snapshot", async () => {
  const read = Promise.withResolvers();
  const options = { path: WATCH, storageRead: read.promise };
  await withContentScript(options, async (env) => {
    const replies = [
      env.send("SET_SPEED", 2),
      env.send("SET_SETTINGS", { enableOnWatch: true }),
    ];
    read.resolve({ speed: 1, settings: { enableOnWatch: false } });
    await Promise.all(replies);

    const state = await env.send("GET_STATE");
    assert.equal(state.speed, 2);
    assert.deepEqual(state.settings, { enableOnWatch: true });
  });
});

test("a storage event equal to the default beats the snapshot", async () => {
  const read = Promise.withResolvers();
  await withContentScript({ storageRead: read.promise }, async (env) => {
    await env.changeStorage({ speed: { newValue: 1 } });
    read.resolve({ speed: 2 });
    assert.equal((await env.send("GET_STATE")).speed, 1);
  });
});

test("a key pressed during startup steps from the saved speed", async () => {
  const read = Promise.withResolvers();
  await withContentScript({ storageRead: read.promise }, async (env) => {
    const event = await env.press("]");
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(env.storageWrites, []);

    read.resolve({ speed: 2 });
    assert.equal((await env.send("GET_STATE")).speed, 2.25);
    assert.deepEqual(env.storageWrites, [{ speed: 2.25 }]);
  });
});

test("a popup speed beats a shortcut queued before it", async () => {
  const read = Promise.withResolvers();
  const video = new FakeVideo();
  const options = { videos: [video], storageRead: read.promise };
  await withContentScript(options, async (env) => {
    await env.press("]");
    const reply = env.send("SET_SPEED", 3);
    read.resolve({ speed: 2 });
    assert.equal((await reply).speed, 3);
    assert.deepEqual(env.storageWrites, [{ speed: 2.25 }, { speed: 3 }]);

    // The browser reports both writes back to the page.
    for (const { speed } of [...env.storageWrites]) {
      await env.changeStorage({ speed: { newValue: speed } });
    }
    assert.equal(video.playbackRate, 3);
  });
});

test("GET_STATE during startup answers with the stored values", async () => {
  const read = Promise.withResolvers();
  const options = { path: WATCH, storageRead: read.promise };
  await withContentScript(options, async (env) => {
    const state = env.send("GET_STATE");
    read.resolve({ speed: 2, settings: { enableOnWatch: true } });
    assert.deepEqual(await state, {
      ok: true,
      speed: 2,
      isShorts: false,
      isWatch: true,
      settings: { enableOnWatch: true },
    });
  });
});

test("a failed storage read falls back to the defaults", async () => {
  const read = Promise.withResolvers();
  const { error } = console;
  console.error = () => {};
  try {
    await withContentScript({ storageRead: read.promise }, async (env) => {
      read.reject(new Error("storage down"));
      assert.equal((await env.send("GET_STATE")).speed, 1);
    });
  } finally {
    console.error = error;
  }
});

// ---- DOM churn and navigation ---------------------------------------------

testOnVideo(
  "mutations on an inactive route queue no frame and no scan",
  (env, video) => {
    const baseline = env.queryCount;
    env.mutate();
    env.mutate();
    assert.equal(env.queryCount, baseline);
    assert.equal(env.pendingFrames, 0);
    assert.deepEqual(video.rateWrites, []);
  },
  { path: "/" },
);

test("a mutation burst costs one scan and finds a new video", async () => {
  const videos = [
    new FakeVideo({ rect: { left: 50, top: 50, width: 200, height: 200 } }),
  ];
  await withContentScript({ videos, stored: { speed: 2 } }, (env) => {
    const mounted = new FakeVideo();
    videos.push(mounted);
    env.mutate();
    env.mutate();
    env.mutate();
    assert.equal(env.pendingFrames, 1);

    const baseline = env.queryCount;
    env.runFrames();
    assert.equal(env.queryCount, baseline + 1);
    assert.deepEqual(mounted.rateWrites, [2]);
  });
});

testOnVideo(
  "leaving for an inactive route resets the video to 1x",
  (env, video) => {
    env.navigate("/");
    assert.deepEqual(video.rateWrites, [2, 1]);
    // The saved speed stays.
    assert.deepEqual(env.storageWrites, []);
  },
);

testOnVideo("a URL change without YouTube's event is noticed", (env, video) => {
  env.setPath("/");
  env.mutate();
  assert.deepEqual(video.rateWrites, [2, 1]);
});

testOnVideo("moving between Shorts keeps the speed", (env, video) => {
  env.navigate("/shorts/next");
  for (const delay of [0, 250]) {
    for (const timer of env.timers("timeout", delay)) env.runTimer(timer);
  }
  assert.deepEqual(video.rateWrites, [2]);
});

testOnVideo("a drifted rate is reasserted once", (_env, video) => {
  video.playbackRate = 1; // YouTube's reset
  video.emit("ratechange");
  assert.deepEqual(video.rateWrites, [2, 1, 2]);
  video.emit("ratechange");
  assert.deepEqual(video.rateWrites, [2, 1, 2]);
});

// Every callback must notice on its own that the page became inactive.
for (const trigger of [
  "interval",
  "frame",
  "ratechange",
  "matching ratechange",
  "play",
  "paused play",
  "paused playing",
  "paused sweep",
]) {
  testOnVideo(`inactive page: ${trigger} releases`, async (env, video) => {
    const [poll] = env.timers("interval", 1000);
    if (trigger.startsWith("paused")) await env.press("p");
    if (trigger === "frame") env.mutate();
    const baseline = env.queryCount;
    env.setPath("/");

    if (trigger === "interval") env.runTimer(poll);
    else if (trigger === "frame") env.runFrames();
    else if (trigger === "paused sweep") env.runTimer(pauseSweeps(env)[0]);
    else {
      if (trigger === "ratechange") video.playbackRate = 1.25;
      if (trigger.startsWith("paused")) await video.play();
      video.emit(trigger.split(" ").at(-1));
      assert.equal(video.paused, false);
    }
    assert.equal(video.playbackRate, 1);
    assert.deepEqual(pauseSweeps(env), []);

    // From here on the video is the page's own.
    video.playbackRate = 1.25;
    video.emit("ratechange");
    await video.play();
    video.emit("play");
    video.emit("playing");
    env.runTimer(poll);
    assert.equal(video.playbackRate, 1.25);
    assert.equal(video.paused, false);
    assert.equal(env.queryCount, baseline);
    assert.deepEqual(env.storageWrites, []);
    assert.equal((await env.send("GET_STATE")).speed, 2);
  });
}

// ---- Settings -------------------------------------------------------------

testOnVideo(
  "enabling regular videos applies the speed at once",
  async (env, video) => {
    assert.deepEqual(video.rateWrites, []);
    await env.send("SET_SETTINGS", { enableOnWatch: true });
    assert.deepEqual(video.rateWrites, [2]);
  },
  { path: WATCH },
);

for (const [source, optOut] of [
  ["message", (env) => env.send("SET_SETTINGS", { enableOnWatch: false })],
  [
    "storage event",
    (env) =>
      env.changeStorage({ settings: { newValue: { enableOnWatch: false } } }),
  ],
  ["removed key", (env) => env.changeStorage({ settings: {} })],
]) {
  testOnVideo(
    `opting out by ${source} ends speed and pause control`,
    async (env, video) => {
      assert.equal(video.playbackRate, 2);
      await env.press("p");
      assert.equal(pauseSweeps(env).length, 1);

      await optOut(env);
      assert.equal(video.paused, true);
      assert.equal(video.playbackRate, 1);
      assert.deepEqual(pauseSweeps(env), []);
      // Writing back a storage event would loop.
      assert.deepEqual(
        env.storageWrites,
        source === "message" ? [{ settings: { enableOnWatch: false } }] : [],
      );
      const state = await env.send("GET_STATE");
      assert.deepEqual(state.settings, { enableOnWatch: false });

      await video.play();
      video.emit("play");
      video.emit("playing");
      assert.equal(video.paused, false);
      assert.equal(video.pauseCalls, 1);
    },
    {
      path: WATCH,
      stored: { speed: 2, settings: { enableOnWatch: true } },
    },
  );
}

// ---- Pause / play ---------------------------------------------------------

testOnVideo(
  "P pauses, resumes and re-pauses with one sweep",
  async (env, v) => {
    await env.press("p");
    assert.equal(v.pauseCalls, 1);
    assert.equal(pauseSweeps(env).length, 1);

    await env.press("p");
    assert.equal(v.playCalls, 1);
    assert.deepEqual(pauseSweeps(env), []);

    await env.press("p");
    assert.equal(v.pauseCalls, 2);
    assert.equal(pauseSweeps(env).length, 1);

    // YouTube resumes behind our back; the sweep pauses again.
    await v.play();
    env.runTimer(pauseSweeps(env)[0]);
    assert.equal(v.paused, true);
    assert.equal(pauseSweeps(env).length, 1);
  },
);

testOnVideo("a held P keeps the pause; a new key ends it", async (env, v) => {
  await env.press("p");
  await env.press("p", { repeat: true });
  await v.play();
  v.emit("play");
  assert.equal(v.paused, true);

  await env.press("k");
  assert.deepEqual(pauseSweeps(env), []);
  await v.play();
  v.emit("play");
  assert.equal(v.paused, false);
});

testOnVideo("navigation ends the pause", async (env) => {
  await env.press("p");
  env.navigate("/shorts/next");
  assert.deepEqual(pauseSweeps(env), []);
});

testOnVideo("P uses YouTube's own play button", async (env, video) => {
  let clicks = 0;
  const button = {
    getBoundingClientRect: () => ({ width: 40, height: 40 }),
    click() {
      clicks += 1;
      video.paused = !video.paused;
    },
  };
  video.player = { querySelector: () => button };

  await env.press("p");
  assert.equal(clicks, 1);
  assert.equal(video.paused, true);
  assert.equal(pauseSweeps(env).length, 1);

  await env.press("p");
  assert.equal(clicks, 2);
  assert.equal(video.paused, false);
  assert.equal(video.playCalls, 0);
  assert.deepEqual(pauseSweeps(env), []);
});

// ---- Speed keys -----------------------------------------------------------

for (const [name, key, init, expected] of [
  ["] steps up", "]", { code: "BracketRight" }, 2.25],
  ["[ steps down", "[", { code: "BracketLeft" }, 1.75],
  ["Backspace resets", "Backspace", { code: "Backspace" }, 1],
  // AltGr reports as Ctrl+Alt.
  [
    "AltGr+[ steps down",
    "[",
    { ctrlKey: true, altKey: true, altGraph: true },
    1.75,
  ],
  // The typed character wins over the physical position.
  ["[ typed on the ] key", "[", { code: "BracketRight" }, 1.75],
  ["] typed on the [ key", "]", { code: "BracketLeft" }, 2.25],
  ["Backspace on the ] key", "Backspace", { code: "BracketRight" }, 1],
  ["another character on the [ key", "x", { code: "BracketLeft" }, 1.75],
]) {
  testOnVideo(`keys: ${name}`, async (env, video) => {
    const event = await env.press(key, init);
    assert.equal(event.defaultPrevented, true);
    assert.equal(video.playbackRate, expected);
    assert.deepEqual(env.storageWrites, [{ speed: expected }]);
  });
}

testOnVideo("keys: p typed on the ] key pauses", async (env, video) => {
  await env.press("p", { code: "BracketRight" });
  assert.equal(video.paused, true);
  assert.equal(video.playbackRate, 2);
});

const textField = new FakeElement();
textField.editable = true;

for (const [name, key, init, options] of [
  ["Cmd+]", "]", { metaKey: true }],
  ["Ctrl+[", "[", { ctrlKey: true }],
  ["Alt+Backspace", "Backspace", { altKey: true }],
  ["Ctrl+P", "p", { ctrlKey: true }],
  ["Shift+P, YouTube's previous-video key,", "P", { shiftKey: true }],
  ["a held ]", "]", { repeat: true }],
  ["an inherited property name", "toString", {}],
  ["typing in a field", "]", { target: textField }],
  ["a regular video without opt-in", "]", {}, { path: WATCH }],
]) {
  testOnVideo(
    `keys: ${name} is left alone`,
    async (env, video) => {
      const writes = [...video.rateWrites];
      const event = await env.press(key, init);
      assert.equal(event.defaultPrevented, false);
      assert.equal(video.pauseCalls, 0);
      assert.deepEqual(video.rateWrites, writes);
      assert.deepEqual(env.storageWrites, []);
    },
    options,
  );
}

// ---- Popup speed changes and the badge ------------------------------------

testOnVideo("a popup speed applies and is saved", async (env, v) => {
  const reply = await env.send("SET_SPEED", 3);
  assert.equal(reply.ok, true);
  assert.equal(reply.speed, 3);
  assert.deepEqual(v.rateWrites, [2, 3]);
  assert.deepEqual(env.storageWrites, [{ speed: 3 }]);
});

/** DOM parent whose appendChild moves a child like the real one. */
function fakeContainer() {
  return {
    children: [],
    appendChild(child) {
      const siblings = child.parentNode?.children;
      siblings?.splice(siblings.indexOf(child), 1);
      this.children.push(child);
      child.parentNode = this;
    },
  };
}

test("the badge follows the player in and out of fullscreen", async () => {
  const body = fakeContainer();
  const player = fakeContainer();
  const options = { videos: [new FakeVideo()], stored: { speed: 2 }, body };
  await withContentScript(options, async (env) => {
    await env.press("]");
    const [badge] = body.children;
    assert.equal(badge.textContent, "\u26A1 2.25x");

    env.document.fullscreenElement = player;
    await env.press("]");
    assert.deepEqual(body.children, []);
    assert.equal(player.children[0], badge);
    assert.equal(badge.textContent, "\u26A1 2.5x");

    env.document.fullscreenElement = null;
    await env.press("[");
    assert.deepEqual(player.children, []);
    assert.equal(body.children[0], badge);
  });
});

test("no badge on a page the extension leaves alone", async () => {
  const video = new FakeVideo();
  const body = fakeContainer();
  await withContentScript(
    { path: WATCH, videos: [video], body },
    async (env) => {
      assert.equal((await env.send("SET_SPEED", 3)).speed, 3);
      assert.deepEqual(video.rateWrites, []);
      assert.deepEqual(body.children, []);
    },
  );
});
