// The sample data of the agent-assets scene. Sam has six MCP servers in four runtimes, at user
// level and in the fieldnotes repository, and adds the documentation server of the product to the
// four runtimes at once. The names and the address are fictional. The cells keep the rules of the
// runtimes: Antigravity reports no connection state, it has no MCP server at repository level, and
// it cannot turn off one skill. Codex cannot turn off a skill of the repository.
import type { BoardData } from "../../replicas/board/model";
import type { AssetCell, AssetKind, AssetRowData } from "../../replicas/agent-assets/model";
import type { NavData, NavEntry } from "../../replicas/shell/nav";
import { CARDS } from "../../sample/board";
import { NAV_SESSIONS } from "../../sample/nav";

const CONNECTED: AssetCell = { state: "on", connection: "connected" };
const ON: AssetCell = { state: "on" };
const OFF: AssetCell = { state: "off" };
const LOCKED: AssetCell = { state: "locked" };
const ADD: AssetCell = { state: "add" };
const NONE: AssetCell = { state: "none" };

/** The MCP server that the visitor adds. */
export const NEW_SERVER = {
  name: "product-docs",
  url: "https://docs.fieldnotes.example/mcp",
} as const;

const cells = (
  claude: AssetCell,
  codex: AssetCell,
  opencode: AssetCell,
  antigravity: AssetCell,
): AssetRowData["cells"] => ({ claude, codex, opencode, antigravity });

/** The MCP servers of the static frame, with the new server, in the order of their names. */
export const SERVERS: readonly AssetRowData[] = [
  { name: "browser", cells: cells(CONNECTED, CONNECTED, CONNECTED, ON) },
  {
    name: "design-files",
    cells: cells(CONNECTED, { state: "on", connection: "sign-in" }, ADD, ADD),
  },
  { name: "error-tracker", cells: cells(CONNECTED, OFF, CONNECTED, ADD) },
  { name: "notes-db", chips: ["repository"], cells: cells(CONNECTED, CONNECTED, ADD, NONE) },
  { name: "package-docs", cells: cells(CONNECTED, CONNECTED, CONNECTED, ON) },
  { name: NEW_SERVER.name, cells: cells(CONNECTED, CONNECTED, CONNECTED, ON) },
  { name: "translations", chips: ["repository"], cells: cells(CONNECTED, ADD, CONNECTED, NONE) },
];

/** The skills, which the visitor opens at the end. */
export const SKILLS: readonly AssetRowData[] = [
  {
    name: "accessibility-check",
    description:
      "Checks the contrast, the focus order, and the labels of a screen. Use it after a change of the UI.",
    cells: cells(ON, ON, ON, LOCKED),
  },
  {
    name: "add-note-type",
    description:
      "Adds a note type with its icon, its editor, and its tests. Use it when a task asks for a new type.",
    chips: ["repository"],
    cells: cells(ON, LOCKED, ON, LOCKED),
  },
  {
    name: "capture-screens",
    description: "Opens the app and takes light and dark screenshots of the changed pages.",
    cells: cells(ON, ON, OFF, ADD),
  },
  {
    name: "debug-sync",
    description:
      "Reads the sync log of a notebook and finds the first change that failed. Use it for a sync bug.",
    chips: ["repository"],
    cells: cells(ON, LOCKED, ON, LOCKED),
  },
  {
    name: "release-notes",
    description: "Writes the release notes from the pull requests merged since the last version.",
    chips: ["onlyYou"],
    cells: cells(ON, ON, ON, ADD),
  },
  {
    name: "review-pull-request",
    description: "Reads the diff and the task, then lists the risks and the missing tests.",
    cells: cells(ON, ON, ON, LOCKED),
  },
  {
    name: "update-packages",
    description: "Updates the packages one by one, reads each changelog, and runs the tests.",
    chips: ["onlyYou"],
    cells: cells(ON, ON, OFF, ADD),
  },
  {
    name: "write-migration",
    description: "Writes a migration of the notes database and its rollback, then runs both.",
    chips: ["repository"],
    cells: cells(ON, LOCKED, ON, LOCKED),
  },
  {
    name: "write-tests",
    description: "Writes tests for the behavior that a change adds. Use it before a commit.",
    cells: cells(ON, ON, ON, LOCKED),
  },
];

/** The number of assets in each tab after the visitor adds the server. */
export const COUNTS = {
  mcp_server: SERVERS.length,
  skill: SKILLS.length,
  subagent: 4,
} satisfies Record<AssetKind, number>;

/** The sidebar: a Builder and a Planner run while the visitor changes the assets. */
const ENTRIES: readonly NavEntry[] = [
  NAV_SESSIONS["empty-build"],
  NAV_SESSIONS["titles-planner"],
  NAV_SESSIONS["typing-qa"],
  NAV_SESSIONS["tags-chat"],
];
export const NAV: NavData = { scope: "current", entries: ENTRIES };

/** The Kanban board where the visitor starts. */
export const BOARD: BoardData = {
  open: [CARDS.sync, CARDS.export],
  spec_ready: [
    { task: CARDS.titles.task, session: { role: "Planner", status: "Running" }, links: ["Spec"] },
  ],
  in_progress: [CARDS.empty],
  human_review: [CARDS.typing],
};
