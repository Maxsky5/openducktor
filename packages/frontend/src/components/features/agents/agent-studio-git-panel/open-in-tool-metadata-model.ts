import type { SystemOpenInToolId, SystemOpenInToolInfo } from "@openducktor/contracts";

export function getDefaultOpenInTool(
  tools: readonly SystemOpenInToolInfo[],
  preferredToolId: SystemOpenInToolId | undefined,
): SystemOpenInToolInfo | null {
  return tools.find((tool) => tool.toolId === preferredToolId) ?? tools[0] ?? null;
}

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
