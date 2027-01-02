import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { REMOTE_SUBAGENTS_CAPABILITY } from "@openducktor/contracts";
import type { AgentSlashCommand } from "@openducktor/core";
import { WorkspaceScopeContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import type { SessionPromptInput } from "@openducktor/frontend-core/sessions/composer/prompt-input/use-session-prompt-input";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import {
  createHostRuntimeStatusContextValue,
  createWorkspaceRecordFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ComposerTrigger } from "./composer-segments";
import { useComposerSuggestions } from "./use-composer-suggestions";

const workspace = createWorkspaceRecordFixture();
const command = (id: string): AgentSlashCommand => ({ id, trigger: id, title: id, hints: [] });
const subagents = [{ id: "reviewer", name: "reviewer" }];
const file = (path: string) => ({ id: path, path, name: path, kind: "code" as const });
const trigger = (kind: ComposerTrigger["kind"], query: string): ComposerTrigger => ({
  kind,
  query,
  textSegmentId: "text",
  rangeStart: 0,
  rangeEnd: query.length + 1,
});

const setup = (
  first: ComposerTrigger,
  commands: AgentSlashCommand[] = [],
  fileMentionsUnavailableReason: string | null = null,
) => {
  const searchFiles = mock(async (query: string) => [file(`${query || "all"}.ts`)]);
  const promptInput = (slashCommands: AgentSlashCommand[]): SessionPromptInput => ({
    slashCommands: {
      supportsSlashCommands: true,
      slashCommands,
      slashCommandsError: null,
      isSlashCommandsLoading: false,
      isMcpPromptsLoading: false,
      retrySlashCommands: null,
    },
    skills: {
      skills: [],
      skillsError: null,
      isSkillsLoading: false,
      retrySkills: null,
    },
    subagents: {
      subagents,
      subagentsError: null,
      isSubagentsLoading: false,
      retrySubagents: null,
    },
    searchFiles,
    fileMentionsUnavailableReason,
    goals: null,
    refreshCatalogIfStale: () => {},
    support: {
      runtimeSupportsSlashCommands: true,
      supportsAttachments: true,
      supportsSkillReferences: true,
      supportsFileSearch: fileMentionsUnavailableReason === null,
      supportsSubagentReferences: true,
    },
  });
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) => capability === REMOTE_SUBAGENTS_CAPABILITY,
      client: {
        sessionDirectoryList: async () => ({ entries: [], nextCursor: null, total: 0 }),
      },
    }),
  });
  const status = createHostRuntimeStatusContextValue({ statusByKind: {} });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceScopeContext value={{ workspaces: [workspace], activeWorkspace: workspace }}>
        <HostRuntimeStatusContext value={status}>{children}</HostRuntimeStatusContext>
      </WorkspaceScopeContext>
    </ClientConnectionProvider>
  );
  const initial = { current: first, input: promptInput(commands) };
  const view = renderHook(
    ({ current, input }: typeof initial) => {
      const scope = useSessionMentionScope(workspace.workspaceId, null, "/repo/task");
      return useComposerSuggestions(current, input, scope);
    },
    { wrapper, initialProps: initial },
  );
  return {
    searchFiles,
    notice: () => view.result.current.notice,
    ids: () => view.result.current.items.map(({ id }) => id),
    update: (current: ComposerTrigger, next: AgentSlashCommand[] = commands) =>
      view.rerender({ current, input: promptInput(next) }),
    close: () => {
      view.unmount();
      connection.dispose();
    },
  };
};

test("the `@` menu shows its rows while the user types, with a session mention scope", async () => {
  const menu = setup(trigger("reference", ""));
  try {
    await waitFor(() => expect(menu.ids().join()).toContain("all.ts"));
    for (const query of ["r", "re", "rev"]) menu.update(trigger("reference", query));
    await waitFor(() => expect(menu.ids().join()).toContain("rev.ts"));
    expect(menu.ids().join()).toContain("reviewer");
  } finally {
    menu.close();
  }
});

test("the `@` menu of a draft without a folder says why it has no files", async () => {
  const menu = setup(trigger("reference", "rev"), [], "Files come later.");
  try {
    await waitFor(() => expect(menu.ids().join()).toContain("reviewer"));
    expect(menu.notice()).toBe("Files come later.");
    expect(menu.searchFiles).not.toHaveBeenCalled();
    menu.update(trigger("slash", ""));
    expect(menu.notice()).toBeNull();
  } finally {
    menu.close();
  }
});

test("MCP prompts that load later go after the shown rows of the `/` menu", () => {
  const slash = trigger("slash", "");
  const menu = setup(slash, [command("compact"), command("review")]);
  try {
    menu.update(slash, [command("compact"), command("docs:ask"), command("review")]);
    expect(menu.ids()).toEqual(["command:compact", "command:review", "command:docs:ask"]);
  } finally {
    menu.close();
  }
});

test("a prompt that loads later moves no row out of a full `/` menu", () => {
  const slash = trigger("slash", "");
  const early = Array.from({ length: 40 }, (_, index) => command(`a${index + 10}`));
  const complete = [...early.slice(0, 5), command("a14:ask"), ...early.slice(5)];
  const menu = setup(slash, early);
  try {
    const shown = menu.ids();
    expect(shown).toHaveLength(30);
    menu.update(slash, complete);
    expect(menu.ids()).toEqual(shown);
    // The list has a limit, and typing brings each later row into it.
    menu.update(trigger("slash", "ask"), complete);
    expect(menu.ids()).toEqual(["command:a14:ask"]);
  } finally {
    menu.close();
  }
});
