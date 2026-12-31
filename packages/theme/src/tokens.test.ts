import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { readThemeDeclarations, TOKENS_FILE } from "./blocks";
import { colorResolver, type Rgba } from "./colors";

/** A color with alpha, painted over an opaque surface. */
const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});

/** The WCAG 2 contrast ratio of two opaque colors. */
const contrast = (first: Rgba, second: Rgba): number => {
  const luminance = ({ r, g, b }: Rgba): number => {
    const linear = (channel: number): number =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };
  const [high = 0, low = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};

const STATUS_FAMILIES = [
  "destructive",
  "rejected",
  "success",
  "warning",
  "info",
  "pending",
  "cancelled",
  "review",
  "approval",
];

/** The families whose surface has its own text color. */
const SURFACE_TEXT_FAMILIES = [
  "destructive",
  "rejected",
  "success",
  "warning",
  "info",
  "pending",
  "cancelled",
];

/** The status families of a task status badge. */
const BADGE_FAMILIES = [
  "pending",
  "info",
  "warning",
  "destructive",
  "review",
  "approval",
  "success",
];

/** The title of a workflow tool card, and the label of a workflow step, on its tint. */
const CARD_TINTS = ["destructive", "success", "info", "pending", "cancelled"];
const STEP_TINTS = ["destructive", "rejected", "success", "info"];

/** Text tokens and the surfaces that they sit on. A surface with alpha sits on the card. */
const TEXT_ON_SURFACES: ReadonlyArray<readonly [string, readonly string[]]> = [
  [
    "foreground",
    [
      "background",
      "card",
      "popover",
      "muted",
      "sidebar",
      "session-row-selected",
      "chat-background",
      "chat-surface",
    ],
  ],
  [
    "muted-foreground",
    [
      "background",
      "card",
      "popover",
      "muted",
      "sidebar",
      "chat-surface",
      "selected-surface",
      "field-read-only",
    ],
  ],
  ["primary-emphasis", ["background", "card", "popover", "sidebar"]],
  ["transcript-file-link-foreground", ["chat-surface", "chat-background", "card", "popover"]],
  ["inline-code-foreground", ["inline-code-background"]],
  ["destructive", ["background", "card", "muted", "sidebar"]],
  // A session row: the viewed row, and the row of a session that needs you.
  ["sidebar-foreground", ["sidebar", "session-row-selected", "warning-surface"]],
  ["sidebar-muted-foreground", ["sidebar", "session-row-selected"]],
  ["warning-muted", ["warning-surface", "warning-surface-selected"]],
  ["warning-read-foreground", ["sidebar", "warning-surface"]],
  ["session-row-check-foreground", ["session-row-check-fill"]],
  ["sidebar-read-foreground", ["sidebar"]],
  ["sidebar-accent-foreground", ["sidebar-accent"]],
  ["secondary-foreground", ["secondary"]],
  ["accent-foreground", ["accent"]],
  ["primary-foreground", ["primary"]],
  ["selected-control-foreground", ["selected-control"]],
  ["board-action-foreground", ["board-action"]],
  ["board-action-secondary-foreground", ["board-action-secondary"]],
  ["studio-chrome-foreground", ["studio-chrome"]],
  ["attention-foreground", ["attention"]],
  ["running-chip-foreground", ["running-chip"]],
  ["running-chip-status", ["running-chip"]],
  ...[...BADGE_FAMILIES, "neutral"].map(
    (family) => [`${family}-badge-foreground`, [`${family}-badge`]] as const,
  ),
  ...STATUS_FAMILIES.map((family) => [`${family}-muted`, ["card", "muted"]] as const),
  ...SURFACE_TEXT_FAMILIES.map(
    (family) => [`${family}-surface-foreground`, [`${family}-surface`]] as const,
  ),
  ...CARD_TINTS.map((family) => [`${family}-surface-foreground`, [`${family}-tint`]] as const),
  ...STEP_TINTS.map((family) => [`${family}-muted`, [`${family}-tint`]] as const),
];

/** The colors of each theme. */
const readThemes = async () => {
  const { light, dark, midnight } = readThemeDeclarations(await readFile(TOKENS_FILE, "utf8"));
  return {
    light: colorResolver(light),
    dark: colorResolver(dark),
    midnight: colorResolver(midnight),
  };
};

describe("theme tokens", () => {
  test("give text at least 4.5:1 contrast on the surfaces that it sits on in every theme", async () => {
    const failures = Object.entries(await readThemes()).flatMap(([theme, resolve]) => {
      const card = resolve("card");
      return TEXT_ON_SURFACES.flatMap(([text, surfaces]) =>
        surfaces.flatMap((name) => {
          const surface = over(resolve(name), card);
          const ratio = contrast(over(resolve(text), surface), surface);
          return ratio < 4.5 ? [`${theme}: --${text} on --${name}: ${ratio.toFixed(2)}:1`] : [];
        }),
      );
    });
    expect(failures).toEqual([]);
  });
});

/** The APCA 0.0.98G contrast (Lc) of text on an opaque fill, without its sign. */
const apcaContrast = (text: Rgba, fill: Rgba): number => {
  const luminance = ({ r, g, b }: Rgba): number => {
    const y = 0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
    return y < 0.022 ? y + (0.022 - y) ** 1.414 : y;
  };
  const [ink, paper] = [luminance(text), luminance(fill)];
  const sapc = paper > ink ? paper ** 0.56 - ink ** 0.57 : ink ** 0.62 - paper ** 0.65;
  return Math.max(0, (sapc * 1.14 - 0.027) * 100);
};

/** A solid fill, such as the viewed step of the workflow rail, and the text on it. */
const SOLID_PAIRS = [
  ["primary-foreground", "archive-fill"],
  ["solid-foreground", "solid-success"],
  ["solid-foreground", "solid-info"],
  ["solid-foreground", "foreground"],
  ["solid-warning-foreground", "solid-warning"],
  ["destructive-foreground", "destructive-fill"],
] as const;

describe("solid fills", () => {
  // WCAG 2 rates dark text on a mid-tone fill too high. APCA follows what the eye sees, so a solid
  // fill must pass both.
  test("give their text 4.5:1 contrast and an APCA contrast of 60 in every theme", async () => {
    const failures = Object.entries(await readThemes()).flatMap(([theme, resolve]) =>
      SOLID_PAIRS.flatMap(([text, fill]) => {
        const ratio = contrast(resolve(text), resolve(fill));
        const lc = apcaContrast(resolve(text), resolve(fill));
        return ratio < 4.5 || lc < 60
          ? [`${theme}: --${text} on --${fill}: ${ratio.toFixed(2)}:1, Lc ${lc.toFixed(0)}`]
          : [];
      }),
    );
    expect(failures).toEqual([]);
  });
});
