import { useBrowserLinkSource } from "@/lib/use-browser-link-source";
import { systemLink } from "@/lib/link-open";
import { isBrowserNavigableUrl } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { Copy, ExternalLink, Pin } from "lucide-react";
import type { ReactElement } from "react";
import { toast } from "sonner";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { fileActionTarget } from "@/features/file-actions/file-action-target";
import { FileMenuItems } from "@/features/file-actions/file-menu-items";
import { CONTEXT_FILE_MENU } from "@/features/file-actions/file-menu-kits";
import { useSessionFileTabs } from "@/features/file-tabs/session-file-tabs-context";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { ShortcutMenuItem } from "../shortcuts/shortcut-controls";
import { OTHER_PANEL, PANEL_NAMES } from "./panel-tab-kinds";
import type { ResolvedPanelTab } from "./session-panel-layout";
import { useSessionPanelMoves } from "./session-panels-root";
import type { SessionPanelModel } from "./use-session-panels";

/**
 * The menu of a panel tab: the items of its kind, `Move to` the other panel, and the close group.
 */
export function SessionPanelTabMenuItems({
  tab,
  isSelected,
  model,
}: {
  tab: ResolvedPanelTab;
  isSelected: boolean;
  model: SessionPanelModel;
}): ReactElement {
  const otherPanel = OTHER_PANEL[model.panel];
  const moves = useSessionPanelMoves();
  const canMoveToOtherPanel = moves.canMove(tab.id, otherPanel);
  // The New tab does not count as a tab for the close actions.
  const tabIds = model.tabs.filter((candidate) => candidate.kind !== "new_tab").map(({ id }) => id);
  const index = tabIds.indexOf(tab.id);
  // The New tab keeps its menu without the bulk close actions.
  const isNewTab = tab.kind === "new_tab";
  return (
    <>
      <SessionPanelTabKindItems tab={tab} model={model} />
      {canMoveToOtherPanel ? (
        <>
          <ShortcutMenuItem
            shortcutId={isSelected ? "move-panel-tab" : undefined}
            onSelect={() => moves.onMove(tab.id, otherPanel)}
          >
            Move to {PANEL_NAMES[otherPanel]}
          </ShortcutMenuItem>
          <ContextMenuSeparator />
        </>
      ) : null}
      <ShortcutMenuItem
        shortcutId={isSelected ? "close-panel-tab" : undefined}
        onSelect={() => model.onClose(tab.id)}
      >
        Close tab
      </ShortcutMenuItem>
      {isNewTab ? null : (
        <>
          <ContextMenuItem
            disabled={tabIds.length <= 1}
            onSelect={() => model.onBulkClose(tab.id, "others")}
          >
            Close other tabs
          </ContextMenuItem>
          <ContextMenuItem
            disabled={index === tabIds.length - 1}
            onSelect={() => model.onBulkClose(tab.id, "to_right")}
          >
            Close tabs to the right
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => model.onBulkClose(tab.id, "all")}>
            Close all tabs
          </ContextMenuItem>
        </>
      )}
    </>
  );
}

/** The first group of a tab menu: the items of the tab kind, then a separator. */
function SessionPanelTabKindItems({
  tab,
  model,
}: {
  tab: ResolvedPanelTab;
  model: SessionPanelModel;
}): ReactElement | null {
  const fileTabs = useSessionFileTabs();
  if (tab.kind === "browser") return <BrowserTabMenuItems tab={tab.tab} />;
  if (tab.kind !== "file") return null;
  const runnerId = fileTabs?.context.runnerId ?? null;
  const keepOpen = tab.isPreview ? (
    <ContextMenuItem onSelect={() => model.onKeepFile(tab.id)}>
      <Pin />
      Keep open
    </ContextMenuItem>
  ) : null;
  if (!runnerId) {
    return keepOpen ? (
      <>
        {keepOpen}
        <ContextMenuSeparator />
      </>
    ) : null;
  }
  return (
    <>
      <FileMenuItems
        kit={CONTEXT_FILE_MENU}
        source={{
          kind: "file",
          target: fileActionTarget(runnerId, tab.file, fileTabs?.context.workspaceSession),
        }}
        leading={keepOpen}
      />
      <ContextMenuSeparator />
    </>
  );
}

/** `Open in system browser` and `Copy URL` for the current page of a browser tab. */
function BrowserTabMenuItems({
  tab,
}: {
  tab: import("@openducktor/contracts").BrowserTabSummary | null;
}): ReactElement {
  const url = tab?.url ?? null;
  const source = useBrowserLinkSource(tab?.runnerId, tab?.owner.workspaceId);
  const openExternalUrl = useOpenExternalUrl();
  const { copyToClipboard } = useCopyToClipboard({ successMessage: "URL copied" });
  const pageUrl = url !== null && isBrowserNavigableUrl(url) ? url : null;
  return (
    <>
      <ContextMenuItem
        disabled={pageUrl === null}
        onSelect={() => {
          if (pageUrl === null) return;
          const link = systemLink(pageUrl, source);
          if (link.blockedReason && !source) {
            toast.error("Check the runner connection.");
            return;
          }
          void link
            .open(openExternalUrl)
            .catch((cause: unknown) =>
              toast.error("Could not open the page", { description: errorMessage(cause) }),
            );
        }}
      >
        <ExternalLink />
        Open in system browser
      </ContextMenuItem>
      <ContextMenuItem
        disabled={pageUrl === null}
        onSelect={() => {
          if (pageUrl !== null) void copyToClipboard(pageUrl);
        }}
      >
        <Copy />
        Copy URL
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  );
}
