// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from "bun:test";
import assert from "node:assert/strict";
import { flush } from "./helpers/globals.js";
import { withPopup } from "./helpers/popup_harness.js";

const OFF = { enableOnWatch: false };
const ON = { enableOnWatch: true };

// The error text must never reach the status line.
function fail() {
  throw new Error("SENTINEL");
}

function testPopup(name, options, body) {
  test(name, () => withPopup(options, body));
}

testPopup(
  "startup shows the saved speed and all presets",
  { stored: { speed: 1.5 } },
  ({ els, presets, speed }) => {
    assert.equal(speed, "1.5x");
    assert.equal(els.slider.value, "1.5");
    assert.equal(els.slider.ariaValueText, "1.5x");
    assert.equal(presets.length, 10);
    // Only the matching preset reports itself as pressed.
    assert.deepEqual(
      presets
        .filter((btn) => btn.ariaPressed === "true")
        .map((btn) => btn.dataset.speed),
      ["1.5"],
    );
  },
);

testPopup(
  "the slider speaks the real speed, also while dragging",
  // 8x is past the slider's 4x end, where the thumb stops.
  { stored: { speed: 8 } },
  async (env) => {
    assert.equal(env.els.slider.ariaValueText, "8x");

    env.els.slider.value = "2.5";
    await env.els.slider.dispatch("input");
    assert.equal(env.speed, "2.5x");
    assert.equal(env.els.slider.ariaValueText, "2.5x");
    // A drag only previews; releasing the slider saves.
    assert.deepEqual(env.saves, []);
    await env.els.slider.dispatch("change");
    assert.deepEqual(env.saves, [{ speed: 2.5 }]);
  },
);

testPopup(
  "presets and reset save their speed and tell the page",
  { stored: { speed: 1.5 } },
  async (env) => {
    const preset = env.presets.find((btn) => btn.dataset.speed === "3");
    await preset.dispatch("click");
    assert.equal(env.speed, "3x");
    await env.els.reset.dispatch("click");
    assert.equal(env.speed, "1x");
    assert.deepEqual(env.saves, [{ speed: 3 }, { speed: 1 }]);
    assert.deepEqual(env.messages.slice(1), [
      { type: "SET_SPEED", value: 3 },
      { type: "SET_SPEED", value: 1 },
    ]);
  },
);

testPopup(
  "an invalid custom speed is refused and kept for editing",
  { stored: { speed: 1.5 } },
  async (env) => {
    await env.submitCustom("0");
    assert.equal(env.speed, "1.5x");
    assert.equal(env.els["custom-input"].value, "0");
    assert.deepEqual(env.saves, []);
    assert.deepEqual(env.status, {
      text: "Enter a speed between 0.1 and 16.",
      warn: true,
    });
  },
);

for (const [outcome, failures, speedStatus, settingStatus] of [
  [
    "saved and applied",
    {},
    { text: "Saved 2x.", warn: false },
    { text: "Setting saved.", warn: false },
  ],
  [
    "only applied",
    { onSave: fail },
    {
      text: "Speed set for this tab, but couldn't save the speed.",
      warn: true,
    },
    {
      text: "Applied for this tab, but couldn't save the setting.",
      warn: true,
    },
  ],
  [
    "only saved",
    { onSend: fail },
    { text: "Saved 2x. Open or reload YouTube to apply it.", warn: true },
    { text: "Setting saved. Open or reload YouTube to apply it.", warn: true },
  ],
  [
    "neither",
    { onSave: fail, onSend: fail },
    { text: "Couldn't save or apply that speed.", warn: true },
    { text: "Couldn't save or apply that setting.", warn: true },
  ],
]) {
  const works = outcome !== "neither";
  testPopup(
    `a change that is ${outcome} says so`,
    { stored: { speed: 1.5, settings: OFF }, ...failures },
    async (env) => {
      await env.submitCustom("2");
      assert.equal(env.speed, works ? "2x" : "1.5x");
      assert.equal(env.els["custom-input"].value, works ? "" : "2");
      assert.deepEqual(env.status, speedStatus);

      await env.toggleWatch(true);
      assert.equal(env.watchEnabled, works);
      assert.deepEqual(env.status, settingStatus);
    },
  );
}

for (const [field, change, read, saves] of [
  [
    "speed",
    [(env) => env.submitCustom("2"), (env) => env.submitCustom("3")],
    (env) => env.speed,
    [{ speed: 2 }, { speed: 3 }],
  ],
  [
    "settings",
    [(env) => env.toggleWatch(true), (env) => env.toggleWatch(false)],
    (env) => env.watchEnabled,
    [{ settings: ON }, { settings: OFF }],
  ],
]) {
  test(`${field}: overlapping changes run in order; a stale failure is silent`, async () => {
    const saving = [Promise.withResolvers(), Promise.withResolvers()];
    const options = {
      stored: { speed: 1.5, settings: OFF },
      onSave: (call) => saving[call - 1].promise,
      onSend: (call) => call === 1 && fail(),
    };
    await withPopup(options, async (env) => {
      const startStatus = env.status;
      const older = change[0](env);
      await flush();
      const newer = change[1](env);
      await flush();
      const latest = read(env);
      // The newer change shows at once but waits for the older one to settle.
      assert.deepEqual(env.saves, saves.slice(0, 1));

      saving[0].reject(new Error("storage down"));
      await older;
      assert.equal(read(env), latest);
      assert.deepEqual(env.status, startStatus);
      if (field === "speed") assert.equal(env.els["custom-input"].value, "3");

      await flush();
      assert.deepEqual(env.saves, saves);
      saving[1].resolve();
      await newer;
      assert.equal(read(env), latest);
      assert.equal(env.els["custom-input"].value, "");
      assert.equal(env.status.warn, false);
    });
  });
}

// ---- Edits made while the popup is still starting -------------------------

for (const slow of ["stored", "state"]) {
  test(`startup: a late ${slow} read keeps edits and their rollback values`, async () => {
    const initial = { speed: 1.5, settings: OFF };
    const read = Promise.withResolvers();
    let broken = false;
    const failLater = () => broken && fail();
    const options = {
      stored: initial,
      state: initial,
      [slow]: read.promise,
      onSave: failLater,
      onSend: failLater,
    };
    await withPopup(options, async (env) => {
      await env.submitCustom("2");
      await env.toggleWatch(true);
      const { status } = env;
      read.resolve(initial);
      await flush();
      assert.equal(env.speed, "2x");
      assert.equal(env.watchEnabled, true);
      assert.deepEqual(env.status, status);

      broken = true;
      await env.submitCustom("3");
      await env.toggleWatch(false);
      assert.equal(env.speed, "2x");
      assert.equal(env.watchEnabled, true);
    });
  });
}

for (const [name, edit, speed, watch] of [
  ["speed", (env) => env.submitCustom("2"), "2x", true],
  ["settings", (env) => env.toggleWatch(false), "1.5x", false],
]) {
  test(`startup: editing ${name} keeps the other field's saved value`, async () => {
    const initial = { speed: 1.5, settings: ON };
    const read = Promise.withResolvers();
    const options = { stored: initial, state: read.promise };
    await withPopup(options, async (env) => {
      await edit(env);
      read.resolve(initial);
      await flush();
      assert.equal(env.speed, speed);
      assert.equal(env.watchEnabled, watch);
    });
  });
}

test("startup: failed early edits still get the saved values", async () => {
  const initial = { speed: 1.5, settings: ON };
  const read = Promise.withResolvers();
  const options = {
    stored: initial,
    state: read.promise,
    onSave: fail,
    onSend: fail,
  };
  await withPopup(options, async (env) => {
    await env.submitCustom("2");
    await env.toggleWatch(false);
    const { status } = env;
    read.resolve(initial);
    await flush();
    assert.equal(env.speed, "1.5x");
    assert.equal(env.watchEnabled, true);
    assert.deepEqual(env.status, status);
    assert.equal(status.warn, true);
  });
});

for (const works of [true, false]) {
  test(`startup: pending edits that ${works ? "succeed" : "fail"} settle after it`, async () => {
    const initial = { speed: 1.5, settings: ON };
    const read = Promise.withResolvers();
    const saving = Promise.withResolvers();
    const options = {
      stored: initial,
      state: read.promise,
      onSave: () => saving.promise,
      onSend: () => works || fail(),
    };
    await withPopup(options, async (env) => {
      const edits = [env.submitCustom("2"), env.toggleWatch(false)];
      read.resolve(initial);
      await flush();
      assert.equal(env.speed, "2x");
      assert.equal(env.watchEnabled, false);

      if (works) saving.resolve();
      else saving.reject(new Error("storage down"));
      await Promise.all(edits);
      assert.equal(env.speed, works ? "2x" : "1.5x");
      assert.equal(env.watchEnabled, !works);
    });
  });
}

test("startup asks the page without waiting for storage", async () => {
  const read = Promise.withResolvers();
  const options = { stored: read.promise, state: { speed: 2, isShorts: true } };
  await withPopup(options, async (env) => {
    assert.deepEqual(env.messages, [{ type: "GET_STATE" }]);
    read.resolve({ speed: 1.5 });
    await flush();
    assert.equal(env.speed, "2x");
  });
});

const watchPage = { speed: 2, isWatch: true };
for (const [name, options, text, warn] of [
  [
    "another site",
    { url: "https://example.test/" },
    "Open a YouTube tab to control playback.",
    true,
  ],
  [
    "a YouTube tab that does not answer",
    {},
    "Reload this tab to control playback.",
    true,
  ],
  [
    "a Short",
    { state: { speed: 2, isShorts: true } },
    "Selected speed: 2x.",
    false,
  ],
  [
    "a regular video with opt-in",
    { state: { ...watchPage, settings: ON } },
    "Selected speed: 2x.",
    false,
  ],
  [
    "a regular video without opt-in",
    { state: { ...watchPage, settings: OFF } },
    "Enable below to control regular videos.",
    false,
  ],
  [
    "another YouTube page",
    { state: { speed: 2 } },
    "Speed applies on Shorts (and videos, if enabled).",
    false,
  ],
]) {
  testPopup(`startup status on ${name}`, options, (env) => {
    assert.deepEqual(env.status, { text, warn });
  });
}

// ---- Custom input ---------------------------------------------------------

test("the browser accepts every custom speed the parser does", async () => {
  const html = await Bun.file(`${import.meta.dir}/../src/popup.html`).text();
  const input = html.match(/<input[^>]*id="custom-input"[^>]*>/)?.[0] ?? "";
  const { SPEED_MIN, SPEED_MAX } = globalThis.YTShortsSpeed;

  // The browser validates before popup.js sees the value. A step coarser
  // than the parser's two decimals makes it refuse speeds such as 1.33.
  for (const attribute of [
    'step="0.01"',
    `min="${SPEED_MIN}"`,
    `max="${SPEED_MAX}"`,
  ]) {
    assert(input.includes(attribute), attribute);
  }
});

for (const draft of ["3", "2.00"]) {
  test(`saving keeps ${draft} typed meanwhile`, async () => {
    const saving = Promise.withResolvers();
    await withPopup({ onSave: () => saving.promise }, async (env) => {
      const submitted = env.submitCustom("2");
      await flush();
      env.els["custom-input"].value = draft;
      saving.resolve();
      await submitted;
      assert.equal(env.els["custom-input"].value, draft);
    });
  });
}
