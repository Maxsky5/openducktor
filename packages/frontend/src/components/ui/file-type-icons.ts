import { createFileTreeIconResolver, getBuiltInSpriteSheet } from "@pierre/trees";
import { z } from "zod";

// The file tree uses this icon set, so a file shows the same icon in the tree and elsewhere.
const ICON_SET = "complete";
const resolver = createFileTreeIconResolver(ICON_SET);

// The icon colors of the file tree in `@pierre/trees`, by color and by file type. The package
// keeps them in the styles of the tree, so they are copied here.
const TREE_ICON_COLORS = {
  blue: "light-dark(#1a85d4, #69b1ff)",
  cyan: "light-dark(#1ca1c7, #68cdf2)",
  gray: "light-dark(#84848a, #adadb1)",
  green: "light-dark(#199f43, #5ecc71)",
  indigo: "light-dark(#693acf, #9d6afb)",
  mauve: "light-dark(#594c5b, #79697b)",
  orange: "light-dark(#d47628, #ffa359)",
  pink: "light-dark(#d32a61, #ff678d)",
  purple: "light-dark(#a631be, #d568ea)",
  red: "light-dark(#d52c36, #ff6762)",
  teal: "light-dark(#17a5af, #64d1db)",
  vermilion: "light-dark(#ff8c5b, #d5512f)",
  yellow: "light-dark(#d5a910, #ffd452)",
} as const;

type TreeIconColor = keyof typeof TREE_ICON_COLORS;

const isTreeIconColor = (value: string): value is TreeIconColor => value in TREE_ICON_COLORS;

const resolveTreeIconColor = (color: TreeIconColor | `#${string}` | undefined): string | null => {
  if (color === undefined) return null;
  if (isTreeIconColor(color)) return TREE_ICON_COLORS[color];
  return color;
};

const FILE_TYPE_COLORS: ReadonlyMap<string, TreeIconColor | `#${string}`> = new Map<
  string,
  TreeIconColor | `#${string}`
>([
  ["agents", "gray"],
  ["astro", "purple"],
  ["babel", "yellow"],
  ["bash", "green"],
  ["biome", "blue"],
  ["bootstrap", "indigo"],
  ["browserslist", "yellow"],
  ["bun", "mauve"],
  ["c", "blue"],
  ["claude", "orange"],
  ["cpp", "blue"],
  ["csharp", "purple"],
  ["css", "indigo"],
  ["database", "purple"],
  ["docker", "blue"],
  ["drizzle", "green"],
  ["elixir", "purple"],
  ["eslint", "indigo"],
  ["file-symlink", "gray"],
  ["git", "vermilion"],
  ["go", "cyan"],
  ["graphql", "pink"],
  ["html", "orange"],
  ["image", "pink"],
  ["javascript", "yellow"],
  ["javascript-test", "red"],
  ["json", "orange"],
  ["kotlin", "pink"],
  ["markdown", "green"],
  ["mcp", "teal"],
  ["mise", "purple"],
  ["npm", "red"],
  ["nuxt", "green"],
  ["objc", "#d5512f"],
  ["oxc", "cyan"],
  ["pnpm", "orange"],
  ["postcss", "red"],
  ["prettier", "teal"],
  ["prisma", "cyan"],
  ["prisma-legacy", "indigo"],
  ["python", "blue"],
  ["react", "cyan"],
  ["rolldown", "#d5512f"],
  ["ruby", "red"],
  ["rust", "orange"],
  ["sass", "pink"],
  ["svelte", "red"],
  ["svg", "orange"],
  ["svgo", "green"],
  ["swift", "orange"],
  ["table", "teal"],
  ["tailwind", "cyan"],
  ["terraform", "indigo"],
  ["text", "gray"],
  ["typescript", "blue"],
  ["typescript-test", "red"],
  ["vite", "purple"],
  ["vitest", "green"],
  ["vscode", "blue"],
  ["vue", "green"],
  ["wasm", "indigo"],
  ["webpack", "blue"],
  ["yml", "red"],
  ["zig", "orange"],
  ["zip", "orange"],
]);

/** The icon of a file type: its symbol in the icon sheet, and its color. */
export type FileTypeIconSymbol = { href: string; color: string | null };

// The resolver builds each dotted suffix. Bound the lookup for filenames from Markdown.
const MAX_ICON_FILENAME_LENGTH = 255;
const fileTypeIconTokenSchema = z.string();

/** The icon of the type of a file, or null when the file tree has none for it. */
export const resolveFileTypeIcon = (filePath: string): FileTypeIconSymbol | null => {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  if (fileName.length > MAX_ICON_FILENAME_LENGTH) return null;
  const icon = resolver.resolveIcon("file-tree-icon-file", fileName);
  if (!icon.token || icon.token === "default") return null;
  const token = fileTypeIconTokenSchema.safeParse(icon.token);
  if (!token.success) return null;
  return {
    href: `#${icon.name}`,
    color: resolveTreeIconColor(FILE_TYPE_COLORS.get(token.data)),
  };
};

let spriteHost: HTMLDivElement | undefined;

/**
 * Adds the icon sheet of the file tree to the page once, so icons of file types can use its
 * symbols. The file tree keeps its own sheet in its shadow root.
 */
export const mountFileTypeIconSprite = (): void => {
  if (spriteHost?.isConnected) return;
  const host = document.createElement("div");
  host.dataset.fileTypeIconSprite = "";
  host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  host.innerHTML = getBuiltInSpriteSheet(ICON_SET);
  document.body.append(host);
  spriteHost = host;
};

export const mountFileTypeIconSpriteForLinks = (rootId: string): void => {
  if (spriteHost?.isConnected) return;
  const icon = document.getElementById(rootId)?.querySelector("[data-file-link-chip] > svg > use");
  if (icon) mountFileTypeIconSprite();
};
