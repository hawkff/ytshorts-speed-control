// Copyright (C) 2026 hawkff
// SPDX-License-Identifier: AGPL-3.0-or-later
import { join } from "node:path";
import { $ } from "bun";
import firefoxManifest from "../manifest.firefox.json" with { type: "json" };
import manifest from "../manifest.json" with { type: "json" };

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");
await $`rm -rf ${dist} && mkdir ${dist}`;

for (const [browser, extra] of [
  ["chrome", {}],
  ["firefox", firefoxManifest],
]) {
  const archive = join(
    dist,
    `ytshorts-speed-control-v${manifest.version}-${browser}.zip`,
  );
  const merged = join(dist, "manifest.json");
  // The shared manifest wins, so both ZIPs carry the released version.
  await Bun.write(merged, JSON.stringify({ ...extra, ...manifest }, null, 2));
  await $`zip -qjX ${archive} ${merged}`;
  // Skips the icon source and hidden files such as macOS ._* metadata.
  await $`zip -qrDX ${archive} LICENSE icons lib src -x ${"*.svg"} ${"*/.*"}`.cwd(
    root,
  );
  await $`rm ${merged}`;
  console.log(archive);
}
