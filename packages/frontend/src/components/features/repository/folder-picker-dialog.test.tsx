import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import type { DirectoryListing, FilesystemListDirectoryInput } from "@openducktor/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { z } from "zod";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";

const actualScrollAreaModule = await import("@/components/ui/scroll-area");
let scrollAreaSpy: { mockRestore(): void };

const createListing = (overrides: Partial<DirectoryListing> = {}): DirectoryListing => ({
  currentPath: "/Users/dev",
  currentPathIsGitRepo: false,
  parentPath: "/Users",
  homePath: "/Users/dev",
  entries: [],
  ...overrides,
});

type ListDirectoryInput = string | FilesystemListDirectoryInput | undefined;
const pathFromInput = (input: ListDirectoryInput): string | undefined => {
  const stringInput = z.string().safeParse(input);
  if (stringInput.success) {
    return stringInput.data;
  }
  const objectInput = z.object({ path: z.string().optional() }).safeParse(input);
  return objectInput.success ? objectInput.data.path : undefined;
};
const filesystemListDirectoryMock = mock(
  async (_input?: ListDirectoryInput): Promise<DirectoryListing> => createListing(),
);
const createFolderPickerConnection = () =>
  createTestClientConnection({ client: { filesystemListDirectory: filesystemListDirectoryMock } });

// TanStack Query sends query updates on the next task.
const flushQueryResult = async (result: Promise<unknown>): Promise<void> => {
  await act(async () => {
    await result;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe("FolderPickerDialog", () => {
  let FolderPickerDialog: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: string;
    confirmLabel: string;
    initialPath?: string;
    requireGitRepo?: boolean;
    selectionMode?: "directory" | "file";
    onConfirm: (path: string) => Promise<void>;
  }) => ReactNode;

  beforeEach(async () => {
    filesystemListDirectoryMock.mockReset();
    filesystemListDirectoryMock.mockImplementation(async (_input?: ListDirectoryInput) =>
      createListing(),
    );

    scrollAreaSpy = spyOn(actualScrollAreaModule, "ScrollArea").mockImplementation(
      ({ children, ...props }: Parameters<typeof actualScrollAreaModule.ScrollArea>[0]) =>
        createElement("div", { ...props, "data-slot": "scroll-area" }, children ?? null),
    );

    ({ FolderPickerDialog } = await import("./folder-picker-dialog"));
  });

  afterEach(() => {
    scrollAreaSpy.mockRestore();
  });

  /** A first listing that is ready when the dialog opens shows without the minimum loader. */
  const loadedConnection = async (initialPath?: string, includeFiles = false) => {
    const connection = createFolderPickerConnection();
    // The picker reads the embedded runner first, so a ready listing shows at once.
    await connection.queryClient.fetchQuery(runnersListQueryOptions());
    await connection.queryClient.fetchQuery(
      directoryListingQueryOptions(TEST_RUNNER_ID, initialPath, includeFiles),
    );
    return connection;
  };

  const renderDialog = async (
    props?: Partial<{
      onConfirm: (path: string) => Promise<void>;
      initialPath: string;
      selectionMode: "directory" | "file";
    }>,
  ) => {
    const dialogProps: Parameters<typeof FolderPickerDialog>[0] = {
      open: true,
      onOpenChange: () => {},
      title: "Pick a folder",
      description: "Browse the filesystem",
      confirmLabel: "Select Folder",
      onConfirm: props?.onConfirm ?? (async () => {}),
      selectionMode: props?.selectionMode ?? "directory",
    };
    if (props?.initialPath) {
      dialogProps.initialPath = props.initialPath;
    }
    const connection = await loadedConnection(
      props?.initialPath,
      dialogProps.selectionMode === "file",
    );
    return render(
      <QueryProvider connection={connection}>
        <FolderPickerDialog {...dialogProps} />
      </QueryProvider>,
    );
  };

  test("fills the available height to keep directory navigation stable", async () => {
    const rendered = await renderDialog();

    try {
      const dialog = screen.getByRole("dialog");
      expect(dialog.classList.contains("h-[calc(100dvh-2rem)]")).toBe(true);

      const body = dialog.querySelector('[data-slot="folder-picker-dialog-body"]');
      expect(body?.classList.contains("overflow-y-auto")).toBe(true);
      expect(body?.classList.contains("overflow-hidden")).toBe(false);

      const tree = dialog.querySelector('[data-slot="folder-picker-directory-tree"]');
      expect(tree?.classList.contains("min-h-0")).toBe(true);
      expect(tree?.classList.contains("flex-1")).toBe(true);

      const directoryScroll = dialog.querySelector('[data-slot="folder-picker-directory-scroll"]');
      expect(directoryScroll?.classList.contains("absolute")).toBe(true);
      expect(directoryScroll?.classList.contains("inset-0")).toBe(true);

      const directoryList = dialog.querySelector('[data-slot="scroll-area"]');
      expect(directoryList?.classList.contains("size-full")).toBe(true);
    } finally {
      rendered.unmount();
    }
  });

  test("loads directories, filters entries, and navigates into a child directory", async () => {
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const path = pathFromInput(input);
      if (path === "/Users/dev/apps") {
        return createListing({
          currentPath: "/Users/dev/apps",
          parentPath: "/Users/dev",
          homePath: "/Users/dev",
          entries: [],
        });
      }

      return createListing({
        currentPath: "/Users/dev",
        parentPath: "/Users",
        homePath: "/Users/dev",
        entries: [
          {
            name: ".config",
            path: "/Users/dev/.config",
            isDirectory: true,
            isGitRepo: false,
          },
          {
            name: "apps",
            path: "/Users/dev/apps",
            isDirectory: true,
            isGitRepo: false,
          },
          {
            name: "repo-one",
            path: "/Users/dev/repo-one",
            isDirectory: true,
            isGitRepo: true,
          },
        ],
      });
    });

    const rendered = await renderDialog();

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText("repo-one");
      expect(screen.getByText("Git repo")).toBeTruthy();
      expect(screen.queryByText(".config")).toBeNull();
      fireEvent.change(screen.getByLabelText("Filter directories"), {
        target: { value: "config" },
      });
      expect(screen.queryByText("repo-one")).toBeNull();
      expect(screen.queryByText(".config")).toBeNull();
      const toggle = screen.getByRole("button", {
        name: "Show hidden files and folders",
        pressed: false,
      });
      fireEvent.click(toggle);
      expect(screen.getByText(".config")).toBeTruthy();
      expect(filesystemListDirectoryMock).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Filter directories"), {
        target: { value: "repo" },
      });

      await waitFor(() => {
        expect(screen.queryByText("apps")).toBeNull();
      });

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Filter directories"), {
        target: { value: "" },
      });

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /^apps$/i }));

      await waitFor(() => {
        expect(screen.getByText("/Users/dev/apps")).toBeTruthy();
        expect(screen.getByLabelText<HTMLInputElement>("Filter directories").value).toBe("");
        expect(toggle.getAttribute("aria-pressed")).toBe("true");
      });
    } finally {
      rendered.unmount();
    }
  });

  test("says that only the subfolders are hidden, because the list leaves out the files", async () => {
    filesystemListDirectoryMock.mockImplementation(async () =>
      createListing({
        entries: [{ name: ".git", path: "/Users/dev/.git", isDirectory: true, isGitRepo: false }],
      }),
    );
    const rendered = await renderDialog();
    try {
      expect(await screen.findByText("The subfolders of this folder are hidden.")).toBeTruthy();
    } finally {
      rendered.unmount();
    }
  });

  test("selects a file and requests file entries only in file mode", async () => {
    const onConfirm = mock(async (_path: string) => {});
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const objectInput = z.object({ includeFiles: z.boolean().optional() }).safeParse(input);
      expect(objectInput.success ? objectInput.data.includeFiles : false).toBe(true);
      return createListing({
        entries: [
          { name: ".env", path: "/Users/dev/.env", isDirectory: false, isGitRepo: false },
          {
            name: "codex",
            path: "/Users/dev/codex",
            isDirectory: false,
            isGitRepo: false,
          },
        ],
      });
    });
    const rendered = await renderDialog({ onConfirm, selectionMode: "file" });

    try {
      const codex = await screen.findByRole("button", { name: "codex" });
      const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" });
      const toggle = screen.getByRole("button", { name: "Show hidden files and folders" });
      expect(screen.queryByText(".env")).toBeNull();
      fireEvent.click(toggle);
      fireEvent.click(screen.getByRole("button", { name: ".env" }));
      expect(confirm.disabled).toBe(false);
      fireEvent.click(toggle);
      expect(screen.queryByText(".env")).toBeNull();
      expect(confirm.disabled).toBe(true);
      fireEvent.click(codex);
      fireEvent.click(confirm);

      await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("/Users/dev/codex"));
    } finally {
      rendered.unmount();
    }
  });

  test("does not keep a stale file selection when a new directory resolves", async () => {
    const onConfirm = mock(async (_path: string) => {});
    let resolveNextDirectory = (_listing: DirectoryListing): void => undefined;
    const nextDirectory = new Promise<DirectoryListing>((resolve) => {
      resolveNextDirectory = resolve;
    });
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      if (pathFromInput(input) === "/Users/dev/next") {
        return nextDirectory;
      }
      return createListing({
        entries: [
          {
            name: "old-cli",
            path: "/Users/dev/old-cli",
            isDirectory: false,
            isGitRepo: false,
          },
          {
            name: "next",
            path: "/Users/dev/next",
            isDirectory: true,
            isGitRepo: false,
          },
        ],
      });
    });
    const rendered = await renderDialog({ onConfirm, selectionMode: "file" });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      fireEvent.click(await screen.findByRole("button", { name: "old-cli" }));
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: "next" }));

      expect(screen.queryByRole("button", { name: "old-cli" })).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" }).disabled,
      ).toBe(true);

      await act(async () => {
        resolveNextDirectory(
          createListing({ currentPath: "/Users/dev/next", parentPath: "/Users/dev" }),
        );
      });
      await screen.findByText("/Users/dev/next");

      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Select Folder",
      });
      expect(confirmButton.disabled).toBe(true);
      fireEvent.click(confirmButton);
      expect(onConfirm).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
    }
  });

  test("clears a file selection removed by a same-directory refresh", async () => {
    const onConfirm = mock(async (_path: string) => {});
    let requestCount = 0;
    let resolveRefresh = (_listing: DirectoryListing): void => undefined;
    const refreshListing = new Promise<DirectoryListing>((resolve) => {
      resolveRefresh = resolve;
    });
    filesystemListDirectoryMock.mockImplementation(async () => {
      requestCount += 1;
      if (requestCount > 1) return refreshListing;
      return createListing({
        entries: [
          {
            name: "codex",
            path: "/Users/dev/codex",
            isDirectory: false,
            isGitRepo: false,
          },
        ],
      });
    });
    const rendered = await renderDialog({
      onConfirm,
      initialPath: "/Users/dev",
      selectionMode: "file",
    });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      fireEvent.click(await screen.findByRole("button", { name: "codex" }));
      expect(requestCount).toBe(1);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" }).disabled,
      ).toBe(false);

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Open path"), {
        target: { value: "/Users/dev" },
      });
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Select Folder",
      });
      await waitFor(() => {
        expect(requestCount).toBe(2);
        expect(confirmButton.disabled).toBe(true);
      });
      fireEvent.click(confirmButton);
      expect(onConfirm).not.toHaveBeenCalled();

      resolveRefresh(createListing());
      await flushQueryResult(refreshListing);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "codex" })).toBeNull();
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" }).disabled,
        ).toBe(true);
      });
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" }));
      expect(onConfirm).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
    }
  });

  test("blocks directory confirmation when a same-directory refresh fails", async () => {
    const onConfirm = mock(async (_path: string) => {});
    let requestCount = 0;
    filesystemListDirectoryMock.mockImplementation(async () => {
      requestCount += 1;
      if (requestCount > 1) {
        throw new Error("Directory no longer exists: /Users/dev");
      }
      return createListing();
    });
    const rendered = await renderDialog({ onConfirm, initialPath: "/Users/dev" });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText("/Users/dev");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Select Folder" }).disabled,
      ).toBe(false);

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Open path"), {
        target: { value: "/Users/dev" },
      });
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      await screen.findByText("Directory no longer exists: /Users/dev");
      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Select Folder",
      });
      expect(confirmButton.disabled).toBe(true);
      fireEvent.click(confirmButton);
      expect(onConfirm).not.toHaveBeenCalled();
    } finally {
      rendered.unmount();
    }
  });

  test("restores file confirmation only after a failed refresh succeeds", async () => {
    const onConfirm = mock(async (_path: string) => {});
    let requestCount = 0;
    const listing = createListing({
      entries: [
        {
          name: "codex",
          path: "/Users/dev/codex",
          isDirectory: false,
          isGitRepo: false,
        },
      ],
    });
    filesystemListDirectoryMock.mockImplementation(async () => {
      requestCount += 1;
      if (requestCount === 2) {
        throw new Error("Failed to refresh /Users/dev");
      }
      return listing;
    });
    const rendered = await renderDialog({
      onConfirm,
      initialPath: "/Users/dev",
      selectionMode: "file",
    });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      fireEvent.click(await screen.findByRole("button", { name: "codex" }));
      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Open path"), {
        target: { value: "/Users/dev" },
      });
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      await screen.findByText("Failed to refresh /Users/dev");
      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Select Folder",
      });
      expect(confirmButton.disabled).toBe(true);
      fireEvent.click(confirmButton);
      expect(onConfirm).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      await waitFor(() => {
        expect(requestCount).toBe(3);
        expect(confirmButton.disabled).toBe(false);
      });
      fireEvent.click(confirmButton);
      await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("/Users/dev/codex"));
    } finally {
      rendered.unmount();
    }
  });

  test("removes previous entries without remounting or shrinking the directory tree", async () => {
    let resolveNext = (_listing: DirectoryListing): void => undefined;
    const nextListing = new Promise<DirectoryListing>((resolve) => {
      resolveNext = resolve;
    });
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const path = pathFromInput(input);
      if (path === "/Users/dev/next") return nextListing;
      return createListing({
        entries: [
          {
            name: "old-entry",
            path: "/Users/dev/old-entry",
            isDirectory: true,
            isGitRepo: false,
          },
          {
            name: "next",
            path: "/Users/dev/next",
            isDirectory: true,
            isGitRepo: false,
          },
        ],
      });
    });
    const rendered = await renderDialog({ initialPath: "/Users/dev" });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      const nextButton = await screen.findByRole("button", { name: "next" });
      const manualPath = screen.getByLabelText<HTMLInputElement>("Open path");
      const filter = screen.getByLabelText<HTMLInputElement>("Filter directories");
      const parent = screen.getByRole<HTMLButtonElement>("button", {
        name: "Go to parent folder",
      });
      const home = screen.getByRole<HTMLButtonElement>("button", { name: "Go to home folder" });
      const tree = document.querySelector<HTMLElement>(
        '[data-slot="folder-picker-directory-tree"]',
      );
      if (!tree) throw new Error("Missing directory tree");
      jest.useFakeTimers();
      fireEvent.click(nextButton);

      expect(screen.getByText("/Users/dev/next")).toBeTruthy();
      expect(screen.queryByText("Loading directories…")).toBeNull();
      act(() => jest.advanceTimersByTime(499));
      expect(screen.queryByText("Loading directories…")).toBeNull();
      act(() => jest.advanceTimersByTime(1));
      expect(screen.getByRole("status").textContent).toContain("Loading directories…");
      expect(document.querySelector('[data-slot="folder-picker-directory-tree"]')).toBe(tree);
      expect(tree.getAttribute("aria-busy")).toBe("true");
      expect(screen.queryByRole("button", { name: "old-entry" })).toBeNull();
      expect(screen.queryByRole("button", { name: "next" })).toBeNull();
      expect(screen.getByLabelText("Open path")).toBe(manualPath);
      expect(screen.getByLabelText("Filter directories")).toBe(filter);
      expect(manualPath.disabled).toBe(false);
      expect(filter.disabled).toBe(false);
      expect(parent.disabled).toBe(false);
      expect(parent.getAttribute("aria-disabled")).toBe("true");
      expect(home.disabled).toBe(false);
      expect(home.getAttribute("aria-disabled")).toBe("true");

      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Select Folder",
      });
      expect(confirmButton.disabled).toBe(true);
      jest.useRealTimers();

      await act(async () => {
        resolveNext(
          createListing({
            currentPath: "/Users/dev/next",
            parentPath: "/Users/dev",
            entries: [
              {
                name: "new-entry",
                path: "/Users/dev/next/new-entry",
                isDirectory: true,
                isGitRepo: false,
              },
            ],
          }),
        );
      });
      expect(await screen.findByRole("button", { name: "new-entry" })).toBeTruthy();
      expect(document.querySelector('[data-slot="folder-picker-directory-tree"]')).toBe(tree);
      expect(tree.getAttribute("aria-busy")).toBe("false");
    } finally {
      jest.useRealTimers();
      rendered.unmount();
    }
  });

  test("supports parent and home navigation, manual path loading, and current-path confirmation", async () => {
    const onConfirm = mock(async (_path: string) => {});

    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const path = pathFromInput(input);
      switch (path) {
        case "/Users/dev/projects":
          return createListing({
            currentPath: "/Users/dev/projects",
            parentPath: "/Users/dev",
            homePath: "/Users/home",
            entries: [],
          });
        case "/Users/dev":
          return createListing({
            currentPath: "/Users/dev",
            parentPath: "/Users",
            homePath: "/Users/home",
            entries: [
              {
                name: "cached-entry",
                path: "/Users/dev/cached-entry",
                isDirectory: true,
                isGitRepo: false,
              },
            ],
          });
        case "/Users/home":
          return createListing({
            currentPath: "/Users/home",
            parentPath: "/Users",
            homePath: "/Users/home",
            entries: [],
          });
        case "/Users/dev/repo-one":
          return createListing({
            currentPath: "/Users/dev/repo-one",
            currentPathIsGitRepo: true,
            parentPath: "/Users/dev",
            homePath: "/Users/home",
            entries: [
              {
                name: "repo-entry",
                path: "/Users/dev/repo-one/repo-entry",
                isDirectory: true,
                isGitRepo: false,
              },
            ],
          });
        default:
          throw new Error(`Unexpected path: ${String(path)}`);
      }
    });

    const rendered = await renderDialog({ onConfirm, initialPath: "/Users/dev/projects" });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText("/Users/dev/projects");
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe(
        "/Users/dev/projects",
      );

      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: /go to parent folder/i }),
      );
      await screen.findByText("/Users/dev");
      expect(screen.getByRole("button", { name: "cached-entry" })).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe("/Users/dev");

      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: /go to home folder/i }),
      );
      await screen.findByText("/Users/home");
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe("/Users/home");

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Open path"), {
        target: { value: "/Users/dev/repo-one" },
      });
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      expect(await screen.findByRole("button", { name: "repo-entry" })).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe(
        "/Users/dev/repo-one",
      );

      fireEvent.click(
        screen.getByRole<HTMLButtonElement>("button", { name: /go to parent folder/i }),
      );

      expect(screen.getByText("/Users/dev")).toBeTruthy();
      expect(screen.getByRole("button", { name: "cached-entry" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "repo-entry" })).toBeNull();
      expect(screen.queryByText("Loading directories…")).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe("/Users/dev");

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }));

      await waitFor(() => {
        expect(onConfirm).toHaveBeenCalledWith("/Users/dev");
      });
    } finally {
      rendered.unmount();
    }
  });

  test("disables confirmation until the current folder is a git repository when required", async () => {
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const path = pathFromInput(input);
      if (path === "/Users/dev/repo-one") {
        return createListing({
          currentPath: "/Users/dev/repo-one",
          currentPathIsGitRepo: true,
          entries: [],
        });
      }

      return createListing({
        currentPath: "/Users/dev",
        currentPathIsGitRepo: false,
        entries: [
          {
            name: "repo-one",
            path: "/Users/dev/repo-one",
            isDirectory: true,
            isGitRepo: true,
          },
        ],
      });
    });

    const connection = await loadedConnection();
    const rendered = render(
      <QueryProvider connection={connection}>
        <FolderPickerDialog
          open
          onOpenChange={() => {}}
          title="Pick a folder"
          description="Browse the filesystem"
          confirmLabel="Open Repository"
          requireGitRepo
          onConfirm={async () => {}}
        />
      </QueryProvider>,
    );

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText(/choose a git repository/i);
      const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
        name: /open repository/i,
      });
      expect(confirmButton.disabled).toBe(true);

      const repoButton = screen.getByRole<HTMLButtonElement>("button", { name: /repo-one/i });
      fireEvent.click(repoButton);

      await waitFor(() => {
        expect(screen.getByText("/Users/dev/repo-one")).toBeTruthy();
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: /open repository/i }).disabled,
        ).toBe(false);
      });
    } finally {
      rendered.unmount();
    }
  });

  test("lets the user go home when the saved folder no longer exists", async () => {
    filesystemListDirectoryMock.mockImplementation(async (input) => {
      if (pathFromInput(input)) throw new Error("Directory does not exist: /moved");
      return createListing();
    });
    const connection = createFolderPickerConnection();
    const rendered = render(
      <QueryProvider connection={connection}>
        <FolderPickerDialog
          open
          onOpenChange={() => {}}
          initialPath="/moved"
          title="Change worktree folder"
          description="Choose a folder on Laptop."
          confirmLabel="Use this folder"
          onConfirm={async () => {}}
        />
      </QueryProvider>,
    );
    try {
      await screen.findByText("Directory does not exist: /moved");
      const confirm = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Use this folder",
      });
      expect(confirm.disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Go to home folder" }));
      await screen.findByText("/Users/dev");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(confirm.disabled).toBe(false);
    } finally {
      rendered.unmount();
    }
  });

  test("retries the same manual path after an error and restores confirmation when it resolves", async () => {
    let missingLoads = 0;
    let resolveRetry = (_listing: DirectoryListing): void => undefined;
    const retryListing = new Promise<DirectoryListing>((resolve) => {
      resolveRetry = resolve;
    });
    filesystemListDirectoryMock.mockImplementation(async (input?: ListDirectoryInput) => {
      const path = pathFromInput(input);
      if (path === "/missing") {
        missingLoads += 1;
        if (missingLoads === 1) {
          throw new Error("Directory does not exist: /missing");
        }
        return retryListing;
      }

      return createListing();
    });

    const onConfirm = mock(async (_path: string) => {});
    const rendered = await renderDialog({ onConfirm });

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText("/Users/dev");
      expect(screen.getByLabelText<HTMLInputElement>("Open path").value).toBe("/Users/dev");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }).disabled,
      ).toBe(false);

      fireEvent.change(screen.getByLabelText<HTMLInputElement>("Open path"), {
        target: { value: "/missing" },
      });
      const confirm = screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i });
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
      expect(onConfirm).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      await screen.findByText("Directory does not exist: /missing");
      expect(screen.getByText("/missing")).toBeTruthy();
      expect(screen.queryByText("/Users/dev")).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }).disabled,
      ).toBe(true);

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }));
      expect(onConfirm).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /load path/i }));

      await waitFor(() => {
        expect(missingLoads).toBe(2);
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }).disabled,
        ).toBe(true);
        expect(screen.getByText("/missing")).toBeTruthy();
      });

      resolveRetry(createListing({ currentPath: "/missing" }));
      await flushQueryResult(retryListing);

      await waitFor(() => {
        expect(screen.queryByText("Loading directories…")).toBeNull();
        expect(
          screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }).disabled,
        ).toBe(false);
      });
    } finally {
      rendered.unmount();
    }
  });

  test("keeps the dialog locked open while confirmation is in flight", async () => {
    let resolveConfirm: (() => void) | undefined;
    const onConfirm = mock(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onOpenChange = mock((_open: boolean) => {});

    const connection = await loadedConnection();
    const rendered = render(
      <QueryProvider connection={connection}>
        <FolderPickerDialog
          open
          onOpenChange={onOpenChange}
          title="Pick a folder"
          description="Browse the filesystem"
          confirmLabel="Select Folder"
          onConfirm={onConfirm}
        />
      </QueryProvider>,
    );

    try {
      await screen.findByRole("textbox", { name: "Open path" });
      await screen.findByText("/Users/dev");

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /select folder/i }));

      await waitFor(() => {
        expect(onConfirm).toHaveBeenCalledWith("/Users/dev");
        expect(screen.getByRole<HTMLButtonElement>("button", { name: /cancel/i }).disabled).toBe(
          true,
        );
        expect(screen.queryByRole("button", { name: /close/i })).toBeNull();
      });

      fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: /cancel/i }));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      // Radix hears an outside press from the next task on, and reports it in a later task.
      const nextTask = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      await nextTask();
      fireEvent.pointerDown(document.body, { button: 0, pointerType: "mouse" });
      fireEvent.click(document.body);
      await nextTask();
      expect(onOpenChange).not.toHaveBeenCalled();

      if (!resolveConfirm) {
        throw new Error("resolveConfirm was not assigned");
      }
      resolveConfirm();

      await waitFor(() => {
        expect(onOpenChange).toHaveBeenCalledWith(false);
      });
    } finally {
      rendered.unmount();
    }
  });
});
