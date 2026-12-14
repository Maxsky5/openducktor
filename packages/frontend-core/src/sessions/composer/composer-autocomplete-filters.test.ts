import { describe, expect, test } from "bun:test";
import { sessionEntryFixture } from "../../test-support/session-directory-fixtures";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  buildReferenceMenuItems,
  isReferenceTriggerAvailable,
  referenceMenuError,
  referenceMenuSectionHeaders,
  filterSkills,
  filterSlashCommands,
  filterSubagents,
} from "./composer-autocomplete-filters";

const command = (trigger: string): AgentSlashCommand => ({
  id: trigger,
  trigger,
  title: trigger,
  source: "command",
  hints: [],
});

const skill = (name: string, displayName?: string): AgentSkillReference =>
  displayName
    ? { id: name, name, path: `/skills/${name}`, displayName }
    : { id: name, name, path: `/skills/${name}` };

const subagent = (name: string, label?: string, description?: string): AgentSubagentReference => {
  const reference: AgentSubagentReference = { id: name, name };
  if (label) reference.label = label;
  if (description) reference.description = description;
  return reference;
};

const file = (path: string): AgentFileSearchResult => ({
  id: path,
  path,
  name: path.split("/").at(-1) ?? path,
  kind: "default",
});

describe("composer autocomplete filters", () => {
  test("keeps slash commands in catalog order and matches the trigger", () => {
    const commands = [command("review"), command("compact"), command("preview")];

    expect(filterSlashCommands(commands, "")).toEqual(commands);
    expect(filterSlashCommands(commands, " VIEW ").map((entry) => entry.trigger)).toEqual([
      "review",
      "preview",
    ]);
  });

  test("sorts skills by label and matches name, title, or display name", () => {
    const skills = [skill("zeta"), skill("alpha", "Beta skill")];

    expect(filterSkills(skills, "").map((entry) => entry.name)).toEqual(["alpha", "zeta"]);
    expect(filterSkills(skills, "beta").map((entry) => entry.name)).toEqual(["alpha"]);
  });

  test("sorts subagents by label and lists them before files", () => {
    const subagents = filterSubagents([subagent("worker", "Worker"), subagent("analyst")], "");

    expect(subagents.map((entry) => entry.name)).toEqual(["analyst", "worker"]);
    expect(
      buildReferenceMenuItems({
        sessions: [],
        subagents,
        files: [{ id: "src/a.ts", path: "src/a.ts", name: "a.ts", kind: "code" }],
        query: "",
      }).map((item) => item.id),
    ).toEqual(["subagent:analyst", "subagent:worker", "file:src/a.ts"]);
  });

  test("ranks an exact name, then a name prefix, before other matches", () => {
    const subagents = filterSubagents(
      [
        subagent("explore", "Explore", "Reads the repository"),
        subagent("general", "General", "Reads and writes files"),
        subagent("reader", "Reader"),
      ],
      "READ",
    );
    const files = [file("docs/thread.md"), file("README.md"), file("read")];

    expect(
      buildReferenceMenuItems({ sessions: [], subagents, files, query: "READ" }).map(
        (item) => item.id,
      ),
    ).toEqual([
      "file:read",
      "subagent:reader",
      "file:README.md",
      "subagent:explore",
      "subagent:general",
      "file:docs/thread.md",
    ]);
  });

  test("lists sessions first, in the order of the directory", () => {
    const session = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" },
      "Read plan",
    );
    expect(
      buildReferenceMenuItems({
        sessions: [session],
        subagents: filterSubagents([subagent("reader", "Reader")], "read"),
        files: [file("read")],
        query: "read",
      }).map((item) => item.id),
    ).toEqual(["session:chat:c-1", "file:read", "subagent:reader"]);
  });

  test("opens the @ menu for bare @ when the composer has session mention context", () => {
    const sessionsOnly = {
      supportsFileSearch: false,
      supportsSubagentReferences: false,
      supportsSessionMentions: true,
    };
    expect(isReferenceTriggerAvailable(sessionsOnly, "")).toBe(false);
    expect(isReferenceTriggerAvailable(sessionsOnly, "fix")).toBe(true);
    expect(
      isReferenceTriggerAvailable({ ...sessionsOnly, hasSessionMentionContext: true }, ""),
    ).toBe(true);
    expect(isReferenceTriggerAvailable({ ...sessionsOnly, supportsFileSearch: true }, "")).toBe(
      true,
    );
  });

  test("shows a failed search before failed subagents", () => {
    expect(referenceMenuError({ files: null, sessions: "No host", subagents: "No list" })).toEqual({
      source: "sessions",
      error: "No host",
    });
    expect(referenceMenuError({ files: null, sessions: null, subagents: null })).toBeNull();
  });

  test("groups reference menu items into sections without repeating headers", () => {
    const thisTask = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "task", taskId: "t-1", role: "spec", externalSessionId: "s1" },
        "Add login · Spec",
      ),
      inCurrentContext: true,
    };
    const otherTask = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "task", taskId: "t-2", role: "spec", externalSessionId: "s2" },
      "Add signup · Spec",
    );
    const thisChat = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" },
        "Auth chat",
      ),
      inCurrentContext: true,
    };

    expect([
      ...referenceMenuSectionHeaders([
        { kind: "session", entry: thisTask },
        { kind: "session", entry: otherTask },
        { kind: "file" },
      ]),
    ]).toEqual([
      [0, "This task"],
      [1, "Other sessions"],
      [2, "Files"],
    ]);

    expect([
      ...referenceMenuSectionHeaders([{ kind: "session", entry: thisChat }, { kind: "subagent" }]),
    ]).toEqual([
      [0, "This chat"],
      [1, "Subagents"],
    ]);

    expect([
      ...referenceMenuSectionHeaders([
        { kind: "session", entry: otherTask },
        { kind: "file" },
        { kind: "subagent" },
        { kind: "file" },
      ]),
    ]).toEqual([
      [0, "Sessions"],
      [1, "Subagents & files"],
    ]);

    expect([...referenceMenuSectionHeaders([{ kind: "file" }, { kind: "file" }])]).toEqual([]);
  });
});
