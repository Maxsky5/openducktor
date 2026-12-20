import type { ShortcutActionId } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  AppWindow,
  Copy,
  Download,
  FileText,
  FolderSearch,
  LoaderCircle,
  RefreshCw,
  SquareArrowOutUpRight,
} from "lucide-react";
import type { ComponentType, ReactElement, ReactNode } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { OpenInToolIcon } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata";
import { getOpenInToolLabel } from "@/components/features/agents/agent-studio-git-panel/open-in-tool-metadata-model";
import { OPEN_IN_TOOLS_TEXT } from "@/components/features/agents/agent-studio-git-panel/use-open-in-tools";
import { ShortcutText } from "@/features/shortcuts/shortcut-controls";
import type { FileMenuSource } from "./file-action-target";
import { type FileMenuModel, useFileMenu } from "./use-file-menu";

type MenuItemProps = {
  disabled?: boolean;
  onSelect?: (event: Event) => void;
  className?: string;
  title?: string;
  children: ReactNode;
};

/** The parts of one menu primitive, so the file items render in a context menu or a dropdown. */
export type FileMenuKit = {
  Item: ComponentType<MenuItemProps>;
  Separator: ComponentType;
  Sub: ComponentType<{ children: ReactNode }>;
  SubTrigger: ComponentType<{ children: ReactNode }>;
  SubContent: ComponentType<
    { className?: string; children: ReactNode } & Partial<Record<`data-${string}`, string>>
  >;
};

export const CONTEXT_FILE_MENU: FileMenuKit = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};

export const DROPDOWN_FILE_MENU: FileMenuKit = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};

const MENU_TOOL_ICON = "size-4 rounded-sm border-0 bg-transparent";

/** A disabled item keeps its reason below its label, so the user sees why it cannot run. */
function ItemLabel({ label, reason }: { label: ReactNode; reason: string | null }): ReactElement {
  if (reason === null) return <>{label}</>;
  return (
    <span className="flex min-w-0 flex-col">
      <span>{label}</span>
      <span className="text-xs text-muted-foreground">{reason}</span>
    </span>
  );
}

function OpenWithItems({ kit, menu }: { kit: FileMenuKit; menu: FileMenuModel }): ReactElement {
  const { Item } = kit;
  const { query, tools, isRefreshing, refresh } = menu.otherTools;
  const retry = (label: string) => (
    <Item
      disabled={isRefreshing}
      onSelect={(event) => {
        // The submenu stays open, so it shows the new list.
        event.preventDefault();
        void refresh();
      }}
    >
      {isRefreshing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
      {label}
    </Item>
  );
  if (query.isPending) {
    return (
      <Item disabled>
        <LoaderCircle className="animate-spin" />
        {OPEN_IN_TOOLS_TEXT.loading}
      </Item>
    );
  }
  if (query.isError) {
    return (
      <>
        <Item disabled>
          <ItemLabel label={OPEN_IN_TOOLS_TEXT.failed} reason={errorMessage(query.error)} />
        </Item>
        {retry("Retry")}
      </>
    );
  }
  if (query.data.length === 0) {
    return (
      <>
        <Item disabled>{OPEN_IN_TOOLS_TEXT.empty}</Item>
        {retry("Refresh")}
      </>
    );
  }
  if (tools.length === 0) return <Item disabled>No other apps were found.</Item>;
  return (
    <>
      {tools.map((tool) => (
        <Item key={tool.toolId} onSelect={() => void menu.openInTool(tool)}>
          <OpenInToolIcon tool={tool} className={MENU_TOOL_ICON} />
          {getOpenInToolLabel(tool.toolId)}
        </Item>
      ))}
    </>
  );
}

/**
 * The file menu: open, reveal, download, and copy groups. `leading` holds the items of the place,
 * such as `Keep open` or the Git actions, and shows first.
 */
export function FileMenuItems({
  source,
  ...props
}: FileMenuEntriesProps & { source: FileMenuSource }): ReactElement {
  const menu = useFileMenu(source);
  return <FileMenuEntries {...props} menu={menu} />;
}

type FileMenuEntriesProps = {
  kit: FileMenuKit;
  leading?: ReactNode;
  /** The shortcut that copies the relative path in this place, such as in the Diffs tab. */
  copyRelativeShortcutId?: ShortcutActionId;
  /** Attributes of each portaled part of the menu, such as the menu root marker of the file tree. */
  portalProps?: Record<`data-${string}`, string> | undefined;
};

/** The items of a file menu whose model the caller already has, such as the file header. */
export function FileMenuEntries({
  kit,
  menu,
  leading,
  copyRelativeShortcutId,
  portalProps,
}: FileMenuEntriesProps & { menu: FileMenuModel }): ReactElement {
  const { primaryTool } = menu;
  const { Item, Separator, Sub, SubTrigger, SubContent } = kit;
  return (
    <>
      {leading ? (
        <>
          {leading}
          <Separator />
        </>
      ) : null}
      {menu.showsLocalApps ? (
        <>
          {primaryTool ? (
            <Item onSelect={() => void menu.openInTool(primaryTool)}>
              <OpenInToolIcon tool={primaryTool} className={MENU_TOOL_ICON} />
              Open in {getOpenInToolLabel(primaryTool.toolId)}
            </Item>
          ) : null}
          <Sub>
            <SubTrigger>
              <AppWindow />
              Open with
            </SubTrigger>
            <SubContent className="max-h-80 overflow-y-auto" {...portalProps}>
              <OpenWithItems kit={kit} menu={menu} />
            </SubContent>
          </Sub>
          <Item onSelect={() => void menu.openWithDefaultApp()}>
            <SquareArrowOutUpRight />
            Open with default app
          </Item>
          <Separator />
          <Item onSelect={() => void menu.reveal()}>
            <FolderSearch />
            {menu.revealLabel}
          </Item>
          <Separator />
        </>
      ) : null}
      {menu.showsDownload ? (
        <>
          <Item
            disabled={menu.downloadDisabledReason !== null}
            onSelect={() => void menu.download()}
          >
            <Download />
            <ItemLabel label="Download" reason={menu.downloadDisabledReason} />
          </Item>
          <Separator />
        </>
      ) : null}
      <Item onSelect={() => void menu.copyFileName()}>
        <FileText />
        Copy file name
      </Item>
      {menu.showsRelativePath ? (
        <Item onSelect={() => void menu.copyRelativePath()}>
          <Copy />
          <ShortcutText id={copyRelativeShortcutId}>Copy relative path</ShortcutText>
        </Item>
      ) : null}
      <Item onSelect={() => void menu.copyFullPath()}>
        <Copy />
        Copy full path
      </Item>
    </>
  );
}
