// The token blocks of tokens.css: the light theme, the values that both dark themes share, the
// near-black look of the dark theme, and Midnight. The desktop app imports the file as it is. A
// consumer that applies the tokens to its own selector, such as the product scenes, or that resolves
// them, such as the mobile app, reads the declarations of each block with this module.

import { type Declarations, readDeclarations } from "./colors";

/** The file that holds the theme tokens. */
export const TOKENS_FILE = new URL("./tokens.css", import.meta.url);

/**
 * The declarations of each block, without their selectors: `light` of `:root, .light`, `dark` of
 * `:root.dark`, `darkOnly` of `:root.dark:not(.midnight)`, and `midnight` of `:root.midnight`.
 */
export type ThemeBlocks = { light: string; dark: string; darkOnly: string; midnight: string };

/** Reads the declarations of the theme blocks. It fails when a block moved or lost its tokens. */
export function readThemeBlocks(source: string): ThemeBlocks {
  const light = source.match(/:root,\s*\.light\s*\{([^}]+)\}/)?.[1];
  const dark = source.match(/(?:^|\n):root\.dark\s*\{([^}]+)\}/)?.[1];
  const darkOnly = source.match(/(?:^|\n):root\.dark:not\(\.midnight\)\s*\{([^}]+)\}/)?.[1];
  const midnight = source.match(/(?:^|\n):root\.midnight\s*\{([^}]+)\}/)?.[1];
  if (
    !light ||
    !dark ||
    !darkOnly ||
    !midnight ||
    !light.includes("--primary:") ||
    !dark.includes("--primary:") ||
    !darkOnly.includes("--raised:") ||
    !midnight.includes("--background:")
  ) {
    throw new Error(
      "The theme blocks of @openducktor/theme/tokens.css changed. Update readThemeBlocks before you build.",
    );
  }
  return { light, dark, darkOnly, midnight };
}

/** The declarations that apply in each theme, in the order of the cascade. */
export type ThemeDeclarations = { light: Declarations; dark: Declarations; midnight: Declarations };

/**
 * The declarations of each theme: the light block, then for a dark theme the shared dark block,
 * then the block of the theme. A later declaration replaces an earlier one, as in the cascade.
 */
export function readThemeDeclarations(source: string): ThemeDeclarations {
  const blocks = readThemeBlocks(source);
  const light = readDeclarations(blocks.light);
  const sharedDark = [...light, ...readDeclarations(blocks.dark)];
  return {
    light,
    dark: new Map([...sharedDark, ...readDeclarations(blocks.darkOnly)]),
    midnight: new Map([...sharedDark, ...readDeclarations(blocks.midnight)]),
  };
}
