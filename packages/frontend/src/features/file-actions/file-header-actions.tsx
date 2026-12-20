import { Download, EllipsisVertical, Save } from "lucide-react";
import { memo, type ReactElement, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OpenInToolIcon } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata";
import { getOpenInToolLabel } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata-model";
import { ShortcutText } from "@/features/shortcuts/shortcut-controls";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { FileActionTarget } from "./file-action-target";
import { FileMenuEntries } from "./file-menu-items";
import { DROPDOWN_FILE_MENU } from "./file-menu-kits";
import { useFileMenu } from "./use-file-menu";

/** The save action of an editable file view. Its shortcut saves without the menu. */
export type FileHeaderSave = {
  /** True while the file has no unsaved edit to save. */
  disabled: boolean;
  isSaving: boolean;
  onSave: () => void;
};

const HEADER_BUTTON = "size-7 shrink-0";

/**
 * `Open in <app>`, `Download`, and the file menu of the header of a file view. The menu is the
 * last control, and it holds `Save file` of an editable file.
 */
export const FileHeaderActions = memo(function FileHeaderActions({
  target,
  save,
}: {
  target: FileActionTarget;
  save: FileHeaderSave | null;
}): ReactElement {
  const menu = useFileMenu({ kind: "file", target });
  const [isMenuOpen, setMenuOpen] = useState(false);
  // The view stays mounted with its kept session view, so a switch closes the menu.
  useOnSessionViewHide(() => setMenuOpen(false));
  const { primaryTool, downloadDisabledReason } = menu;
  const openLabel = primaryTool ? `Open in ${getOpenInToolLabel(primaryTool.toolId)}` : null;
  return (
    <>
      {menu.showsLocalApps && primaryTool && openLabel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={HEADER_BUTTON}
          aria-label={openLabel}
          title={openLabel}
          onClick={() => void menu.openInTool(primaryTool)}
        >
          <OpenInToolIcon
            tool={primaryTool}
            className="size-4 rounded-sm border-0 bg-transparent"
          />
        </Button>
      ) : null}
      {menu.showsDownload ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          // A disabled button keeps the pointer, so its title tells why it cannot run.
          className={`${HEADER_BUTTON} disabled:pointer-events-auto`}
          aria-label="Download"
          title={downloadDisabledReason ?? "Download"}
          disabled={downloadDisabledReason !== null}
          onClick={() => void menu.download()}
        >
          <Download className="size-4" />
        </Button>
      ) : null}
      <DropdownMenu open={isMenuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={HEADER_BUTTON}
            aria-label="More file actions"
            title="More file actions"
          >
            <EllipsisVertical className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <FileMenuEntries
            kit={DROPDOWN_FILE_MENU}
            menu={menu}
            leading={
              save ? (
                <DropdownMenuItem
                  disabled={save.disabled}
                  aria-busy={save.isSaving || undefined}
                  onSelect={save.onSave}
                >
                  <Save />
                  <ShortcutText id="file-save" available={!save.disabled}>
                    {save.isSaving ? "Saving file" : "Save file"}
                  </ShortcutText>
                </DropdownMenuItem>
              ) : null
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
});
