import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  GITHUB_PROVIDER_DESCRIPTOR,
  type IssueItemsImportInput,
  type IssueItemsImportResult,
  type IssueItemsListInput,
  type IssueItemsListResult,
  type RepositoryGitProviderContext,
  type SourceIssue,
} from "@openducktor/contracts";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { toast } from "sonner";
import { SettingsModalProvider } from "@/components/features/settings/settings-modal";
import type { HostClient } from "@openducktor/host-client";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "@openducktor/frontend-core/test-support/testing-library-fake-timers";
import {
  invalidateRepoIssueItemsQueries,
  issueItemsQueryKeys,
} from "@openducktor/frontend-core/queries/issue-items";
import { IssueImportDialog } from "./issue-import-dialog";
import { useIssueSelectionState } from "@openducktor/frontend-core/tasks/issue-import/issue-import-state";

setupTestingLibraryFakeTimers();

const provider = {
  descriptor: GITHUB_PROVIDER_DESCRIPTOR,
  config: {
    id: "github",
    enabled: true,
    autoDetected: false,
    repository: { host: "github.com", owner: "example", name: "repo" },
  },
  health: {
    providerId: "github",
    enabled: true,
    available: true,
    executablePath: "gh",
    version: "2.0",
    authenticated: true,
    account: "octocat",
    repositoryMappingValid: true,
  },
} satisfies NonNullable<RepositoryGitProviderContext>;

const azureProvider = {
  descriptor: AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  config: {
    id: "azure_devops",
    enabled: true,
    autoDetected: false,
    repository: {
      providerId: "azure_devops",
      deployment: "services",
      serviceUrl: "https://dev.azure.com",
      organization: "example",
      project: "app",
      name: "repo",
    },
    settings: { areaPath: "app\\Team A" },
  },
  health: { ...provider.health, providerId: "azure_devops" },
} satisfies NonNullable<RepositoryGitProviderContext>;

const issue = (id: string): SourceIssue => ({
  providerId: "github",
  scope: "github.com/example/repo",
  sourceId: id,
  number: id,
  url: `https://github.com/example/repo/issues/${id}`,
  title: `Issue ${id}`,
  description: `Body ${id}`,
  creator: "octocat",
  updatedAt: "2026-09-23T00:00:00Z",
  tags: ["triage"],
  revision: "1",
});

const reviewCard = (title: string) => screen.getByRole("region", { name: `Review ${title}` });

const chooseIssueType = (title: string, type: "Task" | "Feature" | "Bug"): void => {
  fireEvent.click(within(reviewCard(title)).getByRole("button", { name: "Issue type" }));
  fireEvent.click(screen.getByRole("option", { name: new RegExp(`^${type}`) }));
};

const addReviewLabel = (title: string, label: string): void => {
  const input = within(reviewCard(title)).getByRole("textbox");
  fireEvent.change(input, { target: { value: label } });
  fireEvent.keyDown(input, { key: "Enter" });
};

const replaceReviewLabel = (title: string, oldLabel: string, newLabel: string): void => {
  fireEvent.click(
    within(reviewCard(title)).getByRole("button", { name: `Remove label ${oldLabel}` }),
  );
  addReviewLabel(title, newLabel);
};

// Host commands for connections that the current test creates. Each test starts with none.
let host: Partial<HostClient> = {};
const connectHost = (): ClientConnection => createTestClientConnection({ client: host });

const issuePage = (
  items: SourceIssue[],
  overrides: Partial<IssueItemsListResult> = {},
): IssueItemsListResult => ({
  items,
  nextCursor: undefined,
  searchSupported: true,
  incompleteResults: false,
  ...overrides,
});

/** Takes the connection as an argument, so a rerender keeps it. */
const importDialog = (
  connection: ClientConnection,
  {
    key,
    open = true,
    ...props
  }: Partial<ComponentProps<typeof IssueImportDialog>> & { key?: string; open?: boolean } = {},
) => (
  <ClientConnectionProvider connection={connection}>
    <SettingsModalProvider>
      {open ? (
        <IssueImportDialog
          key={key}
          workspaceId="workspace-1"
          onOpenChange={() => {}}
          provider={provider}
          {...props}
        />
      ) : null}
    </SettingsModalProvider>
  </ClientConnectionProvider>
);

afterEach(() => {
  host = {};
});

describe("Issue import dialog", () => {
  test("allows issue import when only the Git remote mapping is invalid", async () => {
    const list = mock(async () => issuePage([issue("1")]));
    host.issueItemsList = list;
    render(
      importDialog(connectHost(), {
        provider: {
          ...provider,
          health: {
            ...provider.health,
            available: false,
            repositoryMappingValid: false,
            reason: "The Git remote does not match this repository.",
          },
        },
      }),
    );

    expect(await screen.findByRole("checkbox", { name: "Select Issue 1" })).toBeDefined();
    expect(list).toHaveBeenCalledTimes(1);
  });

  test("keeps selection and review together across batched toggles", () => {
    const { result } = renderHook(() => useIssueSelectionState());

    act(() => {
      result.current.toggleItem(issue("1"));
      result.current.toggleItem(issue("1"));
    });

    expect(result.current.selected.size).toBe(0);
    expect(result.current.reviews.size).toBe(0);
  });

  test("closes after every selected issue is created and reports the count", async () => {
    host.issueItemsList = async () => issuePage([issue("1"), issue("2")]);
    host.issueItemsImport = async () => ({
      results: [
        { sourceId: "1", outcome: "created", taskId: "TASK-1" },
        { sourceId: "2", outcome: "created", taskId: "TASK-2" },
      ],
    });
    const onOpenChange = mock((_open: boolean) => {});
    const success = spyOn(toast, "success").mockImplementation(() => "toast-id");
    try {
      render(importDialog(connectHost(), { onOpenChange }));
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Issue 2" }));
      fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
      fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(success).toHaveBeenCalledWith("2 tasks created");
    } finally {
      success.mockRestore();
    }
  });

  test("skips an issue linked after selection and closes when the other import succeeds", async () => {
    let linked = false;
    host.issueItemsList = async () =>
      issuePage([linked ? { ...issue("1"), linkedTaskId: "TASK-OLD" } : issue("1"), issue("2")]);
    const importItems = mock(async (_input: IssueItemsImportInput) => ({
      results: [{ sourceId: "2", outcome: "created" as const, taskId: "TASK-2" }],
    }));
    host.issueItemsImport = importItems;
    const onOpenChange = mock((_open: boolean) => {});
    const success = spyOn(toast, "success").mockImplementation(() => "toast-id");
    const connection = connectHost();
    const queryClient = connection.queryClient;
    try {
      render(importDialog(connection, { onOpenChange }));
      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Issue 2" }));
      linked = true;
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: issueItemsQueryKeys.repo(workspaceRefFixture()),
        });
      });
      fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
      fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(
        importItems.mock.calls[0]?.[0].items.map((item: { sourceId: string }) => item.sourceId),
      ).toEqual(["2"]);
      expect(success).toHaveBeenCalledWith("1 task created");
    } finally {
      success.mockRestore();
    }
  });

  test("loads a private GitHub image through the host in review", async () => {
    const url = "https://github.com/user-attachments/assets/cda6c6b0-48b1-4d49-b8f2-78a1bd758be9";
    host.issueItemsList = async () =>
      issuePage([{ ...issue("132"), description: `![Screenshot](${url})` }]);
    const imageGet = mock(async () => ({
      mediaType: "image/png" as const,
      bytesBase64: "aGVsbG8=",
    }));
    host.issueImageGet = imageGet;
    render(importDialog(connectHost()));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 132" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    const description = within(reviewCard("Issue 132")).getByRole("button", {
      name: "Description",
    });
    expect(description.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("img", { name: "Screenshot" })).toBeNull();
    fireEvent.click(description);
    expect(description.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "Screenshot" }).getAttribute("src")).toBe(
        "data:image/png;base64,aGVsbG8=",
      ),
    );
    expect(imageGet).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      sourceId: "132",
      url,
    });
    fireEvent.click(description);
    expect(screen.queryByRole("img", { name: "Screenshot" })).toBeNull();
  });

  test("lists browse-only provider issues without search controls", async () => {
    const list = mock(async (_input: IssueItemsListInput) =>
      issuePage([issue("1")], { searchSupported: false }),
    );
    host.issueItemsList = list;
    const browseProvider = {
      ...provider,
      descriptor: {
        ...provider.descriptor,
        capabilities: { ...provider.descriptor.capabilities, issueAccess: "browse" as const },
      },
    };
    render(importDialog(connectHost(), { provider: browseProvider }));

    expect(await screen.findByRole("checkbox", { name: "Select Issue 1" })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "Search issues" })).toBeNull();
    expect(list.mock.calls[0]?.[0].search).toBe("");
  });

  test("selects an issue when its title is clicked", async () => {
    host.issueItemsList = async () => issuePage([issue("1")]);
    render(importDialog(connectHost()));

    const checkbox = await screen.findByRole("checkbox", { name: "Select Issue 1" });
    fireEvent.click(screen.getByText("Issue 1"));
    expect(checkbox.getAttribute("data-state")).toBe("checked");
    expect(screen.getByText("Selected (1)")).toBeDefined();
  });

  test("keeps search and results in one panel and marks linked issues as unavailable", async () => {
    host.issueItemsList = async () =>
      issuePage([{ ...issue("132"), linkedTaskId: "TASK-132" }, issue("131")]);
    render(importDialog(connectHost()));

    const linkedCheckbox = await screen.findByRole<HTMLButtonElement>("checkbox", {
      name: "Select Issue 132",
    });
    const panel = screen.getByRole("list", { name: "Open source items" }).parentElement;
    expect(panel?.contains(screen.getByRole("textbox", { name: "Search issues" }))).toBe(true);
    expect(linkedCheckbox.disabled).toBe(true);
    expect(within(linkedCheckbox.closest("li")!).getByText("Linked")).toBeTruthy();
    expect(screen.queryByText("Already linked to Task TASK-132")).toBeNull();
    fireEvent.click(within(linkedCheckbox.closest("li")!).getByText("Issue 132"));
    expect(linkedCheckbox.getAttribute("data-state")).toBe("unchecked");
    expect(screen.getByRole("button", { name: "Review tasks" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  test("shows a readable Markdown description during review", async () => {
    host.issueItemsList = async () =>
      issuePage([
        {
          ...issue("1"),
          description:
            "**Details**\n\n[View image](https://github.com/user-attachments/assets/abc)",
        },
      ]);
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    fireEvent.click(within(reviewCard("Issue 1")).getByRole("button", { name: "Description" }));
    expect(within(reviewCard("Issue 1")).getByText("Details").tagName).toBe("STRONG");
    expect(within(reviewCard("Issue 1")).getByRole("link", { name: "View image" })).toBeDefined();
  });

  for (const scenario of [
    {
      name: "repository",
      original: provider,
      changed: {
        ...provider,
        config: {
          ...provider.config,
          repository: { ...provider.config.repository, name: "other-repo" },
        },
      },
    },
    {
      name: "Azure area path",
      original: azureProvider,
      changed: {
        ...azureProvider,
        config: { ...azureProvider.config, settings: { areaPath: "app\\Team B" } },
      },
    },
  ]) {
    test(`loads the new issue list when the configured ${scenario.name} changes`, async () => {
      const list = mock(async () => issuePage([issue(list.mock.calls.length === 1 ? "1" : "2")]));
      host.issueItemsList = list;
      const connection = connectHost();
      const renderDialog = (current: NonNullable<RepositoryGitProviderContext>) =>
        importDialog(connection, { key: JSON.stringify(current.config), provider: current });
      const view = render(renderDialog(scenario.original));
      expect(await screen.findByRole("checkbox", { name: "Select Issue 1" })).toBeDefined();

      view.rerender(renderDialog(scenario.changed));
      expect(await screen.findByRole("checkbox", { name: "Select Issue 2" })).toBeDefined();
      expect(screen.queryByRole("checkbox", { name: "Select Issue 1" })).toBeNull();
      expect(list).toHaveBeenCalledTimes(2);
    });
  }

  test("keeps comma-bearing source labels intact while editing labels", async () => {
    host.issueItemsList = async () => issuePage([{ ...issue("1"), tags: ["ui,ux", "backend"] }]);
    const importItems = mock(async (_input: IssueItemsImportInput) => ({
      results: [{ sourceId: "1", outcome: "created" as const, taskId: "TASK-1" }],
    }));
    host.issueItemsImport = importItems;
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    expect(within(reviewCard("Issue 1")).getByText("ui,ux")).toBeDefined();
    replaceReviewLabel("Issue 1", "backend", "api");
    const labelInput = within(reviewCard("Issue 1")).getByRole("textbox");
    fireEvent.change(labelInput, { target: { value: "docs" } });
    fireEvent.keyDown(labelInput, { key: "," });
    expect(within(reviewCard("Issue 1")).queryByText("docs")).toBeNull();
    addReviewLabel("Issue 1", "docs,ux");
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Created Task TASK-1");
    expect(importItems.mock.calls[0]?.[0].items[0]?.labels).toEqual(["ui,ux", "api", "docs,ux"]);
  });

  test("shows only success after the new Task appears in refreshed issue results", async () => {
    const list = mock(async () => {
      const item = issue("1");
      if (list.mock.calls.length > 1) item.linkedTaskId = "TASK-1";
      return issuePage([item]);
    });
    const importItems = mock(async (_input: IssueItemsImportInput) => ({
      results: [{ sourceId: "1", outcome: "created" as const, taskId: "TASK-1" }],
    }));
    host.issueItemsList = list;
    host.issueItemsImport = importItems;
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(within(reviewCard("Issue 1")).getByText("Created Task TASK-1")).toBeDefined();
    expect(within(reviewCard("Issue 1")).getAllByRole("status")).toHaveLength(1);
    expect(screen.queryByText("Already linked to Task TASK-1")).toBeNull();
    expect(importItems).toHaveBeenCalledTimes(1);
  });

  test("keeps each review edit after returning to selection", async () => {
    host.issueItemsList = async () => issuePage([issue("1"), issue("2")]);
    const importItems = mock(async (_input: IssueItemsImportInput) => ({ results: [] }));
    host.issueItemsImport = importItems;
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Issue 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    chooseIssueType("Issue 1", "Bug");
    replaceReviewLabel("Issue 1", "triage", "frontend");
    fireEvent.click(within(reviewCard("Issue 2")).getByRole("button", { name: "Priority" }));
    fireEvent.click(screen.getByRole("option", { name: /P1 · High/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));

    expect(
      within(reviewCard("Issue 1")).getByRole("button", { name: "Issue type" }).textContent,
    ).toContain("Bug");
    expect(within(reviewCard("Issue 1")).getByText("frontend")).toBeDefined();
    expect(
      within(reviewCard("Issue 2")).getByRole("button", { name: "Issue type" }).textContent,
    ).toContain("Task");
    expect(within(reviewCard("Issue 2")).getByText("triage")).toBeDefined();
    expect(
      within(reviewCard("Issue 2")).getByRole("button", { name: "Priority" }).textContent,
    ).toContain("P1");
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await waitFor(() => expect(importItems).toHaveBeenCalledTimes(1));
    expect(importItems.mock.calls[0]?.[0].items).toMatchObject([
      { sourceId: "1", issueType: "bug", labels: ["frontend"] },
      { sourceId: "2", issueType: "task", priority: 1, labels: ["triage"] },
    ]);
  });

  for (const removal of ["checkbox", "selected chip"] as const) {
    test(`starts a new review after removal by ${removal}`, async () => {
      host.issueItemsList = async () => issuePage([issue("1")]);
      render(importDialog(connectHost()));

      fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
      fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
      chooseIssueType("Issue 1", "Bug");
      replaceReviewLabel("Issue 1", "triage", "reviewed");
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      fireEvent.click(
        removal === "checkbox"
          ? screen.getByRole("checkbox", { name: "Select Issue 1" })
          : screen.getByRole("button", { name: "Remove Issue 1" }),
      );
      fireEvent.click(screen.getByRole("checkbox", { name: "Select Issue 1" }));
      fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));

      expect(
        within(reviewCard("Issue 1")).getByRole("button", { name: "Issue type" }).textContent,
      ).toContain("Task");
      expect(within(reviewCard("Issue 1")).getByText("triage")).toBeDefined();
    });
  }

  test("starts with a fresh selection when reopened", async () => {
    host.issueItemsList = async () => issuePage([issue("1")]);
    const connection = connectHost();
    const renderDialog = (open: boolean) => importDialog(connection, { open });
    const view = render(renderDialog(true));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    chooseIssueType("Issue 1", "Bug");

    view.rerender(renderDialog(false));
    view.rerender(renderDialog(true));

    expect(
      (await screen.findByRole("checkbox", { name: "Select Issue 1" })).getAttribute("data-state"),
    ).toBe("unchecked");
    expect(screen.queryByText("Selected (1)")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Search issues" })).toHaveProperty("value", "");
  });

  test("clears a failed import outcome when its item is removed and selected again", async () => {
    host.issueItemsList = async () => issuePage([issue("1")]);
    const importItems = mock(
      async (_input: IssueItemsImportInput): Promise<IssueItemsImportResult> => ({
        results:
          importItems.mock.calls.length === 1
            ? [{ sourceId: "1", outcome: "failed", reason: "Provider request failed. Retry." }]
            : [{ sourceId: "1", outcome: "created", taskId: "TASK-1" }],
      }),
    );
    host.issueItemsImport = importItems;
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    chooseIssueType("Issue 1", "Bug");
    replaceReviewLabel("Issue 1", "triage", "reviewed");
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Provider request failed. Retry.");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));

    expect(screen.queryByText("Provider request failed. Retry.")).toBeNull();
    expect(
      within(reviewCard("Issue 1")).getByRole("button", { name: "Issue type" }).textContent,
    ).toContain("Task");
    expect(within(reviewCard("Issue 1")).getByText("triage")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Created Task TASK-1");
    expect(importItems.mock.calls[1]?.[0].items).toMatchObject([
      { sourceId: "1", issueType: "task", priority: 2, labels: ["triage"] },
    ]);
  });

  test("keeps a review item in place while its import is pending", async () => {
    host.issueItemsList = async () => issuePage([issue("1")]);
    let finishImport!: (result: IssueItemsImportResult) => void;
    host.issueItemsImport = () =>
      new Promise<IssueItemsImportResult>((resolve) => {
        finishImport = resolve;
      });
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByRole("button", { name: "Importing…" });
    expect(screen.getByRole("button", { name: "Remove" }).hasAttribute("disabled")).toBe(true);

    finishImport({ results: [] });
    await screen.findByRole("button", { name: "Import selected" });
  });

  test("keeps selections when paging through source items", async () => {
    host.issueItemsList = async (input: IssueItemsListInput) =>
      issuePage([issue(input.cursor ? "2" : "1")], {
        nextCursor: input.cursor ? undefined : "page-2",
      });
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 2" }));
    expect(screen.getByText("Selected (2)")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    expect(within(reviewCard("Issue 1")).getByText("triage")).toBeDefined();
    expect(within(reviewCard("Issue 2")).getByText("triage")).toBeDefined();
  });

  test("keeps selections across searches and retries only failed items", async () => {
    const list = mock(async (input: IssueItemsListInput) =>
      issuePage(input.search ? [issue("2")] : [issue("1")]),
    );
    const outcomes: IssueItemsImportResult[] = [
      {
        results: [
          { sourceId: "1", outcome: "created", taskId: "TASK-1" },
          { sourceId: "2", outcome: "failed", reason: "Provider request failed. Retry." },
        ],
      },
      { results: [{ sourceId: "2", outcome: "created", taskId: "TASK-2" }] },
    ];
    const onOpenChange = mock((_open: boolean) => {});
    const importItems = mock(async (_input: IssueItemsImportInput) => outcomes.shift()!);
    host.issueItemsList = list;
    host.issueItemsImport = importItems;

    render(importDialog(connectHost(), { onOpenChange }));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search issues" }), {
      target: { value: "second" },
    });
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 2" }));
    expect(screen.getByText("Selected (2)")).toBeDefined();
    expect(screen.queryByText("2 selected")).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      (await screen.findByRole("checkbox", { name: "Select Issue 1" })).getAttribute("data-state"),
    ).toBe("checked");
    expect(screen.getByText("Selected (2)")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    chooseIssueType("Issue 1", "Bug");
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Created Task TASK-1");
    expect(screen.getByText("Provider request failed. Retry.")).toBeDefined();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(importItems.mock.calls[0]?.[0].items.map((item) => item.sourceId)).toEqual(["1", "2"]);

    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Created Task TASK-2");
    expect(importItems.mock.calls[1]?.[0].items.map((item) => item.sourceId)).toEqual(["2"]);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(list.mock.calls.some(([input]) => input.search === "second")).toBe(true);
  });

  test("refreshes a changed item outside the current search before retry", async () => {
    host.issueItemsList = async (input: IssueItemsListInput) =>
      issuePage([issue(input.search ? "2" : "1")]);
    const get = mock(async () => ({
      ...issue("1"),
      revision: "2",
      title: "Updated issue",
      description: "New body",
    }));
    const importItems = mock(
      async (_input: IssueItemsImportInput): Promise<IssueItemsImportResult> => ({
        results:
          importItems.mock.calls.length === 1
            ? [
                {
                  sourceId: "1",
                  outcome: "failed",
                  reason: "The source item changed since review. Refresh it.",
                },
              ]
            : [{ sourceId: "1", outcome: "created", taskId: "TASK-1" }],
      }),
    );
    host.issueItemGet = get;
    host.issueItemsImport = importItems;
    render(importDialog(connectHost()));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Search issues" }), {
      target: { value: "other" },
    });
    await screen.findByRole("checkbox", { name: "Select Issue 2" });
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    chooseIssueType("Issue 1", "Bug");
    replaceReviewLabel("Issue 1", "triage", "reviewed");
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("The source item changed since review. Refresh it.");
    fireEvent.click(screen.getByRole("button", { name: "Refresh item" }));
    fireEvent.click(
      within(await screen.findByRole("region", { name: "Review Updated issue" })).getByRole(
        "button",
        { name: "Description" },
      ),
    );
    expect(within(reviewCard("Updated issue")).getByText("New body")).toBeDefined();
    expect(screen.getByText("#1 Updated issue")).toBeDefined();
    expect(
      within(reviewCard("Updated issue")).getByRole("button", { name: "Issue type" }).textContent,
    ).toContain("Bug");
    expect(within(reviewCard("Updated issue")).getByText("reviewed")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Created Task TASK-1");
    expect(get).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      sourceId: "1",
    });
    expect(importItems.mock.calls[1]?.[0].items).toMatchObject([
      { sourceId: "1", revision: "2", issueType: "bug", labels: ["reviewed"] },
    ]);
  });

  test("keeps a closed item failure after refresh rejects it", async () => {
    host.issueItemsList = async () => issuePage([issue("1")]);
    host.issueItemsImport = async () => ({
      results: [{ sourceId: "1", outcome: "failed", reason: "Changed since review." }],
    });
    host.issueItemGet = async () => {
      throw new Error("Issue 1 is closed. Remove it from the selection.");
    };
    render(importDialog(connectHost()));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Review tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Import selected" }));
    await screen.findByText("Changed since review.");
    fireEvent.click(screen.getByRole("button", { name: "Refresh item" }));
    await screen.findByText("Issue 1 is closed. Remove it from the selection.");
    expect(screen.getByText("#1 Issue 1")).toBeDefined();
  });

  test("stops a selected item from import when a fresh list reports its Task link", async () => {
    let linked = false;
    host.issueItemsList = async () => {
      const source = issue("1");
      if (linked) source.linkedTaskId = "TASK-1";
      return issuePage([source]);
    };
    const connection = connectHost();
    const queryClient = connection.queryClient;
    render(importDialog(connection));

    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Issue 1" }));
    linked = true;
    await queryClient.invalidateQueries({
      queryKey: issueItemsQueryKeys.repo(workspaceRefFixture()),
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Review tasks" }).hasAttribute("disabled")).toBe(
        true,
      ),
    );
    expect(screen.getByTitle("Linked to Task TASK-1")).toBeDefined();
  });

  test("refreshes an Azure work item after its deleted Task link is invalidated", async () => {
    let linked = true;
    const list = mock(async () =>
      issuePage([
        {
          ...issue("1"),
          providerId: "azure_devops" as const,
          linkedTaskId: linked ? "TASK-1" : undefined,
        },
      ]),
    );
    host.issueItemsList = list;
    const connection = connectHost();
    const queryClient = connection.queryClient;
    const dialog = (open: boolean) => importDialog(connection, { provider: azureProvider, open });
    const view = render(dialog(true));
    await screen.findByTitle("Linked to Task TASK-1");
    view.rerender(dialog(false));

    linked = false;
    await invalidateRepoIssueItemsQueries(queryClient, workspaceRefFixture());
    view.rerender(dialog(true));

    const checkbox = await screen.findByRole("checkbox", { name: "Select Issue 1" });
    await waitFor(() => expect(checkbox.hasAttribute("disabled")).toBe(false));
    expect(screen.queryByTitle("Linked to Task TASK-1")).toBeNull();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
