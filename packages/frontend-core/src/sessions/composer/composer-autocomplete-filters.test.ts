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
      "file:docs/thread.md",
      "subagent:explore",
      "subagent:general",
    ]);
  });

  test("ranks typed @ references across sessions, subagents, and files by match quality", () => {
    const exactFile = file(".agent/agents");
    const exactStemFile = file("AGENTS.md");
    const prefixFile = file("src/agents-page.tsx");
    const substringSession = sessionEntryFixture(
      { workspaceId: "ws-other", kind: "workspace", workspaceSessionId: "c-1" },
      "You are the Queue Receiver. Other agents will send messages",
    );
    const fuzzySession = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-2" },
      "OpenCode V2 subagent smoke check",
    );

    expect(
      buildReferenceMenuItems({
        sessions: [substringSession, fuzzySession],
        subagents: [],
        files: [prefixFile, exactStemFile, exactFile],
        query: "agents",
      }).map((item) => item.id),
    ).toEqual([
      "file:AGENTS.md",
      "file:.agent/agents",
      "file:src/agents-page.tsx",
      "session:chat:c-1",
      "session:chat:c-2",
    ]);
  });

  test("pins direct current-task matches above exact file matches while letting exact files beat other-task sessions", () => {
    const currentTaskSpec = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "task", taskId: "t-1", role: "spec", externalSessionId: "s1" },
        "Add Facebook login · Spec",
      ),
      roleLabel: "Spec",
      roleSessionNumber: 1,
      inCurrentContext: true,
    };
    const otherTaskSpec = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "task", taskId: "t-2", role: "spec", externalSessionId: "s2" },
        "Add Github login · Spec",
      ),
      roleLabel: "Spec",
      roleSessionNumber: 1,
    };

    expect(
      buildReferenceMenuItems({
        sessions: [currentTaskSpec, otherTaskSpec],
        subagents: [],
        files: [file("src/spec.ts")],
        query: "spec",
      }).map((item) => item.id),
    ).toEqual(["session:task:t-1:s1", "file:src/spec.ts", "session:task:t-2:s2"]);
  });

  test("lists current-context sessions before subagents on bare @", () => {
    const currentTaskSpec = {
      ...sessionEntryFixture(
        { workspaceId: "ws-1", kind: "task", taskId: "t-1", role: "spec", externalSessionId: "s1" },
        "Add Facebook login · Spec",
      ),
      inCurrentContext: true,
    };
    expect(
      buildReferenceMenuItems({
        sessions: [currentTaskSpec],
        subagents: [subagent("explore", "Explore")],
        files: [],
        query: "",
      }).map((item) => item.id),
    ).toEqual(["session:task:t-1:s1", "subagent:explore"]);
  });

  test("opens the @ menu for bare @ when the composer has session mention context", () => {
    const sessionsOnly = {
      supportsFileSearch: false,
      supportsSubagentReferences: false,
      supportsSessionOrModelMentions: true,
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
    expect(
      referenceMenuError({ files: null, sessions: "No host", subagents: "No list", models: null }),
    ).toEqual({
      source: "sessions",
      error: "No host",
    });
    const clear = { files: null, sessions: null, subagents: null, models: null };
    expect(referenceMenuError(clear)).toBeNull();
    expect(referenceMenuError({ ...clear, models: "Catalog offline" })).toEqual({
      source: "models",
      error: "Catalog offline",
    });
  });

  test("labels the leading current-context section and the following section", () => {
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
        { kind: "file" },
        { kind: "session", entry: otherTask },
      ]),
    ]).toEqual([
      [0, "This task"],
      [1, "Other matches"],
    ]);

    expect([
      ...referenceMenuSectionHeaders([{ kind: "session", entry: thisChat }, { kind: "subagent" }]),
    ]).toEqual([
      [0, "This chat"],
      [1, "Subagents"],
    ]);

    expect([
      ...referenceMenuSectionHeaders([
        { kind: "session", entry: thisTask },
        { kind: "session", entry: otherTask },
      ]),
    ]).toEqual([
      [0, "This task"],
      [1, "Other sessions"],
    ]);

    expect([
      ...referenceMenuSectionHeaders([{ kind: "file" }, { kind: "session", entry: otherTask }]),
    ]).toEqual([]);
  });
});
