import { describe, expect, mock, test } from "bun:test";
import type { AgentFileSearchResult, AgentSubagentReference } from "@openducktor/core";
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
  test("does not render an empty shell while file search is pending but hidden", () => {
    const rendered = render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={true}
        isFileSearchLoading={false}
        supportsSubagentReferences={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
        sessionSearchError={null}
      />,
    );

    expect(rendered.container.firstChild).toBeNull();
  });

  test("announces reference loading in the menu header while the listbox is busy", () => {
    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={true}
        isFileSearchLoading={true}
        supportsSubagentReferences={true}
        subagentsError={null}
        isSubagentsLoading={true}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={true}
        subagentsError={null}
        isSubagentsLoading={true}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
    const onSelectFile = mock(() => {});
    const onSelectSubagent = mock(() => {});

    render(
      <AgentChatComposerReferenceMenu
        listboxId={LISTBOX_ID}
        items={[...subagentItems(SUBAGENTS), ...fileItems(RESULTS)]}
        activeIndex={0}
        fileSearchError={null}
        isFileSearchPending={false}
        isFileSearchLoading={false}
        supportsSubagentReferences={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onRetrySubagents={null}
        onSelectFile={onSelectFile}
        onSelectSubagent={onSelectSubagent}
        onSelectSession={() => {}}
        sessionSearchError={null}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("option", { name: /@reviewer/i }));
    fireEvent.pointerDown(screen.getByRole("option", { name: /agent-chat-composer\.tsx/i }));

    expect(onSelectSubagent).toHaveBeenCalledWith(SUBAGENTS[0]);
    expect(onSelectFile).toHaveBeenCalledWith(RESULTS[0]);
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
        supportsSubagentReferences={true}
        subagentsError={null}
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={true}
        subagentsError="Subagents unavailable."
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={true}
        subagentsError="Subagents unavailable."
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={onRetrySubagents}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
        supportsSubagentReferences={false}
        subagentsError={null}
        isSubagentsLoading={false}
        onSelectFile={() => {}}
        onRetrySubagents={null}
        onSelectSubagent={() => {}}
        onSelectSession={() => {}}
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
});
