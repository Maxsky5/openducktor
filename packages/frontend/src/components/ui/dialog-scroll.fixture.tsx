// Real-browser fixture for dialog-scroll.browser.test.ts. `window.setFixture` switches variants
// and themes in place so the test suite parses the compiled CSS and React bundle once.
import { type ReactElement, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createGitConflictActionsModel } from "@openducktor/frontend-core/git/conflicts/git-conflict-actions-model";
import { directoryListingQueryOptions } from "@openducktor/frontend-core/queries/filesystem";
import { runnersListQueryOptions } from "@openducktor/frontend-core/queries/runners";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { FolderPickerDialog } from "@/components/features/repository/folder-picker-dialog";
import { TaskCreateDiscardDialog } from "@/components/features/task-create/task-create-discard-dialog";
import { Button } from "@/components/ui/button";
import { MediaPreviewDialog } from "@/components/ui/media-preview-dialog";
import { GitConflictDialog } from "@/features/git-conflict-resolution/git-conflict-dialog";
import { TerminalCloseDialog } from "@/features/terminals/terminal-close-dialog";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

const DEFAULT_TARGET_BRANCH =
  "origin/feature/very-long-unbroken-target-branch-identifier-for-header-wrapping";

const TEST_IMAGE_DATA_URL =
  "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='360'%3E%3Crect width='640' height='360' fill='%232563eb'/%3E%3C/svg%3E";

type FixtureProps = {
  tall: boolean;
  resize: boolean;
  targetBranch: string;
};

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

function FolderPickerFixture() {
  const [connection] = useState(() => {
    const listing = {
      currentPath: "/Users/dev",
      currentPathIsGitRepo: true,
      parentPath: "/Users",
      homePath: "/Users/dev",
      entries: Array.from({ length: 24 }, (_, index) => ({
        name: `repo-${index + 1}`,
        path: `/Users/dev/repo-${index + 1}`,
        isDirectory: true,
        isGitRepo: index % 2 === 0,
      })),
    };
    const created = createTestClientConnection({
      client: { filesystemListDirectory: async () => listing },
    });
    created.queryClient.setQueryData(runnersListQueryOptions().queryKey, testRunnersList());
    created.queryClient.setQueryData(
      directoryListingQueryOptions(TEST_RUNNER_ID, "/Users/dev", false).queryKey,
      listing,
    );
    return created;
  });

  return (
    <QueryProvider connection={connection}>
      <FolderPickerDialog
        runnerId={TEST_RUNNER_ID}
        open
        onOpenChange={() => {}}
        title="Open repository"
        description="Choose an existing Git repository on disk."
        confirmLabel="Use this folder"
        initialPath="/Users/dev"
        requireGitRepo
        onConfirm={() => {}}
      />
    </QueryProvider>
  );
}

const FIXTURES = {
  "default-form": ({ tall, resize }: FixtureProps) => (
    <Dialog open>
      <DialogContent motion="instant" resize={resize} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Start Builder session</DialogTitle>
          <DialogDescription>Configure the session before starting.</DialogDescription>
        </DialogHeader>
        <form>
          <DialogBody bleed className="pt-2 pb-4">
            <Fields count={tall ? 12 : 2} />
          </DialogBody>
          <DialogFooter className="mt-0 flex w-full items-stretch border-t border-border pt-5 sm:items-center">
            <Button type="button" variant="outline">
              Cancel
            </Button>
            <Button type="submit">Start session</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  ),
  "default-direct": () => (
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
          <Button type="button" variant="outline">
            Close
          </Button>
          <Button type="button">Resolve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
  "bare-default": () => (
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
          <Button type="button" variant="outline">
            Cancel
          </Button>
          <Button type="button">Confirm</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
  "p0-form": () => (
    <Dialog open>
      <DialogContent motion="instant" className="p-0 sm:max-w-lg">
        <form>
          <DialogHeader className="border-b border-border px-6 py-4">
            <DialogTitle>Edit action</DialogTitle>
            <DialogDescription>Actions are repository commands.</DialogDescription>
          </DialogHeader>
          <DialogBody className="px-6 py-4">
            <Fields count={12} />
          </DialogBody>
          <DialogFooter className="mt-0 border-t border-border px-6 py-4">
            <Button type="button" variant="outline">
              Cancel
            </Button>
            <Button type="submit">Save action</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  ),
  "folder-picker": () => <FolderPickerFixture />,
  "media-preview": () => (
    <MediaPreviewDialog
      open
      onOpenChange={() => {}}
      title="Screenshots"
      description="Preview of dialog screenshots."
      media={[{ id: "slide-1", kind: "image", src: TEST_IMAGE_DATA_URL, alt: "Sample preview" }]}
      actions={
        <Button type="button" variant="outline">
          Copy image
        </Button>
      }
    />
  ),
  "terminal-close": () => (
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
            initialWorkingDir: "/Users/maxsky5/.openducktor/worktrees/openducktor/openduckto-9hb9v",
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
  ),
  "git-conflict": ({ targetBranch }: FixtureProps) => (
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
  ),
  "discard-changes": () => (
    <TaskCreateDiscardDialog
      intent={{ type: "close-modal" }}
      onOpenChange={() => {}}
      onKeepEditing={() => {}}
      onDiscardChanges={() => {}}
    />
  ),
} satisfies Record<string, (props: FixtureProps) => ReactElement>;

type Variant = keyof typeof FIXTURES;

type FixtureSelection = {
  variant: Variant;
  theme?: "light" | "dark";
  tall?: boolean;
  resize?: boolean;
  targetBranch?: string;
};

type FixtureState = {
  variant: Variant;
  tall: boolean;
  resize: boolean;
  targetBranch: string;
  mountKey: number;
};

declare global {
  interface Window {
    setFixture?: (next: FixtureSelection) => void;
    setTallContent?: (tall: boolean) => void;
  }
}

const isVariant = (value: string): value is Variant => Object.hasOwn(FIXTURES, value);

function FixtureHost() {
  const [state, setState] = useState<FixtureState>({
    variant: "default-form",
    tall: true,
    resize: true,
    targetBranch: DEFAULT_TARGET_BRANCH,
    mountKey: 0,
  });

  useLayoutEffect(() => {
    window.setFixture = (next) => {
      document.documentElement.classList.toggle("dark", next.theme === "dark");
      flushSync(() =>
        setState((previous) => ({
          variant: isVariant(next.variant) ? next.variant : "default-form",
          tall: next.tall ?? true,
          resize: next.resize ?? true,
          targetBranch: next.targetBranch ?? DEFAULT_TARGET_BRANCH,
          mountKey: previous.mountKey + 1,
        })),
      );
    };
    window.setTallContent = (tall) =>
      flushSync(() => setState((previous) => ({ ...previous, tall })));
    return () => {
      delete window.setFixture;
      delete window.setTallContent;
    };
  }, []);

  const RenderFixture = FIXTURES[state.variant];
  return (
    <RenderFixture
      key={state.mountKey}
      tall={state.tall}
      resize={state.resize}
      targetBranch={state.targetBranch}
    />
  );
}

const container = document.getElementById("fixture");
if (!container) throw new Error("The browser test mount is missing.");
flushSync(() => createRoot(container).render(<FixtureHost />));
