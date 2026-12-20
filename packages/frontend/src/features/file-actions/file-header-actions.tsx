import { Ellipsis } from "lucide-react";
import { type ReactElement, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OpenInToolIcon } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata";
import { getOpenInToolLabel } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata-model";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import type { FileActionTarget } from "./file-action-target";
import { DROPDOWN_FILE_MENU, FileMenuItems } from "./file-menu-items";
import { useFileMenu } from "./use-file-menu";

/** `Open in <app>` and the file menu of the header of a file view. */
export function FileHeaderActions({ target }: { target: FileActionTarget }): ReactElement {
  const source = { kind: "file", target } as const;
  const menu = useFileMenu(source);
  const [isMenuOpen, setMenuOpen] = useState(false);
  // The view stays mounted with its kept session view, so a switch closes the menu.
  useOnSessionViewHide(() => setMenuOpen(false));
  const { primaryTool } = menu;
  const openLabel = primaryTool ? `Open in ${getOpenInToolLabel(primaryTool.toolId)}` : null;
  return (
    <>
      {menu.showsLocalApps && primaryTool && openLabel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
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
      <DropdownMenu open={isMenuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            aria-label="More file actions"
            title="More file actions"
          >
            <Ellipsis className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <FileMenuItems kit={DROPDOWN_FILE_MENU} source={source} />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
