// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Replace globals with test doubles; returns a function that restores them. */
export function replaceGlobals(doubles) {
  const originals = Object.keys(doubles).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  for (const [key, value] of Object.entries(doubles)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  return () => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  };
}

/** Let every promise chain settle; the doubles resolve without real timers. */
export async function flush() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}
