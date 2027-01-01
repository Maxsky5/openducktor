import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type { AgentFileSearchResult } from "@openducktor/core";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { sessionEntryFixture } from "@openducktor/frontend-core/test-support/session-directory-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { PropsWithChildren, ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { buildComposerCatalog } from "../agent-chat-composer-test-helpers";
import { buildFileSearchResult } from "../agent-chat-test-fixtures";
import type { ComposerCatalog } from "./composer-catalog";
import { useComposerMenu } from "./use-composer-menu";

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

const command = (trigger: string) => ({ id: trigger, trigger, title: trigger, hints: [] });
const skill = (name: string) => ({ id: name, name, path: `/skills/${name}/SKILL.md` });
const subagent = (name: string) => ({ id: name, name, label: name });
const file = (name: string): AgentFileSearchResult =>
  buildFileSearchResult({ id: name, name, path: `src/${name}` });

const SUBAGENTS = {
  support: { supportsSubagentReferences: true },
  subagents: { subagents: [subagent("reviewer"), subagent("docs")] },
};
const COMMANDS = { slashCommands: [command("compact"), command("continue")] };

const SEARCH_DEBOUNCE_MS = 100;
const LOADING_DELAY_MS = 500;

const mountMenu = async (
  overrides: Parameters<typeof buildComposerCatalog>[0] = {},
  searchSessions?: (query: string) => Promise<SessionDirectoryEntry[]>,
) => {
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
  const sessionMentionScope = searchSessions
    ? { directory: { workspaceId: "ws-1", currentSessionId: null, context: null } }
    : null;
  const catalogOf = (next: typeof overrides): ComposerCatalog =>
    buildComposerCatalog({ sessionMentionScope, ...next });
  const harness = createHookHarness(
    ({ catalog, disabled }: { catalog: ComposerCatalog; disabled: boolean }) =>
      useComposerMenu(catalog, disabled),
    { catalog: catalogOf(overrides), disabled: false },
    {
      wrapper: ({ children }: PropsWithChildren): ReactElement => (
        <QueryProvider connection={connection}>{children}</QueryProvider>
      ),
    },
  );
  await harness.mount();
  const sync = (text: string) =>
    harness.run((menus) =>
      menus.sync(
        { segments: [createTextSegment(text, "text")], attachments: [] },
        { segmentId: "text", offset: text.length },
      ),
    );
  return {
    sync,
    run: harness.run,
    unmount: harness.unmount,
    menu: () => harness.getLatest().menu,
    controller: harness.getLatest,
    rows: () =>
      (harness.getLatest().menu?.items ?? []).map((item) => {
        if ("trigger" in item) return `/${item.trigger}`;
        if ("kind" in item && item.kind === "file") return item.result.name;
        if ("kind" in item && item.kind === "subagent") return `@${item.subagent.name}`;
        if ("kind" in item && item.kind === "session") return item.entry.displayName;
        return "name" in item ? `$${item.name}` : "";
      }),
    update: (next: typeof overrides, disabled = false) =>
      harness.update({ catalog: catalogOf(next), disabled }),
    wait: async (milliseconds: number) => {
      await harness.run(() => {
        jest.advanceTimersByTime(milliseconds);
      });
      await harness.run(async () => {
        // The session search settles in some microtasks and the batched updates of its cache.
        for (let step = 0; step < 5; step += 1) {
          await Promise.resolve();
          jest.advanceTimersByTime(0);
        }
      });
    },
  };
};

describe("useComposerMenu", () => {
  test("opens one menu for the trigger at the caret, and closes it without one", async () => {
    const menus = await mountMenu({
      slashCommands: COMMANDS,
      support: { supportsSkillReferences: true },
      skills: { skills: [skill("review"), skill("refactor")] },
    });
    await menus.sync("/comp");
    expect(menus.menu()).toMatchObject({ kind: "slash", activeIndex: 0 });
    expect(menus.rows()).toEqual(["/compact"]);
    await menus.sync("use $rev");
    expect(menus.menu()?.kind).toBe("skill");
    expect(menus.rows()).toEqual(["$review"]);
    await menus.sync("use $rev now");
    expect(menus.menu()).toBeNull();
    await menus.sync("text /comp");
    expect(menus.menu()).toBeNull();
    await menus.unmount();
  });

  test("closes when the text changes again before the menu renders", async () => {
    const menus = await mountMenu({ slashCommands: COMMANDS });
    const syncTo = (controller: ReturnType<typeof useComposerMenu>, text: string): void =>
      controller.sync(
        { segments: [createTextSegment(text, "text")], attachments: [] },
        { segmentId: "text", offset: text.length },
      );
    await menus.run((controller) => {
      syncTo(controller, "/comp");
      syncTo(controller, "/comp and more");
    });
    expect(menus.menu()).toBeNull();
    await menus.unmount();
  });

  test("moves the active row in a circle, and keeps it while the trigger text stays the same", async () => {
    const menus = await mountMenu({ slashCommands: COMMANDS });
    await menus.sync("/c");
    const move = (direction: 1 | -1) =>
      menus.run((state) => {
        expect(state.move(direction)).toBe(true);
      });
    await move(1);
    // A caret that comes back to the same text syncs the menu again.
    await menus.sync("/c");
    expect(menus.menu()?.activeIndex).toBe(1);
    expect(menus.controller().editFor(1)).toMatchObject({
      type: "insert_slash_command",
      command: { trigger: "continue" },
      rangeStart: 0,
      rangeEnd: 2,
    });
    await move(1);
    expect(menus.menu()?.activeIndex).toBe(0);
    await move(-1);
    expect(menus.menu()?.activeIndex).toBe(1);
    await menus.sync("/co");
    expect(menus.menu()?.activeIndex).toBe(0);
    await menus.unmount();
  });

  test("a menu that loses its support stays closed when the support returns", async () => {
    const menus = await mountMenu({ slashCommands: COMMANDS });
    await menus.sync("/comp");
    await menus.update({ slashCommands: { ...COMMANDS, supportsSlashCommands: false } });
    expect(menus.menu()).toBeNull();
    await menus.update({ slashCommands: COMMANDS });
    expect(menus.menu()).toBeNull();
    await menus.sync("/comp");
    await menus.update({ slashCommands: COMMANDS }, true);
    expect(menus.menu()).toBeNull();
    await menus.unmount();
  });

  test("reads a stale catalog again when a catalog menu opens, and not at each key", async () => {
    const refreshCatalogIfStale = mock(() => {});
    const menus = await mountMenu({ slashCommands: COMMANDS, refreshCatalogIfStale });
    expect(refreshCatalogIfStale).not.toHaveBeenCalled();
    await menus.sync("/");
    await menus.sync("/c");
    expect(refreshCatalogIfStale).toHaveBeenCalledTimes(1);
    await menus.unmount();
  });
});

describe("the @ menu", () => {
  test("keeps the files of the last query until the next search ends, and ignores a late answer", async () => {
    const searches = new Map<string, (files: AgentFileSearchResult[]) => void>();
    const searchFiles = mock(
      (query: string) =>
        new Promise<AgentFileSearchResult[]>((resolve) => searches.set(query, resolve)),
    );
    const menus = await mountMenu({ searchFiles });
    await menus.sync("@a");
    expect(menus.menu()?.status.isVisible).toBe(false);
    await menus.wait(SEARCH_DEBOUNCE_MS);
    await menus.run(() => searches.get("a")?.([file("alpha.ts")]));
    expect(menus.rows()).toEqual(["alpha.ts"]);

    await menus.sync("@ab");
    await menus.wait(SEARCH_DEBOUNCE_MS);
    expect(menus.rows()).toEqual(["alpha.ts"]);
    await menus.sync("@abc");
    await menus.wait(SEARCH_DEBOUNCE_MS);
    await menus.run(() => searches.get("abc")?.([file("abc.ts")]));
    await menus.run(() => searches.get("ab")?.([file("ab.ts")]));
    expect(menus.rows()).toEqual(["abc.ts"]);
    await menus.unmount();
  });

  test("tells a slow first search in its header, and a search without files as empty", async () => {
    const search = Promise.withResolvers<AgentFileSearchResult[]>();
    const menus = await mountMenu({ searchFiles: () => search.promise });
    await menus.sync("@slow");
    await menus.wait(LOADING_DELAY_MS - 1);
    expect(menus.menu()?.status).toMatchObject({ isVisible: false, loading: null });
    await menus.wait(1);
    expect(menus.menu()?.status).toMatchObject({ isVisible: true, loading: "Searching files" });
    await menus.run(() => search.resolve([]));
    expect(menus.menu()?.status).toMatchObject({
      isVisible: true,
      loading: null,
      empty: "No files found.",
    });
    await menus.unmount();
  });

  test("searches once after a pause in typing, with the newest search function", async () => {
    const first = mock(async () => [file("first.ts")]);
    const latest = mock(async (_query: string) => [file("latest.ts")]);
    const menus = await mountMenu({ searchFiles: first });
    await menus.sync("@a");
    await menus.wait(50);
    await menus.sync("@ab");
    await menus.update({ searchFiles: latest });
    await menus.wait(SEARCH_DEBOUNCE_MS);
    await menus.sync("@ab");
    await menus.wait(SEARCH_DEBOUNCE_MS);
    expect(first).not.toHaveBeenCalled();
    expect(latest.mock.calls).toEqual([["ab"]]);
    expect(menus.rows()).toEqual(["latest.ts"]);
    await menus.unmount();
  });

  test.each(["closes", "unmounts"])("starts no search after the menu %s", async (end) => {
    const searchFiles = mock(async () => [file("a.ts")]);
    const menus = await mountMenu({ searchFiles });
    await menus.sync("@a");
    if (end === "closes") await menus.run((state) => state.close());
    else await menus.unmount();
    jest.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    expect(searchFiles).not.toHaveBeenCalled();
    if (end === "closes") await menus.unmount();
  });

  test("lists subagents at once, also without a file search", async () => {
    const searchFiles = mock(async () => [file("review.ts")]);
    const menus = await mountMenu({ ...SUBAGENTS, searchFiles });
    await menus.sync("@rev");
    expect(menus.rows()).toEqual(["@reviewer"]);
    await menus.wait(SEARCH_DEBOUNCE_MS);
    expect(menus.rows()).toEqual(["@reviewer", "review.ts"]);
    await menus.unmount();

    searchFiles.mockClear();
    const withoutFiles = await mountMenu({
      ...SUBAGENTS,
      support: { supportsSubagentReferences: true, supportsFileSearch: false },
      searchFiles,
    });
    await withoutFiles.sync("@doc");
    await withoutFiles.wait(SEARCH_DEBOUNCE_MS);
    expect(withoutFiles.rows()).toEqual(["@docs"]);
    expect(searchFiles).not.toHaveBeenCalled();
    await withoutFiles.unmount();
  });

  test("offers sessions after one character, and a bare @ only where it has rows to show", async () => {
    const entry = sessionEntryFixture(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" },
      "Login decision",
    );
    const menus = await mountMenu({ support: { supportsFileSearch: false } }, async () => [entry]);
    await menus.sync("@");
    expect(menus.menu()).toBeNull();
    await menus.sync("@log");
    await menus.wait(SEARCH_DEBOUNCE_MS);
    expect(menus.rows()).toEqual(["Login decision"]);
    await menus.unmount();
  });

  test("shows a failed read next to the rows of the other reads", async () => {
    const retrySubagents = mock(() => {});
    const menus = await mountMenu(
      {
        support: { supportsSubagentReferences: true },
        subagents: { subagentsError: "Subagents unavailable.", retrySubagents },
        searchFiles: async () => [file("login.ts")],
      },
      async () => {
        throw new Error("Host offline.");
      },
    );
    await menus.sync("@lo");
    await menus.wait(SEARCH_DEBOUNCE_MS);
    expect(menus.rows()).toEqual(["login.ts"]);
    expect(menus.menu()?.status.errors).toEqual([
      { message: "Subagents unavailable.", retry: retrySubagents },
      { message: "Failed to search sessions. Host offline.", retry: null },
    ]);
    expect(menus.menu()?.status.empty).toBeNull();
    await menus.unmount();
  });
});
