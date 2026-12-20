import type { RefObject, ReactElement } from "react";
import { basenameForPath } from "@openducktor/path-support";
import { Copy, Eye, Undo2 } from "lucide-react";
import { ShortcutMenuItem } from "@/features/shortcuts/shortcut-controls";
import { useShortcutPortalOwner } from "@/features/shortcuts/shortcut-focus";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { fileActionTarget } from "@/features/file-actions/file-action-target";
import { FileMenuItems } from "@/features/file-actions/file-menu-items";
import { CONTEXT_FILE_MENU } from "@/features/file-actions/file-menu-kits";
import { useSessionFileTabs } from "@/features/file-tabs/session-file-tabs-context";
import { copyWithToast } from "@/lib/use-copy-to-clipboard";
import {
  discardFileLabel,
  fileIntent,
  GROUP_TOGGLE,
  type GitFileRowActions,
} from "./git-file-row-actions";

/**
 * The menu of a changed file row: `View file` and the Git actions, then the file menu. Without a
 * file root of the page, it offers only the copy items of the path.
 */
export function FileRowMenu({
  shortcutOwner,
  onShortcut,
  filePath,
  isDeleted,
  rowActions,
  discardUnavailable,
  onViewFile,
}: {
  shortcutOwner: RefObject<HTMLElement | null>;
  onShortcut: () => void;
  filePath: string;
  /** A deleted file has no content to preview. */
  isDeleted: boolean;
  rowActions: GitFileRowActions | null;
  /** Why Discard cannot run for this file, such as a submodule, or null when it can. */
  discardUnavailable: string | null;
  onViewFile: ((filePath: string) => void) | null;
}): ReactElement {
  const menuRef = useShortcutPortalOwner(shortcutOwner, onShortcut);
  const fileContext = useSessionFileTabs()?.context;
  const canView = onViewFile !== null && !isDeleted;
  const leading =
    canView || rowActions ? (
      <FileRowGitItems
        filePath={filePath}
        canView={canView}
        rowActions={rowActions}
        discardUnavailable={discardUnavailable}
        onViewFile={onViewFile}
      />
    ) : null;
  const runnerId = fileContext?.runnerId;
  const rootPath = fileContext?.rootPath;
  return (
    <ContextMenuContent ref={menuRef} className="w-64" data-testid="agent-studio-git-file-menu">
      {runnerId && rootPath ? (
        <FileMenuItems
          kit={CONTEXT_FILE_MENU}
          source={{
            kind: "file",
            target: fileActionTarget(
              runnerId,
              { rootPath, relativePath: filePath },
              fileContext.workspaceSession,
            ),
            deleted: isDeleted,
          }}
          leading={leading}
          copyRelativeShortcutId="git-copy-path"
        />
      ) : (
        <>
          {leading}
          {leading ? <ContextMenuSeparator /> : null}
          <FilePathCopyItems filePath={filePath} />
        </>
      )}
    </ContextMenuContent>
  );
}

/** `View file` and the Git actions of a row, above its file actions. */
function FileRowGitItems({
  filePath,
  canView,
  rowActions,
  discardUnavailable,
  onViewFile,
}: {
  filePath: string;
  canView: boolean;
  rowActions: GitFileRowActions | null;
  discardUnavailable: string | null;
  onViewFile: ((filePath: string) => void) | null;
}): ReactElement {
  const disabled = rowActions?.disabledReason != null;
  return (
    <>
      {canView ? (
        <ShortcutMenuItem
          shortcutId="git-open-file"
          className="cursor-pointer"
          onSelect={() => onViewFile?.(filePath)}
        >
          <Eye />
          View file
        </ShortcutMenuItem>
      ) : null}
      {rowActions ? (
        <>
          {rowActions.disabledReason ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{rowActions.disabledReason}</p>
          ) : null}
          <GroupToggleMenuItem rowActions={rowActions} filePath={filePath} disabled={disabled} />
          {discardUnavailable ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">{discardUnavailable}</p>
          ) : null}
          <ShortcutMenuItem
            shortcutId="git-discard"
            className="cursor-pointer"
            variant="destructive"
            disabled={disabled || discardUnavailable !== null}
            onSelect={() => rowActions.onChange(fileIntent(rowActions, "discard", filePath))}
          >
            <Undo2 />
            {discardFileLabel(rowActions.group)}
          </ShortcutMenuItem>
        </>
      ) : null}
    </>
  );
}

/** The copy items of a row whose page gives no file root, so it has no other file action. */
function FilePathCopyItems({ filePath }: { filePath: string }): ReactElement {
  return (
    <>
      <ContextMenuItem
        className="cursor-pointer"
        onSelect={() =>
          void copyWithToast(basenameForPath(filePath), { successMessage: "File name copied" })
        }
      >
        <Copy />
        Copy file name
      </ContextMenuItem>
      <ShortcutMenuItem
        shortcutId="git-copy-path"
        className="cursor-pointer"
        onSelect={() => void copyWithToast(filePath, { successMessage: "Relative path copied" })}
      >
        <Copy />
        Copy relative path
      </ShortcutMenuItem>
    </>
  );
}

function GroupToggleMenuItem({
  rowActions,
  filePath,
  disabled,
}: {
  rowActions: GitFileRowActions;
  filePath: string;
  disabled: boolean;
}): ReactElement {
  const { action, label, icon: Icon } = GROUP_TOGGLE[rowActions.group];
  return (
    <ShortcutMenuItem
      shortcutId={`git-${action}`}
      className="cursor-pointer"
      disabled={disabled}
      onSelect={() => rowActions.onChange(fileIntent(rowActions, action, filePath))}
    >
      <Icon />
      {label} file
    </ShortcutMenuItem>
  );
}
