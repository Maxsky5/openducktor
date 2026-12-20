const { withDangerousMod } = require("expo/config-plugins");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

// The native stack needs a nonzero duration to send transition events.
const FADE_DURATION_MS = 20;
// Fast ease-out horizontal slide transitions for pushed detail screens on Android.
const SLIDE_OPEN_MS = 160;
const SLIDE_CLOSE_MS = 135;

const alpha = (from, to) => `<?xml version="1.0" encoding="utf-8"?>
<alpha xmlns:android="http://schemas.android.com/apk/res/android"
    android:fromAlpha="${from}"
    android:toAlpha="${to}"
    android:duration="${FADE_DURATION_MS}" />
`;

const slideX = (fromX, toX, durationMs) => `<?xml version="1.0" encoding="utf-8"?>
<translate xmlns:android="http://schemas.android.com/apk/res/android"
    android:duration="${durationMs}"
    android:interpolator="@android:interpolator/linear_out_slow_in"
    android:fromXDelta="${fromX}"
    android:toXDelta="${toX}" />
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
      // Override react-native-screens ios_from_right with a responsive ease-out slide.
      writeFileSync(
        join(directory, "rns_ios_from_right_foreground_open.xml"),
        slideX("100%", "0%", SLIDE_OPEN_MS),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_background_open.xml"),
        slideX("0%", "-20%", SLIDE_OPEN_MS),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_foreground_close.xml"),
        slideX("0%", "100%", SLIDE_CLOSE_MS),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_background_close.xml"),
        slideX("-20%", "0%", SLIDE_CLOSE_MS),
      );
      return modConfig;
    },
  ]);
