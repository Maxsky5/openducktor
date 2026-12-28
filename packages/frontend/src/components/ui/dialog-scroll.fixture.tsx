// Real-browser fixture for dialog-scroll.browser.test.ts. The `variant` query parameter picks the
// dialog layout and `theme` picks `light` or `dark`.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createGitConflictActionsModel } from "@openducktor/frontend-core/git/conflicts/git-conflict-actions-model";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import { FolderPickerDialogSession } from "@/components/features/repository/folder-picker-dialog-session";
import { TaskCreateDiscardDialog } from "@/components/features/task-create/task-create-discard-dialog";
import { MediaPreviewDialog } from "@/components/ui/media-preview-dialog";
import { GitConflictDialog } from "@/features/git-conflict-resolution/git-conflict-dialog";
import { TerminalCloseDialog } from "@/features/terminals/terminal-close-dialog";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

type Variant =
  | "default-form"
  | "default-direct"
  | "bare-default"
  | "p0-form"
  | "folder-picker"
  | "media-preview"
  | "terminal-close"
  | "git-conflict"
  | "discard-changes";

declare global {
  interface Window {
    setTallContent?: (tall: boolean) => void;
  }
}

const TEST_IMAGE_DATA_URL =
  "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%232563eb'/%3E%3C/svg%3E";

function Fields({ count }: { count: number }) {
  return (
    <div className="space-y-4">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          data-body-item={index}
          className="rounded-md border border-border bg-card p-3 text-sm"
        >
          <p className="font-medium">Field {index + 1}</p>
          <p className="text-muted-foreground">
            Dialog content row {index + 1} used to check padding and scroll clipping.
          </p>
        </div>
      ))}
    </div>
  );
}

function DefaultFormFixture({ initialTall }: { initialTall: boolean }) {
  const [tall, setTall] = useState(initialTall);
  window.setTallContent = (next) => flushSync(() => setTall(next));
  return (
    <Dialog open>
      <DialogContent motion="instant" resize className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Start Builder session</DialogTitle>
          <DialogDescription>Configure the session before starting.</DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col">
          <DialogBody bleed className="pt-2 pb-4">
            <Fields count={tall ? 12 : 2} />
          </DialogBody>
          <DialogFooter className="mt-0 flex w-full items-stretch border-t border-border pt-5 sm:items-center">
            <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
              Cancel
            </button>
            <button type="submit" className="h-9 rounded-md bg-primary px-3 text-sm">
              Start session
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FolderPickerFixture({ initialTall }: { initialTall: boolean }) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
        },
      },
    });
    const runnerId = "runner-local";
    client.setQueryData(runnersListQueryOptions().queryKey, {
      runners: [{ runnerId, embedded: true }],
    });
    client.setQueryData(directoryListingQueryOptions(runnerId, "/Users/dev", false).queryKey, {
      currentPath: "/Users/dev",
      currentPathIsGitRepo: true,
      parentPath: "/Users",
      homePath: "/Users/dev",
      entries: Array.from({ length: initialTall ? 24 : 2 }, (_, index) => ({
        name: `repo-${index + 1}`,
        path: `/Users/dev/repo-${index + 1}`,
        isDirectory: true,
        isGitRepo: index % 2 === 0,
      })),
    });
    return client;
  });

  return (
    <QueryClientProvider client={queryClient}>
      <FolderPickerDialogSession
        open
        onOpenChange={() => {}}
        title="Open repository"
        description="Choose an existing Git repository on disk."
        confirmLabel="Use this folder"
        initialPath="/Users/dev"
        requireGitRepo
        onConfirm={() => {}}
      />
    </QueryClientProvider>
  );
}

function Fixture({
  variant,
  initialTall,
  targetBranch,
}: {
  variant: Variant;
  initialTall: boolean;
  targetBranch: string;
}) {
  if (variant === "default-form") {
    return <DefaultFormFixture initialTall={initialTall} />;
  }

  if (variant === "default-direct") {
    return (
      <Dialog open>
        <DialogContent motion="instant" resize className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Git conflict detected</DialogTitle>
            <DialogDescription>Inspect the conflicted files and git output.</DialogDescription>
          </DialogHeader>
          <DialogBody bleed className="pt-4">
            <Fields count={12} />
          </DialogBody>
          <DialogFooter className="mt-0 border-t border-border pt-5">
            <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
              Close
            </button>
            <button type="button" className="h-9 rounded-md bg-primary px-3 text-sm">
              Resolve
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (variant === "p0-form") {
    return (
      <Dialog open>
        <DialogContent motion="instant" className="p-0 sm:max-w-lg">
          <form className="flex min-h-0 flex-1 flex-col">
            <DialogHeader className="border-b border-border px-6 py-4">
              <DialogTitle>Edit action</DialogTitle>
              <DialogDescription>Actions are repository commands.</DialogDescription>
            </DialogHeader>
            <DialogBody className="px-6 py-4">
              <Fields count={12} />
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-6 py-4">
              <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
                Cancel
              </button>
              <button type="submit" className="h-9 rounded-md bg-primary px-3 text-sm">
                Save action
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  if (variant === "folder-picker") {
    return <FolderPickerFixture initialTall={initialTall} />;
  }

  if (variant === "media-preview") {
    return (
      <MediaPreviewDialog
        open
        onOpenChange={() => {}}
        title="Screenshots"
        description="Preview of dialog screenshots."
        media={[{ id: "slide-1", kind: "image", src: TEST_IMAGE_DATA_URL, alt: "Sample preview" }]}
        actions={
          <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
            Copy image
          </button>
        }
      />
    );
  }

  if (variant === "terminal-close") {
    return (
      <TerminalCloseDialog
        model={{
          candidate: {
            tabId: "tab-1",
            terminalId: "term-1",
            requestState: "ready",
            awaitingLifecycleSync: false,
            error: null,
            summary: {
              terminalId: "term-1",
              label: "/Users/maxsky5/.openducktor/worktrees/openducktor/openduckto-9hb9v",
              context: {},
              initialWorkingDir:
                "/Users/maxsky5/.openducktor/worktrees/openducktor/openduckto-9hb9v",
              createdAt: "2026-12-28T15:00:00.000Z",
              lifecycle: "running",
              exit: null,
              startedBy: "user",
            },
          },
          isConfirming: false,
          onConfirm: () => {},
          onCancel: () => {},
        }}
      />
    );
  }

  if (variant === "git-conflict") {
    return (
      <GitConflictDialog
        open
        onOpenChange={() => {}}
        conflict={{
          operation: "rebase",
          currentBranch: "fix/dialog-sticky-scroll-overflow",
          targetBranch,
          conflictedFiles: ["packages/frontend/src/components/ui/dialog.tsx"],
          output: "CONFLICT (content): Merge conflict in dialog.tsx",
          workingDir: "/Users/maxsky5/.openducktor/worktrees/openducktor/openduckto-9hb9v",
        }}
        actions={createGitConflictActionsModel({
          operation: "rebase",
          isHandlingConflict: false,
          conflictAction: null,
          onAbort: () => {},
          onAsk: () => {},
          recipientLabel: "Builder",
        })}
      />
    );
  }

  if (variant === "discard-changes") {
    return (
      <TaskCreateDiscardDialog
        open
        onOpenChange={() => {}}
        onKeepEditing={() => {}}
        onDiscardChanges={() => {}}
      />
    );
  }

  return (
    <Dialog open>
      <DialogContent motion="instant">
        <DialogHeader>
          <DialogTitle>Default dialog</DialogTitle>
          <DialogDescription>Uses default padding and layout.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Fields count={12} />
        </DialogBody>
        <DialogFooter>
          <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
            Cancel
          </button>
          <button type="button" className="h-9 rounded-md bg-primary px-3 text-sm">
            Confirm
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}
const variantParam = params.get("variant");
const variant: Variant =
  variantParam === "default-form" ||
  variantParam === "default-direct" ||
  variantParam === "bare-default" ||
  variantParam === "p0-form" ||
  variantParam === "folder-picker" ||
  variantParam === "media-preview" ||
  variantParam === "terminal-close" ||
  variantParam === "git-conflict" ||
  variantParam === "discard-changes"
    ? variantParam
    : "default-form";
const initialTall = params.get("tall") !== "0";
const targetBranch =
  params.get("targetBranch") ??
  "origin/feature/very-long-unbroken-target-branch-identifier-for-header-wrapping";

const container = document.getElementById("fixture");
if (!container) throw new Error("The browser test mount is missing.");
const root = createRoot(container);
flushSync(() =>
  root.render(<Fixture variant={variant} initialTall={initialTall} targetBranch={targetBranch} />),
);
