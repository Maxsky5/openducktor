// The sample data of the team-share scene. Sam and Maya have a checkout of fieldnotes on their own
// computers. Sam saves the default model and the naming model of the repository in
// .openducktor.json, and Maya pulls the file. Maya has another default model and no naming model
// before the trust. src/copied-team-share.test.ts parses the file with the schema of the product and
// compares its text with the text that the product writes.
import type { NavData } from "../../replicas/shell/nav";
import type { ModelSetting, SharedModelView } from "../../replicas/settings/sharing";
import type { BoardData } from "../../replicas/board/model";
import { CARDS } from "../../sample/board";
import type { ModelChoice } from "../../sample/models";
import { NAV_SESSIONS } from "../../sample/nav";
import { WORKSPACE } from "../../sample/workspace";

/** The settings file of a repository: SHARED_SETTINGS_FILE_PATH. */
export const FILE_NAME = ".openducktor.json";

/** The two people of the scene, with the path of their checkout. */
export const PEOPLE = {
  sam: { name: "Sam", path: `~/code/${WORKSPACE}` },
  maya: { name: "Maya", path: `~/work/${WORKSPACE}` },
} as const;
export type Person = keyof typeof PEOPLE;

/** The path of the checkout that the trust review of Maya shows. */
export const MAYA_CHECKOUT = `/Users/maya/work/${WORKSPACE}`;

/** The models that Sam shares. */
export const SHARED = {
  defaultModel: { runtime: "codex", model: "gpt-6-astra", effort: "high" },
  namingModel: { runtime: "claude", model: "claude-finch-2", effort: "low" },
} as const satisfies Record<ModelSetting, ModelChoice>;

/** The default model of Maya before the trust. */
const MAYA_MODEL: ModelChoice = { runtime: "claude", model: "claude-lyra-3", effort: "medium" };

/** The models table of the Agents section on each computer, at the start and at the end. */
export const VIEWS = {
  samBefore: {
    defaultModel: { status: "local", value: SHARED.defaultModel },
    namingModel: { status: "local", value: SHARED.namingModel },
  },
  samAfter: {
    defaultModel: { status: "shared", value: SHARED.defaultModel },
    namingModel: { status: "shared", value: SHARED.namingModel },
  },
  mayaBefore: {
    defaultModel: { status: "untrusted", value: MAYA_MODEL },
    namingModel: { status: "untrusted", value: null },
  },
  mayaAfter: {
    defaultModel: { status: "shared", value: SHARED.defaultModel },
    namingModel: { status: "shared", value: SHARED.namingModel },
  },
} as const satisfies Record<string, Record<ModelSetting, SharedModelView>>;

/** The text of .openducktor.json after the save, line by line. */
export const FILE_LINES: readonly string[] = [
  "{",
  '  "version": 1,',
  '  "defaultModel": {',
  '    "runtimeKind": "codex",',
  '    "providerId": "codex",',
  '    "modelId": "gpt-6-astra",',
  '    "variant": "high"',
  "  },",
  '  "namingModel": {',
  '    "runtimeKind": "claude",',
  '    "providerId": "claude",',
  '    "modelId": "claude-finch-2",',
  '    "variant": "low"',
  "  }",
  "}",
];

/** The sidebar of each computer. */
export const NAVS = {
  sam: {
    scope: "current",
    entries: [NAV_SESSIONS["empty-build"], NAV_SESSIONS["typing-qa"], NAV_SESSIONS["tags-chat"]],
  },
  maya: {
    scope: "current",
    entries: [NAV_SESSIONS["titles-planner"], NAV_SESSIONS["typing-qa"]],
  },
} as const satisfies Record<Person, NavData>;

/** The Kanban board behind the settings of each computer. */
export const BOARD: BoardData = { open: [CARDS.sync, CARDS.export] };
