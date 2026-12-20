import {
  SYSTEM_OPEN_IN_TOOL_KINDS,
  type SystemOpenInToolId,
  type SystemOpenInToolInfo,
  type SystemOpenInToolKind,
} from "@openducktor/contracts";

export function getDefaultOpenInTool(
  tools: readonly SystemOpenInToolInfo[],
  preferredToolId: SystemOpenInToolId | undefined,
): SystemOpenInToolInfo | null {
  return tools.find((tool) => tool.toolId === preferredToolId) ?? tools[0] ?? null;
}

export type OpenInToolFallbackKind = "finder" | "terminal" | "generic";

const FALLBACK_KIND_BY_TOOL_KIND = {
  file_manager: "finder",
  terminal: "terminal",
  editor: "generic",
} as const satisfies Record<SystemOpenInToolKind, OpenInToolFallbackKind>;

const OPEN_IN_TOOL_LABELS = {
  finder: "Finder",
  explorer: "File Explorer",
  "xdg-open": "Files",
  terminal: "Terminal",
  iterm2: "iTerm2",
  ghostty: "Ghostty",
  vscode: "VS Code",
  cursor: "Cursor",
  zed: "Zed",
  "intellij-idea": "IntelliJ IDEA",
  webstorm: "WebStorm",
  pycharm: "PyCharm",
  phpstorm: "PhpStorm",
  rider: "Rider",
  rustrover: "RustRover",
  "android-studio": "Android Studio",
} satisfies Record<SystemOpenInToolId, string>;

export function getOpenInToolLabel(toolId: SystemOpenInToolId): string {
  return OPEN_IN_TOOL_LABELS[toolId];
}

export function getOpenInToolFallbackKind(toolId: SystemOpenInToolId): OpenInToolFallbackKind {
  return FALLBACK_KIND_BY_TOOL_KIND[SYSTEM_OPEN_IN_TOOL_KINDS[toolId]];
}
