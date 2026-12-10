import { describe, expect, test } from "bun:test";
import {
  WORKSPACE_TILE_PALETTE,
  deriveWorkspaceInitials,
  isLongTileLabel,
  parseHexInput,
  tileColorChoiceOf,
  tileForegroundColor,
  workspaceTileLabel,
} from "./workspace-tile-appearance";

describe("deriveWorkspaceInitials", () => {
  test("takes the first letter of the first two words", () => {
    expect(deriveWorkspaceInitials("openducktor app")).toBe("OA");
  });

  test("takes the first two characters of a single word", () => {
    expect(deriveWorkspaceInitials("openducktor")).toBe("OP");
  });

  test("returns a question mark for a blank name", () => {
    expect(deriveWorkspaceInitials("   ")).toBe("?");
  });

  test("keeps a leading letter from any script", () => {
    expect(deriveWorkspaceInitials("Équipe Mobile")).toBe("ÉM");
  });

  test("skips leading punctuation on a single word", () => {
    expect(deriveWorkspaceInitials("_alpha")).toBe("AL");
  });

  test("keeps a decomposed accent with its base letter", () => {
    // macOS reports directory names decomposed, and a workspace name often starts as one.
    expect(deriveWorkspaceInitials("E\u0301quipe Mobile")).toBe("E\u0301M");
  });

  test("never splits a letter outside the basic plane", () => {
    expect(deriveWorkspaceInitials("\u{1D49C}lpha Beta")).toBe("\u{1D49C}B");
    expect(deriveWorkspaceInitials("\u{1D49C}lpha")).toBe("\u{1D49C}L");
  });
});

describe("workspaceTileLabel", () => {
  test("uses the abbreviation without its outer spaces", () => {
    expect(workspaceTileLabel(" iOS ", "Mobile app")).toBe("iOS");
    expect(workspaceTileLabel("🚀", "Mobile app")).toBe("🚀");
  });

  test.each([null, undefined, "", "   "])("uses the initials for the abbreviation %p", (value) => {
    expect(workspaceTileLabel(value, "Mobile app")).toBe("MA");
  });
});

describe("parseHexInput", () => {
  test("accepts a 6-digit value with an optional hash in any case", () => {
    expect(parseHexInput("F08C00")).toEqual({ kind: "valid", hex: "#f08c00" });
    expect(parseHexInput(" #f08c00 ")).toEqual({ kind: "valid", hex: "#f08c00" });
  });

  test.each(["", " ", "#"])("treats %p as empty", (raw) => {
    expect(parseHexInput(raw)).toEqual({ kind: "empty" });
  });

  test.each(["f", "#f08", "F08c0"])("treats %p as a value that the user is still typing", (raw) => {
    expect(parseHexInput(raw)).toEqual({ kind: "partial" });
  });

  test.each(["f0x", "gggggg", "f08c000", "##f08c00"])("rejects %p", (raw) => {
    expect(parseHexInput(raw)).toEqual({ kind: "invalid" });
  });
});

describe("tileColorChoiceOf", () => {
  test("tells no color, a palette color, and a custom color apart", () => {
    expect(tileColorChoiceOf(null)).toEqual({ kind: "none" });
    expect(tileColorChoiceOf("#3b82f6")).toEqual({
      kind: "palette",
      entry: { id: "blue", label: "Blue", hex: "#3b82f6" },
    });
    expect(tileColorChoiceOf("#0f766e")).toEqual({ kind: "custom", hex: "#0f766e" });
  });
});

describe("isLongTileLabel", () => {
  test("counts what a reader sees", () => {
    expect(isLongTileLabel("iOS")).toBe(true);
    expect(isLongTileLabel("AB")).toBe(false);
    expect(isLongTileLabel("E\u0301M")).toBe(false);
  });
});

const contrastAgainst = (left: string, right: string): number => {
  const luminance = (hex: string): number => {
    const channel = (value: number): number => {
      const normalized = value / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * channel(Number.parseInt(hex.slice(1, 3), 16)) +
      0.7152 * channel(Number.parseInt(hex.slice(3, 5), 16)) +
      0.0722 * channel(Number.parseInt(hex.slice(5, 7), 16))
    );
  };
  return (
    (Math.max(luminance(left), luminance(right)) + 0.05) /
    (Math.min(luminance(left), luminance(right)) + 0.05)
  );
};

describe("tileForegroundColor", () => {
  test("uses dark text on a light color and light text on a dark color", () => {
    expect(tileForegroundColor("#f8fafc")).toBe("#000000");
    expect(tileForegroundColor("#1e293b")).toBe("#ffffff");
  });

  test("keeps a color outside the palette readable at a 4.5 contrast ratio", () => {
    // `#7b7b7b` reached only 4.23 against the softer dark label color used before.
    for (const hex of ["#7b7b7b", "#777777", "#757575", "#808080", "#1e7abe"]) {
      expect(contrastAgainst(hex, tileForegroundColor(hex))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("keeps every palette color readable at a 4.5 contrast ratio", () => {
    const luminance = (hex: string): number => {
      const channel = (value: number): number => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return (
        0.2126 * channel(Number.parseInt(hex.slice(1, 3), 16)) +
        0.7152 * channel(Number.parseInt(hex.slice(3, 5), 16)) +
        0.0722 * channel(Number.parseInt(hex.slice(5, 7), 16))
      );
    };

    for (const entry of WORKSPACE_TILE_PALETTE) {
      const foreground = tileForegroundColor(entry.hex);
      const lighter = Math.max(luminance(entry.hex), luminance(foreground));
      const darker = Math.min(luminance(entry.hex), luminance(foreground));
      expect((lighter + 0.05) / (darker + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
