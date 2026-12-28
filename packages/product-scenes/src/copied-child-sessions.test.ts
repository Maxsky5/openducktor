import { describe, expect, test } from "bun:test";
import { CHILD_LABELS } from "./replicas/studio/ChildSession";
import { DEFAULT_PROFILE } from "./replicas/studio/ReferenceMenuRow";
import { SUBAGENT_DETAILS } from "./replicas/transcript/SubagentCard";
import { CATALOGS, modelName, RUNTIME_LABELS } from "./sample/models";
import {
  FILE_ROWS,
  MENU_SECTIONS,
  MODELS,
  PREVIEW,
  QUERY,
  REPLY,
  RUN,
  TASK_SESSIONS,
} from "./scenes/delegate/sample";
import { ANSWER, SIDE_COMMAND, SLASH_COMMANDS } from "./scenes/side-chat/sample";
import { importProduct, readProductWords } from "./test-support/product-source";

const PANELS = "packages/frontend/src/features/session-panels";
const COMPOSER = "packages/frontend-core/src/sessions/composer";

type Run = {
  status: "starting" | "active" | "succeeded";
  waitingFor: string[];
  pendingInput: never[];
  delivery?: "sending" | "delivered";
  preview?: string;
};
// SAFETY: subagent-run-details.ts exports these functions, and a missing export fails the test.
const details = await importProduct<{
  managedDetail: (run: Run) => string;
}>("packages/frontend-core/src/sessions/session-view/subagent-run-details.ts");
// SAFETY: format-agent-duration.ts exports this function, and a missing export fails the test.
const { formatAgentDuration } = await importProduct<{
  formatAgentDuration: (durationMs: number) => string;
}>("packages/frontend-core/src/sessions/transcript/format-agent-duration.ts");
// SAFETY: workspace-session-menu.ts exports this label, and a missing export fails the test.
const { SIDE_CHAT_MENTION } = await importProduct<{ SIDE_CHAT_MENTION: { label: string } }>(
  "packages/frontend-core/src/workspace-sessions/workspace-session-menu.ts",
);

type MenuItem = { kind: string; label: string };
type ModelText = { title: string; subtitle: string; description: string | null };
/** The catalog of a runtime profile, with the fields that the model search reads. */
type Resource = {
  runtimeProfileId: string;
  runtimeKind: string;
  catalog: {
    models: { modelId: string; modelName: string; providerId: string; providerName: string }[];
  };
  isLoading: boolean;
  error: null;
  unavailableReason: null;
};
// SAFETY: model-mentions.ts exports these functions, and a missing export fails the test.
const mentions = await importProduct<{
  findModelMentions: (
    query: string,
    profiles: readonly { id: string; runtimeKind: string; name: string }[],
    resources: readonly Resource[],
  ) => { items: MenuItem[] };
  modelMenuText: (item: MenuItem) => ModelText;
}>(`${COMPOSER}/model-mentions.ts`);

/** A session of the current task, with the fields that the reference menu reads. */
type Entry = { kind: "task"; roleLabel: string; displayName: string; inCurrentContext: true };
// SAFETY: composer-autocomplete-filters.ts exports this function, and a missing export fails the
// test.
const { referenceMenuSectionHeaders } = await importProduct<{
  referenceMenuSectionHeaders: (
    items: readonly ({ kind: "session"; entry: Entry } | { kind: "file" })[],
  ) => ReadonlyMap<number, string>;
}>(`${COMPOSER}/composer-autocomplete-filters.ts`);
// SAFETY: session-directory-presentation.ts exports this function, and a missing export fails the
// test.
const { sessionDirectoryMenuItem } = await importProduct<{
  sessionDirectoryMenuItem: (entry: Entry) => { title: string; subtitle: string | null };
}>("packages/frontend-core/src/sessions/session-directory-presentation.ts");

type Command = { trigger: string; source?: string; description?: string; hints: string[] };
// SAFETY: use-chat-composer-slash-commands.ts exports this function, and a missing export fails the
// test.
const { mergeSlashCommands } = await importProduct<{
  mergeSlashCommands: (runtime: Command[], prompts: Command[], system: Command[]) => Command[];
}>(`${COMPOSER}/prompt-input/use-chat-composer-slash-commands.ts`);
// SAFETY: slash-command-schemas.ts exports these commands, and a missing export fails the test.
const commands = await importProduct<{
  GOAL_SLASH_COMMAND: Command;
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND: Command;
}>("packages/contracts/src/slash-command-schemas.ts");

const run = (status: Run["status"], more: Partial<Run> = {}): Run => ({
  status,
  waitingFor: [],
  pendingInput: [],
  ...more,
});

const taskEntries = TASK_SESSIONS.map(({ title }): Entry => ({
  kind: "task",
  roleLabel: title,
  displayName: title,
  inCurrentContext: true,
}));

describe("the subagent card copied from the app", () => {
  test("the card shows the state of the run, then the start of the reply", () => {
    expect(details.managedDetail(run("starting"))).toBe(SUBAGENT_DETAILS.starting);
    expect(details.managedDetail(run("active"))).toBe(SUBAGENT_DETAILS.running);
    expect(details.managedDetail(run("succeeded", { delivery: "sending" }))).toBe(
      SUBAGENT_DETAILS.sending,
    );
    expect(PREVIEW).toBe(
      details.managedDetail(
        run("succeeded", { delivery: "delivered", preview: REPLY.join("\n\n") }),
      ),
    );
  });

  test("the run times have the format of the app", () => {
    expect(formatAgentDuration(RUN.seconds * 1000)).toBe(`${RUN.seconds}s`);
    expect(formatAgentDuration(9200)).toBe(ANSWER.worked);
  });
});

describe("the reference menu copied from the app", () => {
  test("the query finds the models of the menu, in their order and with their lines", () => {
    const resources = Object.entries(CATALOGS).map(([runtimeKind, models]): Resource => ({
      runtimeProfileId: runtimeKind,
      runtimeKind,
      catalog: {
        models: models.map((model) => ({
          modelId: model.id,
          modelName: model.name,
          providerId: model.provider.toLowerCase().replaceAll(" ", "-"),
          providerName: model.provider,
        })),
      },
      isLoading: false,
      error: null,
      unavailableReason: null,
    }));
    const found = mentions.findModelMentions(QUERY, [], resources).items.map((item) => {
      const { title, subtitle, description } = mentions.modelMenuText(item);
      return { title, subtitle, description };
    });
    expect(found).toEqual(
      MODELS.map((target) => ({
        title: modelName(target),
        subtitle: `${RUNTIME_LABELS[target.runtime]} · ${DEFAULT_PROFILE}`,
        description: target.model,
      })),
    );
  });

  test("a bare @ lists the sessions of the task, then files", () => {
    const headers = referenceMenuSectionHeaders([
      ...taskEntries.map((entry) => ({ kind: "session" as const, entry })),
      ...FILE_ROWS.map(() => ({ kind: "file" as const })),
    ]);
    expect([...headers]).toEqual([
      [0, MENU_SECTIONS.task],
      [TASK_SESSIONS.length, MENU_SECTIONS.files],
    ]);
    expect(taskEntries.map(sessionDirectoryMenuItem)).toEqual(
      TASK_SESSIONS.map(({ title }) => ({ title, subtitle: null })),
    );
  });
});

describe("the side chat copied from the app", () => {
  test("the slash menu has the commands of the app in their order", () => {
    const { GOAL_SLASH_COMMAND: goal, MANUAL_SESSION_COMPACTION_SLASH_COMMAND: compact } = commands;
    const prompts = SLASH_COMMANDS.filter(({ source }) => source === "custom");
    const merged = mergeSlashCommands(
      [compact],
      prompts.map((prompt) => ({ ...prompt, hints: [] })),
      [goal, { ...SIDE_COMMAND, hints: [SIDE_COMMAND.hint] }],
    );
    expect(
      merged.map(({ trigger, source, description, hints }) => ({
        trigger,
        source,
        description,
        hint: hints.join(" "),
      })),
    ).toEqual(SLASH_COMMANDS.map((command) => ({ hint: "", ...command })));
  });

  test("the panel shows the words of the app", async () => {
    expect(SIDE_CHAT_MENTION.label).toBe(CHILD_LABELS.mention);
    const words = await readProductWords([
      `${PANELS}/session-child-view.tsx`,
      `${PANELS}/child-run-details.tsx`,
      `${PANELS}/session-panel-tab-presentation.ts`,
    ]);
    for (const label of Object.values(CHILD_LABELS).filter((text) => text !== CHILD_LABELS.mention))
      expect(words).toContain(label);
    const source = await readProductWords([
      `${COMPOSER}/prompt-input/use-chat-composer-slash-commands.ts`,
    ]);
    expect(source).toContain(`trigger: "${SIDE_COMMAND.trigger}"`);
    expect(source).toContain(`description: "${SIDE_COMMAND.description}"`);
    expect(source).toContain(`hints: ["${SIDE_COMMAND.hint}"]`);
  });
});
