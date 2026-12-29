import type { CloneProtocol, RunnerSummary } from "@openducktor/contracts";
import type { RepositoryCloneUrls } from "@openducktor/core";
import { FolderOpen, GitFork, type LucideIcon, X } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { CloneRepositoryAction, CloneRepositoryFields } from "./clone-repository-form";
import { FolderPickerConfirmAction } from "./folder-picker-actions";
import { FolderPickerContent } from "./folder-picker-content";
import { FooterAction } from "./footer-action";
import { useFolderPickerController } from "./use-folder-picker-controller";
import {
  type CloneRepositoryController,
  type CloneRepositoryHandler,
  useCloneRepository,
} from "./use-clone-repository";

type Source = "folder" | "clone";
export type RepositoryLayout = (step: {
  fields: ReactNode;
  action: ReactNode;
  /** Cancels a running clone. It takes the place of the first footer button, which cannot run. */
  cancel?: ReactNode;
}) => ReactElement;

type RepositorySourceProps = {
  runner: RunnerSummary;
  runnerField?: ReactNode;
  /** Why the runner cannot work now. The input stays, and no action starts. */
  unavailable?: string | null;
  source: Source;
  onSourceChange: (source: Source) => void;
  busy: boolean;
  cloning: boolean;
  initialPath?: string | undefined;
  onFolder: (repoPath: string) => Promise<void>;
  onClone: CloneRepositoryHandler;
  confirmLabel: string;
  confirmIcon?: LucideIcon;
  children: RepositoryLayout;
} & (
  | { configuredRepository?: never; initialProtocol?: never; missingRepository?: never }
  | {
      configuredRepository: RepositoryCloneUrls | null;
      initialProtocol?: CloneProtocol | undefined;
      missingRepository: ReactNode;
    }
);

/** Stops the running clone and keeps the form. Null while no clone runs. */
const cancelCloneAction = ({ cancel, cancelling }: CloneRepositoryController) =>
  cancel && (
    <FooterAction
      icon={X}
      label="Cancel clone"
      disabled={cancelling}
      pending={cancelling}
      onClick={cancel}
    />
  );

export function RepositorySource({
  runner,
  runnerField,
  unavailable = null,
  source,
  onSourceChange,
  busy,
  cloning,
  initialPath,
  onFolder,
  onClone,
  confirmLabel,
  confirmIcon,
  configuredRepository,
  initialProtocol,
  missingRepository,
  children,
}: RepositorySourceProps): ReactElement {
  const descriptionId = useId();
  const folder = useFolderPickerController({
    runnerId: runner.runnerId,
    initialPath,
    requireGitRepo: true,
    onConfirm: onFolder,
  });
  // An offline runner lists no folder. Keep its home, so the suggested destination stays.
  const [homePath, setHomePath] = useState<string | null>(null);
  const listedHome = folder.listing?.homePath;
  if (listedHome && listedHome !== homePath) setHomePath(listedHome);
  const clone = useCloneRepository({
    runnerId: runner.runnerId,
    configured: configuredRepository ?? undefined,
    initialProtocol,
    defaultParent: homePath,
    pending: cloning,
    disabled: busy || unavailable !== null,
    onClone,
  });
  const isFolder = source === "folder";
  const canClone = configuredRepository !== null;
  // The folder list already shows this reason, except when it shows a failed action.
  const showUnavailable = unavailable && !(isFolder && folder.activeError === unavailable);
  return children({
    fields: (
      <div className="@container/source grid min-w-0 gap-4" inert={folder.isSubmitting}>
        <div className="grid min-w-0 items-end gap-4 @2xl/source:grid-flow-col @2xl/source:auto-cols-fr">
          {runnerField}
          <div className="grid min-w-0 gap-1.5">
            {runnerField && <span className="text-sm font-medium">Repository source</span>}
            <ToggleTabs
              aria-label="Repository source"
              value={source}
              onValueChange={onSourceChange}
              disabled={busy}
              className="grid w-full grid-cols-2 gap-1"
            >
              <ToggleTabsItem value="folder" className="min-w-0 px-1">
                <FolderOpen className="size-4 max-[400px]:hidden" aria-hidden="true" /> Existing
                folder
              </ToggleTabsItem>
              <ToggleTabsItem value="clone" className="min-w-0 px-1">
                <GitFork className="size-4 max-[400px]:hidden" aria-hidden="true" /> Clone
              </ToggleTabsItem>
            </ToggleTabs>
          </div>
        </div>
        {showUnavailable ? (
          <Alert variant="warning" className="wrap-anywhere">
            {unavailable}
          </Alert>
        ) : null}
        {isFolder ? (
          <section
            className="flex min-w-0 flex-col"
            aria-label="Repository folder"
            aria-describedby={descriptionId}
          >
            <p id={descriptionId} className="sr-only">
              Choose an existing Git repository.
            </p>
            <FolderPickerContent controller={folder} treeHeight="fixed" />
          </section>
        ) : canClone ? (
          <CloneRepositoryFields runner={runner} controller={clone} />
        ) : (
          missingRepository
        )}
      </div>
    ),
    action: isFolder ? (
      <FolderPickerConfirmAction
        controller={folder}
        confirmLabel={confirmLabel}
        icon={confirmIcon}
      />
    ) : canClone ? (
      <CloneRepositoryAction controller={clone} />
    ) : null,
    cancel: cancelCloneAction(clone),
  });
}
