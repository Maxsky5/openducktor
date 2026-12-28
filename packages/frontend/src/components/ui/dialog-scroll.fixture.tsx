// Real-browser fixture for dialog-scroll.browser.test.ts. The `variant` query parameter picks the
// dialog layout and `theme` picks `light` or `dark`.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createGitConflictActionsModel } from "@openducktor/frontend-core/git/conflicts/git-conflict-actions-model";
import { TaskCreateDiscardDialog } from "@/components/features/task-create/task-create-discard-dialog";
import { GitConflictDialog } from "@/features/git-conflict-resolution/git-conflict-dialog";
import { TerminalCloseDialog } from "@/features/terminals/terminal-close-dialog";
import { cn } from "@/lib/utils";
import {
  DIALOG_PADDED_BODY_CLASS_NAME,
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
  | "terminal-close"
  | "git-conflict"
  | "discard-changes";

declare global {
  interface Window {
    setTallContent?: (tall: boolean) => void;
  }
}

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
          <DialogBody className={cn(DIALOG_PADDED_BODY_CLASS_NAME, "pt-2 pb-4")}>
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
          <DialogBody className={cn(DIALOG_PADDED_BODY_CLASS_NAME, "pt-4")}>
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
    return (
      <Dialog open>
        <DialogContent
          motion="instant"
          resize
          className="my-0 h-[calc(100dvh-2rem)] max-w-4xl px-5 pb-8 pt-6 sm:px-6"
        >
          <DialogHeader className="px-1">
            <DialogTitle>Open repository</DialogTitle>
            <DialogDescription>Choose an existing Git repository on disk.</DialogDescription>
          </DialogHeader>
          <DialogBody
            data-slot="folder-picker-dialog-body"
            className="-mx-5 flex min-h-0 flex-col overflow-y-auto pt-4 pl-6 pr-[max(0px,calc(1.5rem-var(--dialog-scrollbar-gutter,0px)))] sm:-mx-6 sm:pl-7 sm:pr-[max(0px,calc(1.75rem-var(--dialog-scrollbar-gutter,0px)))]"
          >
            <Fields count={initialTall ? 12 : 2} />
          </DialogBody>
          <DialogFooter className="mt-4 block border-t-0 px-1 pt-0">
            <div className="flex flex-col-reverse justify-between gap-3 border-t border-border pt-4 sm:flex-row">
              <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
                Cancel
              </button>
              <button type="button" className="h-9 rounded-md bg-primary px-3 text-sm">
                Use this folder
              </button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
