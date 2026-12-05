// Writes styles/theme.css, styles/theme-dark.css, and styles/theme-midnight.css from the desktop theme tokens. Run it after a
// change to @openducktor/theme/tokens.css. A test fails while a file does not match its source.
import { readFile, writeFile } from "node:fs/promises";
import { TOKENS_FILE } from "@openducktor/theme/blocks";
import { sceneThemes, THEME_FILES } from "./theme";

const themes = sceneThemes(await readFile(TOKENS_FILE, "utf8"));
await writeFile(THEME_FILES.light, themes.light);
await writeFile(THEME_FILES.dark, themes.dark);
await writeFile(THEME_FILES.midnight, themes.midnight);
console.log("Wrote styles/theme.css, styles/theme-dark.css, and styles/theme-midnight.css.");
