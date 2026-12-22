const { withDangerousMod } = require("expo/config-plugins");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

// The native stack needs a nonzero duration to send transition events.
const FADE_DURATION_MS = 20;
// Horizontal slides for pushed detail screens on Android.
const SLIDE_OPEN_MS = 240;
const SLIDE_CLOSE_MS = 250;
// Android draws the first frame of an animation at its start, so that frame shows no motion. The
// open slide starts one frame ahead, so the first frame of the pushed screen already moves.
const SLIDE_OPEN_LEAD_MS = 16;

const alpha = (from, to) => `<?xml version="1.0" encoding="utf-8"?>
<alpha xmlns:android="http://schemas.android.com/apk/res/android"
    android:fromAlpha="${from}"
    android:toAlpha="${to}"
    android:duration="${FADE_DURATION_MS}" />
`;

const translate = (
  fromX,
  toX,
  durationMs,
  attributes = "",
) => `<translate xmlns:android="http://schemas.android.com/apk/res/android"
    android:duration="${durationMs}"${attributes}
    android:fromXDelta="${fromX}"
    android:toXDelta="${toX}" />`;

const interpolator = (x1, y1, x2, y2) => `<?xml version="1.0" encoding="utf-8"?>
<pathInterpolator xmlns:android="http://schemas.android.com/apk/res/android"
    android:controlX1="${x1}"
    android:controlY1="${y1}"
    android:controlX2="${x2}"
    android:controlY2="${y2}" />
`;
// The open slide moves about a fifth of the way in one frame, so a tap answers at once.
const OPEN_EASE = interpolator(0.33, 1, 0.68, 1);
const CLOSE_EASE = interpolator(0.2, 0, 0.2, 1);

// react-native-screens puts the animation of a screen that appears in a set that shares its own
// interpolator, which starts slowly. A set that shares none keeps the curve of its slide.
const slideOpen = (fromX, toX) => `<?xml version="1.0" encoding="utf-8"?>
<set xmlns:android="http://schemas.android.com/apk/res/android" android:shareInterpolator="false">
${translate(
  fromX,
  toX,
  SLIDE_OPEN_MS,
  `
    android:startOffset="-${SLIDE_OPEN_LEAD_MS}"
    android:interpolator="@interpolator/rns_slide_open"`,
)}
</set>
`;

const slideClose = (fromX, toX, attributes) => `<?xml version="1.0" encoding="utf-8"?>
${translate(fromX, toX, SLIDE_CLOSE_MS, attributes)}
`;

/** @param {import("expo/config-plugins").ExpoConfig} config */
module.exports = (config) =>
  withDangerousMod(config, [
    "android",
    async (modConfig) => {
      // The native stack's fade option draws a pushed screen above the departing screen.
      const resDirectory = join(modConfig.modRequest.platformProjectRoot, "app/src/main/res");
      const directory = join(resDirectory, "anim");
      const interpolatorDirectory = join(resDirectory, "interpolator");
      mkdirSync(directory, { recursive: true });
      mkdirSync(interpolatorDirectory, { recursive: true });
      writeFileSync(join(interpolatorDirectory, "rns_slide_open.xml"), OPEN_EASE);
      writeFileSync(join(interpolatorDirectory, "rns_slide_close.xml"), CLOSE_EASE);
      writeFileSync(join(directory, "rns_fade_in.xml"), alpha("1.0", "1.0"));
      writeFileSync(join(directory, "rns_fade_out.xml"), alpha("1.0", "0.0"));
      // Override the react-native-screens ios_from_right slides.
      writeFileSync(
        join(directory, "rns_ios_from_right_foreground_open.xml"),
        slideOpen("100%", "0%"),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_background_open.xml"),
        slideOpen("0%", "-12%"),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_foreground_close.xml"),
        slideClose(
          "0%",
          "100%",
          `
    android:interpolator="@interpolator/rns_slide_close"`,
        ),
      );
      writeFileSync(
        join(directory, "rns_ios_from_right_background_close.xml"),
        // The screen that appears uses the curve of react-native-screens.
        slideClose("-12%", "0%"),
      );
      return modConfig;
    },
  ]);
