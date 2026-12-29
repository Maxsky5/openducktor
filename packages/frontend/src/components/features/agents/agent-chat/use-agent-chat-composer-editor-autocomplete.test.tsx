import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { QueryProvider } from "@/test-utils/query-provider";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { PropsWithChildren, ReactElement } from "react";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import { buildFileSearchResult } from "./agent-chat-test-fixtures";
import { useAgentChatComposerEditorAutocomplete } from "./use-agent-chat-composer-editor-autocomplete";
import { sessionEntryFixture } from "@openducktor/frontend-core/test-support/session-directory-fixtures";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

const slashCommands = [
  {
    id: "compact",
    trigger: "compact",
    title: "Compact",
    description: "Compact the current session",
    hints: ["compact"],
  },
  {
    id: "continue",
    trigger: "continue",
    title: "Continue",
    description: "Continue the current work",
    hints: ["continue"],
  },
];

const skills = [
  {
    id: "/skills/review/SKILL.md",
    name: "review",
    path: "/skills/review/SKILL.md",
    title: "Review",
    description: "Review code",
  },
  {
    id: "/skills/refactor/SKILL.md",
    name: "refactor",
    path: "/skills/refactor/SKILL.md",
    title: "Refactor",
    description: "Improve structure",
  },
];

const subagents = [
  {
    id: "reviewer",
    name: "reviewer",
    label: "Reviewer",
    description: "Review code",
  },
  {
    id: "docs",
    name: "docs",
    label: "Docs",
    description: "Update docs",
  },
];

type AutocompleteProps = Parameters<typeof useAgentChatComposerEditorAutocomplete>[0];
type AutocompleteState = ReturnType<typeof useAgentChatComposerEditorAutocomplete>;

const filePaths = ({ referenceMenuItems }: AutocompleteState): string[] =>
  referenceMenuItems.flatMap((item) => (item.kind === "file" ? [item.result.path] : []));

const subagentNames = ({ referenceMenuItems }: AutocompleteState): string[] =>
  referenceMenuItems.flatMap((item) => (item.kind === "subagent" ? [item.subagent.name] : []));

const createAutocompleteProps = (
  searchFiles: (query: string) => Promise<ReturnType<typeof buildFileSearchResult>[]>,
  options: Partial<
    Pick<
      AutocompleteProps,
      | "disabled"
      | "supportsSlashCommands"
      | "supportsFileSearch"
      | "supportsSkillReferences"
      | "supportsSubagentReferences"
    >
  > & {
    skills?: typeof skills;
    subagents?: typeof subagents;
    /** The session search of the host. With it, the composer has a session mention scope. */
    searchSessions?: (query: string) => Promise<SessionDirectoryEntry[]>;
  } = {},
): AutocompleteProps => ({
  disabled: options.disabled ?? false,
  supportsSlashCommands: options.supportsSlashCommands ?? true,
  supportsFileSearch: options.supportsFileSearch ?? true,
  supportsSkillReferences: options.supportsSkillReferences ?? false,
  supportsSubagentReferences: options.supportsSubagentReferences ?? false,
  slashCommands: [...slashCommands],
  skills: options.skills ? [...options.skills] : [],
  subagents: options.subagents ? [...options.subagents] : [],
  searchFiles,
  pullRequestSource: null,
  sessionMentionScope: options.searchSessions
    ? { directory: { workspaceId: "ws-1", currentSessionId: null, context: null } }
    : null,
});

const createHarness = (
  searchFiles: (query: string) => Promise<ReturnType<typeof buildFileSearchResult>[]>,
  options: Parameters<typeof createAutocompleteProps>[1] = {},
) => {
  const { searchSessions } = options;
  const connection = createTestClientConnection(
    searchSessions
      ? {
          client: {
            sessionDirectoryList: async ({ query = "" }) => {
              const entries = await searchSessions(query);
              return { entries, nextCursor: null, total: entries.length };
            },
          },
        }
      : {},
  );
  const Wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );
  return createHookHarness(
    useAgentChatComposerEditorAutocomplete,
    createAutocompleteProps(searchFiles, options),
    { wrapper: Wrapper },
  );
};

const buildDraft = (text: string, segmentId = "segment-1") => ({
  segments: [createTextSegment(text, segmentId)],
  attachments: [],
});

const FILE_SEARCH_DEBOUNCE_MS = 100;
const FILE_SEARCH_LOADING_DELAY_MS = 500;

const advanceTimers = (ms: number): void => {
  jest.advanceTimersByTime(ms);
};

/** Lets the session search query settle: its fetch and the batched notifications of the cache. */
const settleSessionSearch = async (): Promise<void> => {
  for (let step = 0; step < 5; step += 1) {
    await Promise.resolve();
    jest.advanceTimersByTime(0);
  }
};

describe("useAgentChatComposerEditorAutocomplete", () => {
  test("keeps the active slash command while the text of the trigger stays the same", async () => {
    const harness = createHarness(async () => []);
    await harness.mount();
    const caret = { segmentId: "segment-1", offset: 2 };
    await harness.run((state) => state.syncMenusForSelectionTarget(buildDraft("/c"), caret));
    await harness.run((state) => {
      state.moveActiveSlashIndex(1);
    });

    // A key that changes no text, such as Shift, syncs the menus again.
    await harness.run((state) => state.syncMenusForSelectionTarget(buildDraft("/c"), caret));

    expect(harness.getLatest().activeSlashIndex).toBe(1);
    await harness.unmount();
  });

  test("filters slash commands from the current selection target", async () => {
    const searchFiles = mock(async () => []);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("/comp"), {
        segmentId: "segment-1",
        offset: 5,
      });
    });

    const latest = harness.getLatest();
    expect(latest.showSlashMenu).toBe(true);
    expect(latest.filteredSlashCommands.map((command) => command.trigger)).toEqual(["compact"]);
    expect(latest.showReferenceMenu).toBe(false);

    await harness.unmount();
  });

  test("filters skills from dollar trigger only when skill references are supported", async () => {
    const searchFiles = mock(async () => []);
    const harness = createHarness(searchFiles, {
      supportsSkillReferences: true,
      skills,
    });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("use $rev"), {
        segmentId: "segment-1",
        offset: 8,
      });
    });

    expect(harness.getLatest().showSkillMenu).toBe(true);
    expect(harness.getLatest().filteredSkills.map((skill) => skill.name)).toEqual(["review"]);

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("use $rev"), {
        segmentId: "segment-1",
        offset: 8,
      });
    });

    expect(harness.getLatest().filteredSkills.map((skill) => skill.name)).toEqual(["review"]);

    await harness.unmount();

    const unsupportedHarness = createHarness(searchFiles, {
      supportsSkillReferences: false,
      skills,
    });
    await unsupportedHarness.mount();

    await unsupportedHarness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("use $rev"), {
        segmentId: "segment-1",
        offset: 8,
      });
    });

    expect(unsupportedHarness.getLatest().showSkillMenu).toBe(false);
    expect(unsupportedHarness.getLatest().filteredSkills).toEqual([]);

    await unsupportedHarness.unmount();
  });

  test("does not restore stale slash menu after slash support returns", async () => {
    const searchFiles = mock(async () => []);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("/comp"), {
        segmentId: "segment-1",
        offset: 5,
      });
    });

    expect(harness.getLatest().showSlashMenu).toBe(true);

    await harness.update(
      createAutocompleteProps(searchFiles, {
        supportsSlashCommands: false,
      }),
    );

    expect(harness.getLatest().slashMenuState).toBeNull();
    expect(harness.getLatest().showSlashMenu).toBe(false);

    await harness.update(createAutocompleteProps(searchFiles));

    expect(harness.getLatest().slashMenuState).toBeNull();
    expect(harness.getLatest().showSlashMenu).toBe(false);

    await harness.unmount();
  });

  test("keeps previous file results while a newer search is pending", async () => {
    const firstSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const secondSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const searchFiles = mock((query: string) => {
      return query === "a" ? firstSearch.promise : secondSearch.promise;
    });

    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    await harness.run(() => {
      jest.advanceTimersByTime(FILE_SEARCH_DEBOUNCE_MS);
      firstSearch.resolve([buildFileSearchResult({ path: "src/alpha.ts", name: "alpha.ts" })]);
    });

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });
    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).toHaveBeenLastCalledWith("ab");
    const loadingState = harness.getLatest();
    expect(loadingState.showReferenceMenu).toBe(true);
    expect(loadingState.isFileSearchLoading).toBe(false);
    expect(filePaths(loadingState)).toEqual(["src/alpha.ts"]);

    await harness.run(() => {
      secondSearch.resolve([buildFileSearchResult({ path: "src/ab.ts", name: "ab.ts" })]);
    });

    expect(filePaths(harness.getLatest())).toEqual(["src/ab.ts"]);

    await harness.unmount();
  });

  test("shows file search loading only after the pending search exceeds the delay", async () => {
    const slowSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const searchFiles = mock(() => slowSearch.promise);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@slow"), {
        segmentId: "segment-1",
        offset: 5,
      });
    });

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(harness.getLatest().isFileSearchLoading).toBe(false);

    await harness.run(() => advanceTimers(FILE_SEARCH_LOADING_DELAY_MS - 1));
    expect(harness.getLatest().isFileSearchLoading).toBe(false);

    await harness.run(() => advanceTimers(1));
    expect(harness.getLatest().isFileSearchLoading).toBe(true);

    await harness.run(() => {
      slowSearch.resolve([buildFileSearchResult({ path: "src/slow.ts", name: "slow.ts" })]);
    });

    expect(harness.getLatest().isFileSearchLoading).toBe(false);
    expect(filePaths(harness.getLatest())).toEqual(["src/slow.ts"]);

    await harness.unmount();
  });

  test("filters subagents from the file reference trigger", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles, {
      supportsSubagentReferences: true,
      subagents,
    });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@rev"), {
        segmentId: "segment-1",
        offset: 4,
      });
    });

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(subagentNames(harness.getLatest())).toEqual(["reviewer"]);
    expect(harness.getLatest().referenceMenuItems.map((item) => item.kind)).toEqual([
      "subagent",
      "file",
    ]);
    expect(searchFiles).toHaveBeenCalledWith("rev");

    await harness.unmount();
  });

  test("opens the @ menu for subagents without searching files when file search is unsupported", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles, {
      supportsFileSearch: false,
      supportsSubagentReferences: true,
      subagents,
    });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@doc"), {
        segmentId: "segment-1",
        offset: 4,
      });
    });

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(harness.getLatest().isFileSearchLoading).toBe(false);
    expect(subagentNames(harness.getLatest())).toEqual(["docs"]);
    expect(searchFiles).not.toHaveBeenCalled();

    await harness.unmount();
  });

  const sessionEntry = sessionEntryFixture(
    { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" },
    "Login decision",
  );

  test("lists matching sessions before subagents and files after one character", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const searchSessions = mock(async () => [sessionEntry]);
    const harness = createHarness(searchFiles, {
      supportsSubagentReferences: true,
      subagents,
      searchSessions,
    });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@lo"), { segmentId: "segment-1", offset: 3 });
    });
    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));
    await harness.run(settleSessionSearch);

    expect(searchSessions).toHaveBeenCalledWith("lo");
    expect(harness.getLatest().referenceMenuItems.map((item) => item.kind)).toEqual([
      "session",
      "file",
    ]);

    await harness.unmount();
  });

  test("keeps the menu of today for a bare @, and offers sessions without file search or subagents", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const searchSessions = mock(async () => [sessionEntry]);
    const harness = createHarness(searchFiles, {
      supportsFileSearch: false,
      supportsSubagentReferences: false,
      searchSessions,
    });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@"), { segmentId: "segment-1", offset: 1 });
    });
    expect(harness.getLatest().showReferenceMenu).toBe(false);

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@log"), { segmentId: "segment-1", offset: 4 });
    });
    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));
    await harness.run(settleSessionSearch);

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(harness.getLatest().referenceMenuItems.map((item) => item.kind)).toEqual(["session"]);
    expect(searchFiles).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("reports a failed session search without dropping the file results", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const searchSessions = mock(async () => {
      throw new Error("Host offline.");
    });
    const harness = createHarness(searchFiles, { searchSessions });
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@lo"), { segmentId: "segment-1", offset: 3 });
    });
    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));
    await harness.run(settleSessionSearch);

    expect(harness.getLatest().sessionSearchError).toBe("Failed to search sessions. Host offline.");
    expect(harness.getLatest().referenceMenuItems.map((item) => item.kind)).toEqual(["file"]);

    await harness.unmount();
  });

  test("ignores stale file search responses after a newer query", async () => {
    const firstSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const secondSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const searchFiles = mock((query: string) => {
      return query === "a" ? firstSearch.promise : secondSearch.promise;
    });

    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).toHaveBeenCalledTimes(2);

    await harness.run(() => {
      secondSearch.resolve([buildFileSearchResult({ path: "src/ab.ts", name: "ab.ts" })]);
    });

    expect(filePaths(harness.getLatest())).toEqual(["src/ab.ts"]);
    await harness.run(() => {
      firstSearch.resolve([buildFileSearchResult({ path: "src/alpha.ts", name: "alpha.ts" })]);
    });

    expect(filePaths(harness.getLatest())).toEqual(["src/ab.ts"]);

    await harness.unmount();
  });

  test("ignores stale file search responses after file search support is disabled", async () => {
    const fileSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const searchFiles = mock(() => fileSearch.promise);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(harness.getLatest().isFileSearchLoading).toBe(false);

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).toHaveBeenCalledTimes(1);

    await harness.update(
      createAutocompleteProps(searchFiles, {
        supportsFileSearch: false,
      }),
    );

    expect(harness.getLatest().referenceMenuState).toBeNull();
    expect(harness.getLatest().showReferenceMenu).toBe(false);
    expect(harness.getLatest().isFileSearchLoading).toBe(false);

    await harness.run(() => {
      fileSearch.resolve([buildFileSearchResult({ path: "src/alpha.ts", name: "alpha.ts" })]);
    });

    await harness.update(createAutocompleteProps(searchFiles));

    expect(harness.getLatest().referenceMenuState).toBeNull();
    expect(harness.getLatest().showReferenceMenu).toBe(false);
    expect(filePaths(harness.getLatest())).toEqual([]);

    await harness.unmount();
  });

  test("does not start a scheduled file search after file search support is disabled", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    await harness.update(
      createAutocompleteProps(searchFiles, {
        supportsFileSearch: false,
      }),
    );

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("keeps a scheduled file search when the search callback identity changes", async () => {
    const firstSearchFiles = mock(async () => [buildFileSearchResult()]);
    const secondSearchFiles = mock(async () => [
      buildFileSearchResult({ path: "src/latest.ts", name: "latest.ts" }),
    ]);
    const harness = createHarness(firstSearchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    await harness.update(createAutocompleteProps(secondSearchFiles));

    expect(harness.getLatest().showReferenceMenu).toBe(true);
    expect(harness.getLatest().referenceMenuState).not.toBeNull();

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(firstSearchFiles).not.toHaveBeenCalled();
    expect(secondSearchFiles).toHaveBeenCalledTimes(1);
    expect(secondSearchFiles).toHaveBeenCalledWith("a");
    expect(filePaths(harness.getLatest())).toEqual(["src/latest.ts"]);
    expect(harness.getLatest().showReferenceMenu).toBe(true);

    await harness.unmount();
  });

  test("debounces rapid file search queries to the latest trigger", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });
    await harness.run(() => advanceTimers(50));
    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });
    await harness.run(() => advanceTimers(25));
    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@abc"), {
        segmentId: "segment-1",
        offset: 4,
      });
    });

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS - 1));
    expect(searchFiles).not.toHaveBeenCalled();

    await harness.run(() => advanceTimers(1));

    expect(searchFiles).toHaveBeenCalledTimes(1);
    expect(searchFiles).toHaveBeenCalledWith("abc");

    await harness.unmount();
  });

  test("does not start a scheduled file search after the reference menu closes", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
      state.closeMenus();
    });

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).not.toHaveBeenCalled();

    await harness.unmount();
  });

  test("does not start a scheduled file search after unmount", async () => {
    const searchFiles = mock(async () => [buildFileSearchResult()]);
    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@a"), {
        segmentId: "segment-1",
        offset: 2,
      });
    });

    await harness.unmount();
    jest.advanceTimersByTime(FILE_SEARCH_DEBOUNCE_MS);

    expect(searchFiles).not.toHaveBeenCalled();
  });

  test("does not repeat the same file search request for an unchanged trigger", async () => {
    const firstSearch = Promise.withResolvers<ReturnType<typeof buildFileSearchResult>[]>();
    const searchFiles = mock(() => firstSearch.promise);

    const harness = createHarness(searchFiles);
    await harness.mount();

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });

    expect(searchFiles).not.toHaveBeenCalled();
    expect(harness.getLatest().isFileSearchLoading).toBe(false);

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });

    expect(searchFiles).not.toHaveBeenCalled();

    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).toHaveBeenCalledTimes(1);

    await harness.run(() => {
      firstSearch.resolve([buildFileSearchResult({ path: "src/ab.ts", name: "ab.ts" })]);
    });
    expect(filePaths(harness.getLatest())).toEqual(["src/ab.ts"]);

    await harness.run((state) => {
      state.syncMenusForSelectionTarget(buildDraft("@ab"), {
        segmentId: "segment-1",
        offset: 3,
      });
    });
    await harness.run(() => advanceTimers(FILE_SEARCH_DEBOUNCE_MS));

    expect(searchFiles).toHaveBeenCalledTimes(1);

    await harness.unmount();
  });
});
