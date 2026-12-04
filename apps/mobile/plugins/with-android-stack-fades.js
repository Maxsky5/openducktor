const { withDangerousMod } = require("expo/config-plugins");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

// The native stack needs a nonzero duration to send transition events.
const FADE_DURATION_MS = 20;

const alpha = (from, to) => `<?xml version="1.0" encoding="utf-8"?>
<alpha xmlns:android="http://schemas.android.com/apk/res/android"
    android:fromAlpha="${from}"
    android:toAlpha="${to}"
    android:duration="${FADE_DURATION_MS}" />
`;

/** @param {import("expo/config-plugins").ExpoConfig} config */
module.exports = (config) =>
  withDangerousMod(config, [
    "android",
    async (modConfig) => {
      // The native stack's fade option draws a pushed screen above the departing screen.
      const directory = join(modConfig.modRequest.platformProjectRoot, "app/src/main/res/anim");
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "rns_fade_in.xml"), alpha("1.0", "1.0"));
      writeFileSync(join(directory, "rns_fade_out.xml"), alpha("1.0", "0.0"));
      return modConfig;
    },
  ]);
