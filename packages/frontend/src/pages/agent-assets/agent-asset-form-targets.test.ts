import { describe, expect, test } from "bun:test";
import type { AgentAssetDefinition, RuntimeKind } from "@openducktor/contracts";
import {
  type AgentAssetRuntimeSnapshot,
  agentAssetTargets,
  creatableOfSnapshots,
  buildAgentAssetRows,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createFormState, editFormState, toSaveInput } from "./agent-asset-form-model";
import {
  nativeSections,
  runtimeChoice,
  saveSummary,
  setLevel,
  setSectionText,
  sharedNewFiles,
  toggleRuntime,
} from "./agent-asset-form-targets";
import { NO_NATIVE_FIELDS } from "@openducktor/frontend-core/test-support/agent-asset-fixtures";

const skill = (
  runtimeKind: RuntimeKind,
  overrides: Partial<AgentAssetDefinition> = {},
): AgentAssetDefinition => ({
  id: `${runtimeKind}-review`,
  kind: "skill",
  name: "review",
  description: "Reviews.",
  level: "user",
  source: "user",
  sourceLabel: null,
  path: `/home/me/${runtimeKind}/review/SKILL.md`,
  readers: [runtimeKind],
  gitTracked: false,
  active: true,
  enabled: true,
  stateReason: null,
  actions: { edit: true, delete: true, toggle: false, toggleReason: null },
  revision: "r1",
  content: {
    kind: "skill",
    instructions: "Review.",
    invocation: "agent_and_user",
    native: { format: "yaml", text: "", options: {} },
  },
  ...overrides,
});

const snapshot = (
  runtimeKind: RuntimeKind,
  definitions: AgentAssetDefinition[],
  levels: Array<"user" | "repository">,
): AgentAssetRuntimeSnapshot => ({
  runtimeKind,
  assets: {
    status: "loaded",
    definitions,
    nativeFields: NO_NATIVE_FIELDS,
    creatable: levels.map((level) => ({
      kind: "skill",
      level,
      location: `${runtimeKind}-${level}`,
      readers: [runtimeKind],
      nativeFormat: "yaml",
      pathTemplate: "/skills/{name}/SKILL.md",
    })),
  },
  connections: [],
  connectionsError: null,
});

describe("agent asset form targets", () => {
  test("a new definition at another level drops the runtimes with no store there", () => {
    const targets = agentAssetTargets(
      creatableOfSnapshots([
        snapshot("claude", [], ["user", "repository"]),
        snapshot("codex", [], ["user"]),
      ]),
    );
    const state = createFormState({ kind: "skill", level: "user", runtimes: ["claude", "codex"] });

    expect(setLevel(state, "repository", targets)).toMatchObject({
      level: "repository",
      runtimes: ["claude"],
    });
  });

  test("the runtimes that read one file check and uncheck together, in column order", () => {
    const shared = skill("codex", { id: "shared", readers: ["codex", "opencode"] });
    const [row] = buildAgentAssetRows(
      [
        snapshot("claude", [skill("claude")], ["user"]),
        snapshot("codex", [shared], ["user"]),
        snapshot("opencode", [{ ...shared }], ["user"]),
      ],
      "skill",
    );
    const claudeCopy = row!.copies.find((copy) => copy.id === "claude-review")!;
    const state = {
      ...editFormState({ copy: claudeCopy, otherCopies: row!.copies }),
      runtimes: [],
    };

    const targets = agentAssetTargets(creatableOfSnapshots([]));
    const checked = toggleRuntime(state, "opencode", true, targets);
    expect(checked.runtimes).toEqual(["codex", "opencode"]);
    expect(
      toggleRuntime(toggleRuntime(checked, "claude", true, targets), "codex", false, targets)
        .runtimes,
    ).toEqual(["claude"]);
  });

  test("new copies in one location check and uncheck together, and form one group", () => {
    const sharedFolder = (runtimeKind: RuntimeKind): AgentAssetRuntimeSnapshot => ({
      ...snapshot(runtimeKind, [], []),
      assets: {
        status: "loaded",
        definitions: [],
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [
          {
            kind: "skill",
            level: "user",
            location: runtimeKind === "codex" ? "codex-skills" : "shared-skills",
            readers: ["claude", "opencode"],
            nativeFormat: "yaml",
            pathTemplate: "/skills/{name}/SKILL.md",
          },
        ],
      },
    });
    const targets = agentAssetTargets(
      creatableOfSnapshots([
        sharedFolder("claude"),
        sharedFolder("codex"),
        sharedFolder("opencode"),
      ]),
    );
    const state = createFormState({
      kind: "skill",
      level: "user",
      runtimes: ["claude", "codex", "opencode"],
    });

    expect(toggleRuntime(state, "claude", false, targets).runtimes).toEqual(["codex"]);
    expect(sharedNewFiles(state, targets)).toEqual([["claude", "opencode"]]);
  });

  test("a runtime that reads the new file of an earlier runtime shares that file", () => {
    const folder = (
      runtimeKind: RuntimeKind,
      location: string,
      readers: RuntimeKind[],
    ): AgentAssetRuntimeSnapshot => ({
      ...snapshot(runtimeKind, [], []),
      assets: {
        status: "loaded",
        definitions: [],
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [
          {
            kind: "skill",
            level: "user",
            location,
            readers,
            nativeFormat: "yaml",
            pathTemplate: "/skills/{name}/SKILL.md",
          },
        ],
      },
    });
    const all: RuntimeKind[] = ["claude", "codex", "opencode", "antigravity"];
    const targets = agentAssetTargets(
      creatableOfSnapshots([
        folder("claude", "agents-skills", all),
        folder("codex", "agents-skills", all),
        folder("opencode", "agents-skills", all),
        folder("antigravity", "antigravity-skills", ["antigravity"]),
      ]),
    );
    const state = createFormState({ kind: "skill", level: "user", runtimes: all });

    expect(sharedNewFiles(state, targets)).toEqual([all]);
    expect(nativeSections(state, targets).map((section) => section.runtimes)).toEqual([all]);
    expect(toggleRuntime(state, "antigravity", false, targets).runtimes).toEqual([]);
    const none = { ...state, runtimes: [] };
    expect(toggleRuntime(none, "antigravity", true, targets).runtimes).toEqual(["antigravity"]);
    expect(toggleRuntime(none, "codex", true, targets).runtimes).toEqual(all);
  });

  test("a new copy skips a location that a runtime with a copy already reads", () => {
    const codex = (definitions: AgentAssetDefinition[]): AgentAssetRuntimeSnapshot => ({
      ...snapshot("codex", definitions, []),
      assets: {
        status: "loaded",
        definitions,
        nativeFields: NO_NATIVE_FIELDS,
        creatable: (["agents-skills", "codex-skills"] as const).map((location) => ({
          kind: "skill",
          level: "user",
          location,
          readers: location === "agents-skills" ? ["codex", "opencode"] : ["codex"],
          nativeFormat: "yaml",
          pathTemplate: `/${location}/{name}/SKILL.md`,
        })),
      },
    });
    const opencodeCopy = skill("opencode", { readers: ["opencode"] });
    const snapshots = [codex([]), snapshot("opencode", [opencodeCopy], ["user"])];
    const [row] = buildAgentAssetRows(snapshots, "skill");
    const state = editFormState({ copy: row!.copies[0]!, addRuntime: "codex" });
    const sections = nativeSections(state, agentAssetTargets(creatableOfSnapshots(snapshots)));

    expect(sections.map(({ runtimes, target }) => ({ runtimes, target }))).toEqual([
      { runtimes: ["codex"], target: { location: "codex-skills" } },
    ]);
  });

  test("each runtime card says what a save does to its copy", () => {
    const differs = skill("codex", {
      content: {
        kind: "skill",
        instructions: "Other.",
        invocation: "agent_and_user",
        native: { format: "yaml", text: "", options: {} },
      },
    });
    const elsewhere = skill("antigravity", { level: "repository" });
    const snapshots = [
      snapshot("claude", [skill("claude")], ["user"]),
      snapshot("codex", [differs], ["user"]),
      snapshot("opencode", [], ["repository"]),
      snapshot("antigravity", [elsewhere], ["user"]),
    ];
    const targets = agentAssetTargets(creatableOfSnapshots(snapshots));
    const [row] = buildAgentAssetRows(snapshots, "skill");
    const claudeCopy = row!.copies.find((copy) => copy.id === "claude-review")!;
    const state = editFormState({ copy: claudeCopy, otherCopies: row!.copies });
    const choice = (runtimeKind: RuntimeKind) => runtimeChoice(state, runtimeKind, targets);

    expect(choice("claude")).toEqual({ checked: true, disabled: false, hint: undefined });
    expect(choice("codex")).toEqual({ checked: false, disabled: false, hint: "Its copy differs" });
    expect(runtimeChoice({ ...state, runtimes: ["codex"] }, "codex", targets).hint).toBe(
      "Gets these fields",
    );
    expect(choice("opencode")).toEqual({
      checked: false,
      disabled: true,
      hint: "Repository level only",
    });
    expect(choice("antigravity")).toEqual({
      checked: false,
      disabled: true,
      hint: "Has its own copy",
    });
  });

  test("a runtime with no store says so, and a new definition needs no hint", () => {
    const targets = agentAssetTargets(
      creatableOfSnapshots([snapshot("claude", [], ["user"]), snapshot("codex", [], [])]),
    );
    const state = createFormState({ kind: "skill", level: "user", runtimes: ["claude"] });

    expect(runtimeChoice(state, "claude", targets)).toEqual({
      checked: true,
      disabled: false,
      hint: undefined,
    });
    expect(runtimeChoice(state, "codex", targets)).toEqual({
      checked: false,
      disabled: true,
      hint: "Not available",
    });
  });

  test("the title and the button say whether the save edits, adds, or does both", () => {
    const [row] = buildAgentAssetRows([snapshot("claude", [skill("claude")], ["user"])], "skill");
    const edit = editFormState({ copy: row!.copies[0]! });
    const renamed = { ...edit, name: "review-pr" };

    expect(
      saveSummary(createFormState({ kind: "skill", level: "user", runtimes: [] }), ""),
    ).toEqual({ title: "New skill", submitLabel: "Create skill" });
    expect(saveSummary(renamed, "review")).toEqual({
      title: "Edit review",
      submitLabel: "Save changes",
    });
    expect(saveSummary({ ...edit, runtimes: ["codex"] }, "review")).toEqual({
      title: "Add review to Codex",
      submitLabel: "Add to Codex",
    });
    expect(saveSummary({ ...edit, runtimes: ["claude", "codex"] }, "review")).toEqual({
      title: "Edit review",
      submitLabel: "Save and add to Codex",
    });
  });

  test("runtimes that read one file share one native text section", () => {
    const shared = skill("codex", {
      id: "shared",
      readers: ["codex", "opencode"],
      content: {
        kind: "skill",
        instructions: "Do.",
        invocation: "user_only",
        native: { format: "yaml", text: "a: 1\n", options: {} },
      },
    });
    const [row] = buildAgentAssetRows(
      [snapshot("codex", [shared], []), snapshot("opencode", [{ ...shared }], [])],
      "skill",
    );
    const state = editFormState({ copy: row!.copies[0]! });
    const sections = nativeSections(state, agentAssetTargets([]));
    const edited = setSectionText(state, sections[0]!.runtimes, "b: 2\n");

    expect(sections).toHaveLength(1);
    expect(sections[0]?.runtimes).toEqual(["codex", "opencode"]);
    expect(edited.nativeTexts).toEqual({ codex: "b: 2\n", opencode: "b: 2\n" });
    const input = toSaveInput(edited, nativeSections(edited, agentAssetTargets([])));
    expect(input.draft).toMatchObject({ invocation: "user_only" });
    expect(input.files).toEqual([
      {
        runtimes: ["codex", "opencode"],
        target: { update: { runtimeKind: "codex", id: "shared", revision: "r1" } },
        nativeText: "b: 2\n",
        options: {},
        model: null,
      },
    ]);
  });

  test("new copies that go to one file share one native text section", () => {
    const sharedFolder = (runtimeKind: RuntimeKind): AgentAssetRuntimeSnapshot => ({
      ...snapshot(runtimeKind, [], []),
      assets: {
        status: "loaded",
        definitions: [],
        nativeFields: NO_NATIVE_FIELDS,
        creatable: [
          {
            kind: "skill",
            level: "user",
            location: runtimeKind === "codex" ? "codex-skills" : "shared-skills",
            readers: runtimeKind === "codex" ? ["codex"] : ["claude", "opencode"],
            nativeFormat: "yaml",
            pathTemplate: "/skills/{name}/SKILL.md",
          },
        ],
      },
    });
    const targets = agentAssetTargets(
      creatableOfSnapshots([
        sharedFolder("claude"),
        sharedFolder("codex"),
        sharedFolder("opencode"),
      ]),
    );
    const state = createFormState({
      kind: "skill",
      level: "user",
      runtimes: ["claude", "codex", "opencode"],
    });

    expect(nativeSections(state, targets).map((section) => section.runtimes)).toEqual([
      ["claude", "opencode"],
      ["codex"],
    ]);
  });
});
