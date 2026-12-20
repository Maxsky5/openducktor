import { describe, expect, mock, test } from "bun:test";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type { AgentFileSearchResult, AgentSubagentReference } from "@openducktor/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgentChatComposerReferenceMenu } from "./agent-chat-composer-reference-menu";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";

const RESULTS: AgentFileSearchResult[] = [
  {
    id: "composer",
    path: "src/agent-chat-composer.tsx",
    name: "agent-chat-composer.tsx",
    kind: "code",
  },
  {
    id: "styles",
    path: "src/styles.css",
    name: "styles.css",
    kind: "css",
  },
];

const SUBAGENTS: AgentSubagentReference[] = [
  {
    id: "reviewer",
    name: "reviewer",
    label: "Reviewer",
  },
];

const LISTBOX_ID = "reference-listbox";

const fileItems = (results: AgentFileSearchResult[]): ReferenceMenuItem[] =>
  results.map((result) => ({
    kind: "file",
    id: `file:${result.id}`,
    result,
  }));

const subagentItems = (subagents: AgentSubagentReference[]): ReferenceMenuItem[] =>
  subagents.map((subagent) => ({
    kind: "subagent",
    id: `subagent:${subagent.id}`,
    subagent,
  }));

describe("AgentChatComposerReferenceMenu", () => {
  test("only shows a qualified model notice after every reference source is empty", () => {
    const notice = "No models match this search.";
    const props = {
      listboxId: LISTBOX_ID,
      activeIndex: 0,
      fileSearchError: null,
      isFileSearchPending: false,
      isFileSearchLoading: false,
      filesOnly: false,
      subagentsError: null,
      isSubagentsLoading: false,
      onRetrySubagents: null,
      onSelectReference: () => {},
      modelResults: { items: [], isLoading: false, error: null, notice },
      sessionSearchError: null,
    };
    const view = render(<AgentChatComposerReferenceMenu {...props} items={fileItems(RESULTS)} />);
    expect(screen.queryByText(notice)).toBeNull();
    view.rerender(<AgentChatComposerReferenceMenu {...props} items={[]} isFileSearchPending />);
    expect(screen.queryByText(notice)).toBeNull();
    view.rerender(<AgentChatComposerReferenceMenu {...props} items={[]} />);
    expect(screen.getByRole("status").textContent).toContain(notice);
  });

  test("does not render an empty shell while file search is pending but hidden", () => {
    const rendered = render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={true}
        isFileSearchLoading={false}
        filesOnly={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    expect(rendered.container.firstChild).toBeNull();
  });

  test.each([true, false])(
    "keeps all search errors visible while file search is pending=%s",
    (pending) => {
      const retry = mock(() => {});
      render(
        <AgentChatComposerReferenceMenu
          listboxId={LISTBOX_ID}
          items={[]}
          activeIndex={0}
          fileSearchError={null}
          isFileSearchPending={pending}
          isFileSearchLoading={false}
          filesOnly={false}
          subagentsError={null}
          isSubagentsLoading={false}
          onRetrySubagents={null}
          onSelectReference={() => {}}
          modelResults={{
            items: [],
            isLoading: false,
            error: "Profile offline",
            notice: null,
            retry,
          }}
          sessionSearchError="Session search failed"
        />,
      );

      expect(screen.getAllByRole("alert").map((row) => row.textContent)).toEqual([
        "Session search failed",
        expect.stringContaining("Profile offline"),
      ]);
      const retryButton = screen.getByRole("button", { name: "Retry" });
      expect(fireEvent.pointerDown(retryButton, { cancelable: true })).toBe(false);
      fireEvent.click(retryButton);
      expect(retry).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("No references found.")).toBeNull();
    },
  );

  test("announces reference loading in the menu header while the listbox is busy", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={true}
        isFileSearchLoading={true}
        filesOnly={false}
        subagentsError={null}
        isSubagentsLoading={true}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    const loadingFeedback = screen.getAllByRole("status");
    expect(listbox.id).toBe(LISTBOX_ID);
    expect(listbox.getAttribute("aria-busy")).toBe("true");
    // The header names the first read that runs, so the rows below never move.
    expect(loadingFeedback.map((element) => element.textContent)).toEqual(["Loading subagents"]);
    expect(loadingFeedback.every((element) => !listbox.contains(element))).toBe(true);
  });

  test("does not render delayed file search loading when results are already visible", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={fileItems(RESULTS)}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={true}
        isFileSearchLoading={true}
        filesOnly={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    expect(screen.queryByText("Searching files")).toBeNull();
    expect(screen.getByRole("option", { name: /agent-chat-composer\.tsx/i })).toBeDefined();
  });

  test("does not render subagent loading when results are already visible", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={fileItems(RESULTS)}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={false}
        subagentsError={null}
        isSubagentsLoading={true}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    expect(screen.queryByText("Loading subagents")).toBeNull();
    expect(screen.getByRole("option", { name: /agent-chat-composer\.tsx/i })).toBeDefined();
  });

  test("uses the selected surface token for the active file row", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={fileItems(RESULTS)}
        activeIndex={1}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    const activeFile = screen.getByRole("option", { name: /styles\.css/i });
    const inactiveFile = screen.getByRole("option", { name: /agent-chat-composer\.tsx/i });

    expect(activeFile.className).toContain("bg-selected-surface");
    expect(activeFile.className).not.toContain("bg-primary/20");
    expect(activeFile.id).toBe(`${LISTBOX_ID}-option-1`);
    expect(activeFile.getAttribute("aria-selected")).toBe("true");
    expect(activeFile.getAttribute("tabindex")).toBe("-1");
    expect(inactiveFile.getAttribute("aria-selected")).toBe("false");
    expect(listbox.id).toBe(LISTBOX_ID);
    expect(listbox.getAttribute("aria-activedescendant")).toBeNull();
    expect(listbox.getAttribute("tabindex")).toBeNull();
  });

  test("selects subagent and file rows on pointer down", () => {
    const onSelectReference = mock(() => {});

    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[...subagentItems(SUBAGENTS), ...fileItems(RESULTS)]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={onSelectReference}
        sessionSearchError={null}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("option", { name: /@reviewer/i }));
    fireEvent.pointerDown(screen.getByRole("option", { name: /agent-chat-composer\.tsx/i }));

    expect(onSelectReference).toHaveBeenCalledWith(
      expect.objectContaining({ subagent: SUBAGENTS[0] }),
    );
    expect(onSelectReference).toHaveBeenCalledWith(expect.objectContaining({ result: RESULTS[0] }));
  });

  test("uses the selected surface token for the active subagent row", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[...subagentItems(SUBAGENTS), ...fileItems(RESULTS)]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    const activeSubagent = screen.getByRole("option", { name: /@reviewer/i });

    expect(activeSubagent.className).toContain("bg-selected-surface");
    expect(activeSubagent.querySelector(".lucide-bot")).toBeDefined();
    expect(activeSubagent.id).toBe(`${LISTBOX_ID}-option-0`);
    expect(activeSubagent.getAttribute("aria-selected")).toBe("true");
    expect(activeSubagent.getAttribute("tabindex")).toBe("-1");
    expect(listbox.getAttribute("aria-activedescendant")).toBeNull();
    expect(listbox.getAttribute("tabindex")).toBeNull();
  });

  test("announces visible reference errors outside the controlled listbox", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError="File search unavailable."
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={false}
        subagentsError="Subagents unavailable."
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    const errorFeedback = screen.getAllByRole("alert");
    expect(listbox.id).toBe(LISTBOX_ID);
    expect(listbox.getAttribute("aria-busy")).toBeNull();
    expect(errorFeedback.map((element) => element.textContent)).toEqual([
      "Subagents unavailable.",
      "File search unavailable.",
    ]);
    expect(errorFeedback.every((element) => !listbox.contains(element))).toBe(true);
  });

  test("retries a failed subagent read from the error row", () => {
    const onRetrySubagents = mock(() => {});
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={false}
        subagentsError="Subagents unavailable."
        isSubagentsLoading={false}
        onRetrySubagents={onRetrySubagents}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(onRetrySubagents).toHaveBeenCalledTimes(1);
  });

  test("mounts a controlled listbox for the visible empty state", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        filesOnly={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectReference={() => {}}
        sessionSearchError={null}
      />,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    const emptyFeedback = screen.getByRole("status");
    expect(listbox.id).toBe(LISTBOX_ID);
    expect(listbox.contains(emptyFeedback)).toBe(false);
    expect(emptyFeedback.textContent).toContain("No files found.");
    expect(emptyFeedback.textContent).toContain("Try a different name or clear your search.");
  });

  test("groups current-task sessions, other sessions, and subagents under section headers", () => {
    const currentTaskSession: SessionDirectoryEntry = {
      sessionId: "task:t-1:spec-2",
      link: "ws-1/task:t-1:spec-2",
      address: {
        workspaceId: "ws-1",
        kind: "task",
        taskId: "t-1",
        externalSessionId: "spec-2",
        role: "spec",
      },
      workspaceName: "fairnest",
      displayName: "Add Facebook login · Spec",
      kind: "task",
      taskId: "t-1",
      role: "spec",
      roleLabel: "Spec",
      roleSessionNumber: 2,
      inCurrentContext: true,
      runnerId: "local",
      runtimeKind: "opencode",
      externalSessionId: "spec-2",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-04-10T10:00:00.000Z",
      archived: false,
    };
    const otherTaskSession: SessionDirectoryEntry = {
      sessionId: "task:t-2:spec-1",
      link: "ws-1/task:t-2:spec-1",
      address: {
        workspaceId: "ws-1",
        kind: "task",
        taskId: "t-2",
        externalSessionId: "spec-1",
        role: "spec",
      },
      workspaceName: "fairnest",
      displayName: "Add GitHub login · Spec",
      kind: "task",
      taskId: "t-2",
      role: "spec",
      roleLabel: "Spec",
      roleSessionNumber: 1,
      runnerId: "local",
      runtimeKind: "opencode",
      externalSessionId: "spec-1",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-04-09T10:00:00.000Z",
      archived: false,
    };
    const onSelectReference = mock((_item: ReferenceMenuItem) => {});
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AgentChatComposerReferenceMenu
          listboxId={LISTBOX_ID}
          items={[
            {
              kind: "session",
              id: `session:${currentTaskSession.sessionId}`,
              entry: currentTaskSession,
            },
            {
              kind: "session",
              id: `session:${otherTaskSession.sessionId}`,
              entry: otherTaskSession,
            },
            ...subagentItems(SUBAGENTS),
          ]}
          activeIndex={0}
          fileSearchError={null}
          isFileSearchPending={false}
          isFileSearchLoading={false}
          filesOnly={false}
          subagentsError={null}
          isSubagentsLoading={false}
          onRetrySubagents={null}
          onSelectReference={onSelectReference}
          sessionSearchError={null}
        />
      </QueryClientProvider>,
    );

    const listbox = screen.getByRole("listbox", { name: "References" });
    expect(listbox.textContent).toContain("This task");
    expect(listbox.textContent).toContain("Other matches");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]?.textContent).toContain("Spec #2");
    expect(options[0]?.textContent).not.toContain("Add Facebook login");
    expect(options[0]?.textContent).not.toContain("This task");

    expect(options[1]?.textContent).toContain("Add GitHub login");
    expect(options[1]?.textContent).toContain("Spec · fairnest");
    expect(options[1]?.textContent).not.toContain("Task session");

    fireEvent.pointerDown(options[0]!);
    expect(onSelectReference).toHaveBeenCalledWith({
      kind: "session",
      id: `session:${currentTaskSession.sessionId}`,
      entry: currentTaskSession,
    });
  });

  test("renders side chats with a clean monochrome chat icon instead of a runtime badge", () => {
    const sideChatSession: SessionDirectoryEntry = {
      sessionId: "task:t-1:side-1",
      link: "ws-1/task:t-1:side-1",
      address: {
        workspaceId: "ws-1",
        kind: "task",
        taskId: "t-1",
        externalSessionId: "side-1",
        role: "planner",
      },
      sideChat: {
        id: "side-1",
        parent: {
          workspaceId: "ws-1",
          kind: "task",
          taskId: "t-1",
          externalSessionId: "plan-1",
          role: "planner",
        },
        parentTitle: "Add Facebook login · Planner",
        parentShortTitle: "Planner #1",
      },
      workspaceName: "fairnest",
      displayName: "Casual friendly greeting chat",
      kind: "task",
      taskId: "t-1",
      role: "planner",
      inCurrentContext: true,
      runnerId: "local",
      runtimeKind: "opencode",
      externalSessionId: "side-1",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-04-10T10:00:00.000Z",
      archived: false,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <AgentChatComposerReferenceMenu
          listboxId={LISTBOX_ID}
          items={[
            {
              kind: "session",
              id: `session:${sideChatSession.sessionId}`,
              entry: sideChatSession,
            },
          ]}
          activeIndex={0}
          fileSearchError={null}
          isFileSearchPending={false}
          isFileSearchLoading={false}
          filesOnly={false}
          subagentsError={null}
          isSubagentsLoading={false}
          onRetrySubagents={null}
          onSelectReference={() => {}}
          sessionSearchError={null}
        />
      </QueryClientProvider>,
    );

    const option = screen.getByRole("option");
    expect(option.textContent).toContain("Casual friendly greeting chat");
    expect(option.textContent).toContain("Side chat of Planner #1");
    expect(option.querySelector('[role="img"]')).toBeNull();
    expect(option.querySelector(".lucide-messages-square")).not.toBeNull();
  });
});
