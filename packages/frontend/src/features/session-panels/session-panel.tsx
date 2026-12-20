import { useLiveNativeRow } from "./session-child-rows";
import { isChildPanelKind } from "./panel-tab-kinds";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { resolveSessionProfileBadge } from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { SessionChildView } from "./session-child-view";
import { ShortcutScope, ShortcutMenuItem, ShortcutButton } from "../shortcuts/shortcut-controls";
import { hasOpenDialog, subscribeOpenDialogs } from "@/components/ui/open-dialogs";
import {
  CommandPaletteContext,
  useCommandPalettePageCommands,
} from "@/features/command-palette/command-palette-context";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useDndContext, useDroppable } from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Copy, ExternalLink, Loader2, type LucideIcon, Pin, Plus, X } from "lucide-react";
import { isBrowserNavigableUrl } from "@openducktor/contracts";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { fileActionTarget } from "@/features/file-actions/file-action-target";
import { CONTEXT_FILE_MENU, FileMenuItems } from "@/features/file-actions/file-menu-items";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import {
  Fragment,
  memo,
  use,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { tabLinkIds } from "@/components/ui/tab-link-ids";
import {
  PANEL_TAB_TRIGGER_CLASS_NAME,
  PANEL_TABS_LIST_CLASS_NAME,
  panelTabClassName,
} from "@/components/ui/panel-tabs-classnames";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { horizontalTabSortTransition } from "@/components/ui/use-horizontal-sortable-tabs";
import { TerminalRestartButton, TerminalStatusMessages } from "@/features/terminals";
import {
  useOnSessionViewHide,
  useSessionViewShown,
} from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { terminalTabLifecycle } from "@openducktor/frontend-core/terminals/terminal-presentation-state";
import { cn } from "@/lib/utils";
import {
  isToolTabKind,
  isViewTabKind,
  PANEL_NAMES,
  PANEL_TAB_KIND_RULES,
  type PanelId,
  type ToolTabKind,
  type ViewTabKind,
} from "./panel-tab-kinds";
import type { ResolvedPanelTab } from "./session-panel-layout";
import { SessionPanelViewTabsContext } from "./session-panel-view-tabs";
import { type LauncherFileSearch, SessionPanelLauncher } from "./session-panel-launcher";
import { useContentFocusRequest } from "./panel-content-focus";
import {
  useFileTabDiscardCount,
  useFileTabHasUnsavedEdits,
} from "@/features/file-tabs/file-tab-registry";
import { useSessionFileTabs } from "@/features/file-tabs/session-file-tabs-context";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import type { FileTabEntry } from "./session-panel-layout";
import { PanelTabBadgeView, PanelTabIcon } from "./session-panel-tab-icon";
import { type PanelTabPresentation, panelTabPresentation } from "./session-panel-tab-presentation";
import type { PanelDragData } from "./session-panel-drop";
import { useSessionPanelMoves } from "./session-panels-root";
import type { SessionPanelModel } from "./use-session-panels";
import { SessionTerminalSurface } from "./session-terminal-host";
import { SessionViewShownActivity } from "../session-navigation/session-view-visibility";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { MOTION_EASE_OUT } from "@/components/ui/motion";
import { useShortcutLabel } from "../shortcuts/use-shortcut-label";

import { useShortcutPortalOwner } from "../shortcuts/shortcut-focus";

/** The content and tab decorations that a page gives for one tool tab kind. */
export type ToolTabView = {
  content: ReactNode;
  /** Replaces the kind label as the accessible name, for example to add a status. */
  ariaLabel?: string | undefined;
  /** Renders over the tab icon. */
  indicator?: ReactNode;
  /** Replaces the kind label and icon, for a tab that shows one item, such as a tool call. */
  label?: string | undefined;
  icon?: LucideIcon | undefined;
};

export type ToolTabViews = Partial<Record<ToolTabKind | ViewTabKind, ToolTabView>>;

type SessionPanelProps = {
  model: SessionPanelModel;
  toolTabs?: ToolTabViews | undefined;
  /** The page shows the panel. The session view shows and hides the content with it. */
  isShown?: boolean;
};

/**
 * The tooltips of a panel tab row never open below it. Below, they would cover the toolbar and the
 * native page of a browser tab, which then hides behind a fresh snapshot on each hover. A one-line
 * tooltip fits above the row. A tab tooltip of the right panel can have several lines, and the row
 * sits close to the window top, so it opens beside the tab.
 */
const PANEL_TOOLTIP_SIDE = "top";
const TAB_TOOLTIP_SIDES = { right: "left", bottom: "top" } satisfies Record<
  PanelId,
  "left" | "top"
>;

const OTHER_PANEL = { right: "bottom", bottom: "right" } satisfies Record<PanelId, PanelId>;

/** One panel of a session page: a tab strip and the selected tab content. */
export const SessionPanel = memo(function SessionPanel({
  model,
  toolTabs: pageToolTabs,
  isShown = true,
}: SessionPanelProps): ReactElement {
  const viewTabs = use(SessionPanelViewTabsContext);
  const toolTabs = useMemo(
    () => (viewTabs ? { ...pageToolTabs, ...viewTabs } : pageToolTabs),
    [pageToolTabs, viewTabs],
  );
  // The content stays mounted with its kept view and hides with it, so a switch paints the panel
  // without a mount. A dialog that stays open closes when its view hides.
  const root = useRef<HTMLDivElement>(null);
  const shortcutActive = useSessionViewActive();
  const childSelected = isChildPanelKind(model.activeKind);
  const childFocus = useContentFocusRequest(
    model.contentFocus,
    childSelected ? model.selectedTabId : null,
  );
  useEffect(() => {
    if (!childFocus || !isShown || !shortcutActive) return;
    const frame = requestAnimationFrame(() => {
      root.current
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus({ focusVisible: false });
      model.contentFocus.done();
    });
    return () => cancelAnimationFrame(frame);
  }, [childFocus, isShown, shortcutActive, model.contentFocus]);
  const pendingShortcutClose = useRef<string | null>(null);
  const runPageCommand = use(CommandPaletteContext)?.runPageCommand;
  useOnSessionViewHide(() => {
    pendingShortcutClose.current = null;
  });
  useEffect(() => {
    if (
      !pendingShortcutClose.current ||
      model.tabs.some((tab) => tab.id === pendingShortcutClose.current)
    )
      return;
    let frame = 0;
    const focusRemainingTab = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!pendingShortcutClose.current || !shortcutActive || hasOpenDialog()) return;
        pendingShortcutClose.current = null;
        const focus = Array.from(
          root.current?.querySelectorAll<HTMLElement>(
            '[role="tab"][aria-selected="true"], [aria-label="Open a tab"] input, [aria-label="Open a tab"] button:not([disabled])',
          ) ?? [],
        ).find((element) => element.getClientRects().length > 0);
        if (focus) focus.focus();
        else runPageCommand?.("focus-composer");
      });
    };
    focusRemainingTab();
    // A close confirmation can still be open. Listening only here, not through a store
    // subscription, keeps every mounted panel from rendering on each dialog change.
    const stopListening = subscribeOpenDialogs(focusRemainingTab);
    return () => {
      cancelAnimationFrame(frame);
      stopListening();
    };
  }, [model.tabs, shortcutActive, runPageCommand]);
  const moves = useSessionPanelMoves();
  const focusedCommands =
    shortcutActive && isShown
      ? [
          {
            id: "close-panel-tab" as const,
            icon: X,
            keywords: ["close", "tab"],
            target: { kind: "panel" as const, key: model.tabIdBase },
            focusRoot: () => root.current,
            disabledReason: () => (model.selectedTabId ? null : "Focus a panel tab."),
            run: () => {
              if (!model.selectedTabId) return;
              pendingShortcutClose.current = model.selectedTabId;
              model.onClose(model.selectedTabId);
            },
          },
          {
            id: "move-panel-tab" as const,
            icon: Plus,
            keywords: ["move", "tab"],
            target: { kind: "panel" as const, key: model.tabIdBase },
            focusRoot: () => root.current,
            disabledReason: () =>
              model.selectedTabId && moves.canMove(model.selectedTabId, OTHER_PANEL[model.panel])
                ? null
                : "This tab cannot move.",
            run: () => {
              if (model.selectedTabId) moves.onMove(model.selectedTabId, OTHER_PANEL[model.panel]);
            },
          },
          ...model.launcher.flatMap((entry) =>
            entry.kind === "side_chat"
              ? []
              : [
                  {
                    id: `panel:${entry.kind}` as const,
                    icon: Plus,
                    keywords: ["tool", "tab"],
                    target: { kind: "panel" as const, key: model.tabIdBase },
                    focusRoot: () => root.current,
                    disabledReason: () => entry.disabledReason,
                    run: () => model.onPick(entry.kind),
                  },
                ],
          ),
        ]
      : [];
  useCommandPalettePageCommands(focusedCommands);
  const hasTerminalTabs = model.tabs.some((tab) => tab.kind === "terminal");
  const showsTerminalStatus = model.panel === "bottom" || hasTerminalTabs;
  return (
    <ShortcutScope owners={[model.tabIdBase]}>
      <TooltipProvider>
        <Tabs
          ref={root}
          data-panel-owner={model.tabIdBase}
          value={model.selectedTabId ?? ""}
          onValueChange={model.onSelect}
          data-testid={`session-panel-${model.panel}`}
          className="flex h-full min-h-0 flex-col gap-0 overflow-hidden bg-panel"
        >
          <SessionViewShownActivity>
            {isShown && <SessionPanelTabStrip model={model} toolTabs={toolTabs} />}
          </SessionViewShownActivity>
          {showsTerminalStatus ? <TerminalStatusMessages terminals={model.terminals} /> : null}
          <SessionPanelBody model={model} toolTabs={toolTabs} isShown={isShown} />
        </Tabs>
      </TooltipProvider>
    </ShortcutScope>
  );
});

function SessionPanelBody({
  model,
  toolTabs,
  isShown,
}: {
  model: SessionPanelModel;
  toolTabs: ToolTabViews | undefined;
  isShown: boolean;
}): ReactElement {
  // A panel that slides out after its last tab closed keeps its empty area blank.
  const isEmpty = model.tabs.length === 0 && model.presence !== "closing";
  const isLoadingEmptyBottom = isEmpty && model.panel === "bottom" && model.terminals.isLoading;
  // The terminal host keeps a surface only while its model stays the same object.
  const surfaceModel = useMemo(
    () => (isShown || !model.isVisible ? model : { ...model, isVisible: false }),
    [isShown, model],
  );
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <SessionViewShownActivity>
        {isShown &&
          model.tabs.map((tab) => (
            <PanelTabContent
              // The preview tab keeps its view while it shows another file and when it is kept.
              key={tab.kind === "file" ? (tab.viewKey ?? tab.id) : tab.id}
              tab={tab}
              isSelected={tab.id === model.selectedTabId}
              model={model}
              toolTabs={toolTabs}
            />
          ))}
        {isShown && isEmpty && !isLoadingEmptyBottom ? (
          <PanelLauncher model={model} isSelected entryId={null} />
        ) : null}
        {isShown && isLoadingEmptyBottom ? (
          <p
            role="status"
            className="flex h-full items-center justify-center text-sm text-muted-foreground"
          >
            Loading terminals...
          </p>
        ) : null}
      </SessionViewShownActivity>
      <SessionTerminalSurface model={surfaceModel} />
    </div>
  );
}

function PanelTabContent({
  tab,
  isSelected,
  model,
  toolTabs,
}: {
  tab: ResolvedPanelTab;
  isSelected: boolean;
  model: SessionPanelModel;
  toolTabs: ToolTabViews | undefined;
}): ReactElement | null {
  if (tab.kind === "terminal") return null;
  const className = "h-full min-h-0 overflow-hidden data-[state=inactive]:hidden";
  const ids = tabLinkIds(model.tabIdBase, tab.id).content;
  if (tab.kind === "new_tab") {
    return (
      <TabsContent value={tab.id} {...ids} className={className}>
        <PanelLauncher model={model} isSelected={isSelected} entryId={tab.id} />
      </TabsContent>
    );
  }
  if (tab.kind === "file") {
    return (
      <TabsContent value={tab.id} {...ids} forceMount hidden={!isSelected} className={className}>
        <FileTabContent tab={tab} isSelected={isSelected} model={model} />
      </TabsContent>
    );
  }
  if (tab.kind === "side_chat" || tab.kind === "subagent") {
    return (
      <TabsContent value={tab.id} {...ids} className={className}>
        <SessionChildView tab={tab} />
      </TabsContent>
    );
  }
  const content =
    tab.kind === "browser"
      ? (model.browserTabView?.({
          tab,
          // A closed panel keeps its content mounted but hides it, so the page shows no surface.
          isShown: isSelected && model.presence !== "closed",
          addressFocusRequest: addressFocusRequestOf(model, tab),
        }) ?? null)
      : isToolTabKind(tab.kind) || isViewTabKind(tab.kind)
        ? (toolTabs?.[tab.kind]?.content ?? null)
        : null;
  if (PANEL_TAB_KIND_RULES[tab.kind].keepMounted) {
    return (
      <TabsContent value={tab.id} {...ids} forceMount hidden={!isSelected} className={className}>
        {content}
      </TabsContent>
    );
  }
  return (
    <TabsContent value={tab.id} {...ids} className={className}>
      {content}
    </TabsContent>
  );
}

/**
 * The launcher of the panel. Its file search reads files only while the launcher shows. The search
 * field of a New tab takes keyboard focus when the tab opens.
 */
function PanelLauncher({
  model,
  isSelected,
  entryId,
}: {
  model: SessionPanelModel;
  isSelected: boolean;
  /** The New tab entry, or null for the launcher of an empty panel. */
  entryId: string | null;
}): ReactElement {
  const focusRequest = useContentFocusRequest(model.contentFocus, entryId);
  const search: LauncherFileSearch = {
    isActive: isSelected && model.presence !== "closed",
    focusRequest,
    onFocusDone: model.contentFocus.done,
    onPickFile: model.onPickFile,
  };
  return (
    <SessionPanelLauncher
      tabs={model.tabs}
      entries={model.launcher}
      onPick={model.onPick}
      search={search}
    />
  );
}

/**
 * The view that the page gives for a file tab. A view of another owner, or a view from before a
 * Discard, never comes back, so the key holds the owner and the discard count.
 */
function FileTabContent({
  tab,
  isSelected,
  model,
}: {
  tab: FileTabEntry;
  isSelected: boolean;
  model: SessionPanelModel;
}): ReactElement | null {
  const fileTabs = useSessionFileTabs();
  const { ownerKey } = model;
  const discardCount = useFileTabDiscardCount(ownerKey);
  const focusRequest = useContentFocusRequest(model.contentFocus, tab.id);
  // Kept session views of one task share its file tabs. Only the shown view mounts the editors, so
  // one editor at a time shows the shared state of a file.
  const isViewShown = useSessionViewShown();
  // A workspace without a checkout on this computer has no files to show.
  const runnerId = fileTabs?.context.runnerId ?? null;
  if (!fileTabs || runnerId === null || ownerKey === null || !isViewShown) return null;
  return (
    <Fragment key={`${ownerKey}:${discardCount}`}>
      {fileTabs.renderView({
        runnerId,
        tab,
        ownerKey,
        isShown: isSelected && model.presence !== "closed",
        focusRequest,
        onFocusDone: model.contentFocus.done,
        onKeep: model.onKeepFile,
      })}
    </Fragment>
  );
}

/** The address bar focus request of a browser tab, or zero for any other tab. */
const addressFocusRequestOf = (model: SessionPanelModel, tab: ResolvedPanelTab): number =>
  tab.kind === "browser" && model.browserAddressFocus?.tabId === tab.entry.tabId
    ? model.browserAddressFocus.request
    : 0;

function SessionPanelTabStrip({ model, toolTabs }: SessionPanelProps): ReactElement {
  const shortcut = useShortcutLabel(model.panel === "bottom" ? "new-bottom-tab" : "new-right-tab");
  const shortcutActive = useSessionViewActive();
  const hostClient = useHostClient();
  const stripData: PanelDragData = { type: "strip", panel: model.panel };
  const { setNodeRef } = useDroppable({ id: `strip:${model.panel}`, data: stripData });
  const dropState = useSessionPanelMoves().dropState(model.panel);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const strip = scrollRef.current;
    if (!strip || !model.selectedTabId) return;
    const selected = strip.querySelector<HTMLElement>('[data-panel-tab][data-selected="true"]');
    if (!selected) return;
    // Only scroll the strip. Scrolling its ancestors can move the Back button off a narrow screen.
    const reveal = () => {
      const area = strip.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      if (tab.left < area.left || tab.width > area.width) strip.scrollLeft += tab.left - area.left;
      else if (tab.right > area.right) strip.scrollLeft += tab.right - area.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [model.selectedTabId]);
  const scrollEdges = useScrollEdges(scrollRef);
  const dropGaps = useDropGaps(model.panel, model.tabs);
  const panelName = PANEL_NAMES[model.panel];
  const controller = model.terminals.controller;
  const terminalRunnerId = model.terminals.runnerId;
  // The strip stays mounted with the hidden view, so the tooltip would show again on return.
  const [isAddTooltipOpen, setAddTooltipOpen] = useState(false);
  useOnSessionViewHide(() => setAddTooltipOpen(false));
  return (
    <div
      ref={setNodeRef}
      data-drop={dropState ?? undefined}
      className={cn(
        "flex h-9 shrink-0 items-center gap-1 border-b border-border bg-panel px-1",
        dropState === "accepted" && "bg-primary/5 ring-2 ring-primary/40 ring-inset",
        dropState === "rejected" &&
          "cursor-not-allowed bg-destructive/5 ring-2 ring-destructive/40 ring-inset",
      )}
    >
      {model.onHide || isChildPanelKind(model.activeKind) ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0 md:hidden"
          onClick={model.onHide ?? model.onCollapsed}
        >
          Back to workspace
        </Button>
      ) : null}
      <div
        ref={scrollRef}
        className="hide-scrollbar min-w-0 overflow-x-auto"
        style={{ maskImage: edgeFadeMask(scrollEdges) }}
        onWheel={(event) => {
          // A vertical wheel scrolls the tabs, as in browser tab strips.
          const strip = event.currentTarget;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) strip.scrollLeft += event.deltaY;
        }}
      >
        <SortableContext
          items={model.tabs.map((tab) => tab.id)}
          strategy={horizontalListSortingStrategy}
        >
          <TabsList
            aria-label={`${panelName[0]?.toUpperCase()}${panelName.slice(1)} tabs`}
            className={PANEL_TABS_LIST_CLASS_NAME}
          >
            {model.tabs.map((tab, index) => (
              <SessionPanelTab
                key={tab.id}
                tab={tab}
                panel={model.panel}
                dropGap={dropGaps[index] ?? 0}
                isSelected={tab.id === model.selectedTabId}
                view={
                  isToolTabKind(tab.kind) || isViewTabKind(tab.kind)
                    ? toolTabs?.[tab.kind]
                    : undefined
                }
                model={model}
              />
            ))}
          </TabsList>
        </SortableContext>
      </div>
      <Tooltip open={isAddTooltipOpen} onOpenChange={setAddTooltipOpen}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={`New tab in the ${panelName}`}
            onClick={model.onAddTab}
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={PANEL_TOOLTIP_SIDE}>
          New tab
          {shortcutActive && shortcut ? (
            <>
              {" "}
              <span className="ml-1 font-mono text-xs opacity-75">{shortcut}</span>
            </>
          ) : null}
        </TooltipContent>
      </Tooltip>
      {controller &&
        terminalRunnerId &&
        model.tabs.map((tab) =>
          tab.kind === "terminal" && tab.terminal.terminalId ? (
            <TerminalRestartButton
              key={tab.terminal.terminalId}
              runnerId={terminalRunnerId}
              summary={tab.terminal.summary}
              controller={controller}
              onRestart={hostClient.terminalRestart}
              isVisible={tab.id === model.selectedTabId}
            />
          ) : null,
        )}
      {dropState === "rejected" ? (
        <span role="status" className="sr-only">
          This tab cannot move to the {panelName}.
        </span>
      ) : null}
    </div>
  );
}

type ScrollEdges = { start: boolean; end: boolean };

/** Tells which ends of a horizontal scroll area have hidden content. */
function useScrollEdges(scrollRef: RefObject<HTMLDivElement | null>): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>({ start: false, end: false });
  useLayoutEffect(() => {
    const strip = scrollRef.current;
    if (!strip) return;
    const update = (): void => {
      const start = strip.scrollLeft > 0;
      const end = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setEdges((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(strip);
    if (strip.firstElementChild) resize.observe(strip.firstElementChild);
    return () => {
      strip.removeEventListener("scroll", update);
      resize.disconnect();
    };
  }, [scrollRef]);
  return edges;
}

const FADE = "1.25rem";

const edgeFadeMask = ({ start, end }: ScrollEdges): string | undefined => {
  if (!start && !end) return undefined;
  const from = start ? `transparent, black ${FADE}` : "black";
  const to = end ? `black calc(100% - ${FADE}), transparent` : "black";
  return `linear-gradient(to right, ${from}, ${to})`;
};

const DROP_GAP_TRANSITION = `transform 180ms ${MOTION_EASE_OUT}`;

const dropGapTransform = (gap: number): string | undefined =>
  gap > 0 ? `translateX(${gap}px)` : undefined;

/**
 * The space that opens in front of each tab while a tab from the other panel hovers over the strip,
 * so the user sees where it lands.
 */
function useDropGaps(panel: PanelId, tabs: readonly ResolvedPanelTab[]): readonly number[] {
  const marker = useSessionPanelMoves().dropMarker(panel);
  const { active } = useDndContext();
  const width = active?.rect.current.initial?.width ?? 0;
  const targetIndex = marker ? tabs.findIndex((tab) => tab.id === marker.id) : -1;
  if (!marker || targetIndex < 0 || width === 0) return tabs.map(() => 0);
  const insertIndex = marker.position === "after" ? targetIndex + 1 : targetIndex;
  // The gap is the dragged tab plus the strip gap of 0.25rem.
  return tabs.map((_tab, index) => (index >= insertIndex ? width + 4 : 0));
}

const tabViewPresentation = (
  tab: ResolvedPanelTab,
  view: ToolTabView | undefined,
): PanelTabPresentation => {
  const presentation = panelTabPresentation(tab);
  return {
    ...presentation,
    label: view?.label ?? presentation.label,
    icon: view?.icon ?? presentation.icon,
    ariaLabel: view?.label ?? presentation.ariaLabel,
  };
};

type SessionPanelTabProps = {
  tab: ResolvedPanelTab;
  panel: PanelId;
  isSelected: boolean;
  view: ToolTabView | undefined;
  model: SessionPanelModel;
  dropGap: number;
};

function SessionPanelTab(props: SessionPanelTabProps) {
  return props.tab.kind === "subagent" ? (
    <SubagentPanelTab {...props} tab={props.tab} />
  ) : (
    <PanelTab {...props} />
  );
}

function SubagentPanelTab({
  tab,
  ...props
}: SessionPanelTabProps & { tab: Extract<ResolvedPanelTab, { kind: "subagent" }> }) {
  const row = useLiveNativeRow(tab.row);
  return <PanelTab {...props} tab={{ ...tab, row }} />;
}

function PanelTab({
  tab,
  panel,
  isSelected,
  view,
  model,
  dropGap,
}: SessionPanelTabProps): ReactElement {
  const tabData: PanelDragData = { type: "tab", panel };
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
    data: tabData,
    transition: horizontalTabSortTransition,
  });
  const presentation = tabViewPresentation(tab, view);
  const hasUnsavedEdits = useTabHasUnsavedEdits(model.ownerKey, tab);
  const shortcutOwner = useRef<HTMLDivElement>(null);
  const menuRef = useShortcutPortalOwner(shortcutOwner, () => setMenuOpen(false));
  const setTabRef = useCallback(
    (element: HTMLDivElement | null) => {
      shortcutOwner.current = isSelected ? element : null;
      setNodeRef(element);
    },
    [setNodeRef, isSelected],
  );
  // The strip stays mounted with the hidden view, so an open menu would show again and take
  // keyboard focus when the user returns to the session.
  const [isMenuOpen, setMenuOpen] = useState(false);
  useOnSessionViewHide(() => setMenuOpen(false));
  return (
    <ContextMenu open={isMenuOpen} onOpenChange={setMenuOpen}>
      <ContextMenuTrigger asChild>
        <div
          ref={setTabRef}
          data-panel-tab
          data-selected={isSelected ? "true" : "false"}
          data-dragging={isDragging ? "true" : "false"}
          className={cn(
            panelTabClassName(isSelected),
            "touch-none",
            // The label of a tab for one item, such as a command, is narrower, so the kind tabs
            // beside it keep their labels.
            view?.label ? "max-w-40" : "max-w-48",
            isDragging && "opacity-0",
          )}
          style={{
            transform: CSS.Transform.toString(transform) ?? dropGapTransform(dropGap),
            transition: transition ?? DROP_GAP_TRANSITION,
          }}
          {...listeners}
          onDoubleClick={() => keepPreviewFile(tab, model)}
        >
          <SessionPanelTabTrigger
            entryId={tab.id}
            idBase={model.tabIdBase}
            presentation={presentation}
            view={view}
            isSelected={isSelected}
            tooltipSide={TAB_TOOLTIP_SIDES[panel]}
            hasUnsavedEdits={hasUnsavedEdits}
          />
          <SessionPanelTabCloseButton
            label={presentation.label}
            isSelected={isSelected}
            isClosing={tab.kind === "terminal" && terminalTabLifecycle(tab.terminal) === "closing"}
            onClose={() => model.onClose(tab.id)}
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent ref={menuRef}>
        <SessionPanelTabMenuItems tab={tab} panel={panel} isSelected={isSelected} model={model} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A double-click on the label of a preview tab keeps it. */
const keepPreviewFile = (tab: ResolvedPanelTab, model: SessionPanelModel): void => {
  if (tab.kind === "file" && tab.isPreview) model.onKeepFile(tab.id);
};

function SessionPanelTabMenuItems({
  tab,
  panel,
  isSelected,
  model,
}: {
  tab: ResolvedPanelTab;
  panel: PanelId;
  isSelected: boolean;
  model: SessionPanelModel;
}): ReactElement {
  const otherPanel = OTHER_PANEL[panel];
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
  if (tab.kind === "browser") return <BrowserTabMenuItems url={tab.tab?.url ?? null} />;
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
function BrowserTabMenuItems({ url }: { url: string | null }): ReactElement {
  const openExternalUrl = useOpenExternalUrl();
  const { copyToClipboard } = useCopyToClipboard({ successMessage: "URL copied" });
  const pageUrl = url !== null && isBrowserNavigableUrl(url) ? url : null;
  return (
    <>
      <ContextMenuItem
        disabled={pageUrl === null}
        onSelect={() => {
          if (pageUrl === null) return;
          void openExternalUrl(pageUrl).catch((cause: unknown) =>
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

const PROMPTS_DESCRIPTION = "waits for your answer";

/** Tells whether the file of a file tab has unsaved edits. Other tabs have none. */
const useTabHasUnsavedEdits = (ownerKey: string | null, tab: ResolvedPanelTab): boolean =>
  useFileTabHasUnsavedEdits(
    ownerKey,
    tab.kind === "file" ? taskExecutionSelectedFileKey(tab.file) : null,
  );

function SessionPanelTabTrigger({
  entryId,
  idBase,
  presentation,
  view,
  isSelected,
  tooltipSide,
  hasUnsavedEdits,
}: {
  entryId: string;
  /** The ID base of the panel. A terminal content renders under another `Tabs` root. */
  idBase: string;
  presentation: PanelTabPresentation;
  view: ToolTabView | undefined;
  isSelected: boolean;
  /** The tooltip never opens below the tab row, over the page of the panel. */
  tooltipSide: "left" | "top";
  /** The file of the tab has unsaved edits. */
  hasUnsavedEdits: boolean;
}): ReactElement {
  const labelRef = useRef<HTMLSpanElement | null>(null);
  // The tooltip shows the full label when the tab cuts it off, and it always shows a tooltip text
  // such as a page URL. It stays mounted, so the tab keeps its focus when its label changes.
  const [isTooltipOpen, setTooltipOpen] = useState(false);
  // The tab stays mounted with the hidden view, so an open tooltip would show again on return.
  useOnSessionViewHide(() => setTooltipOpen(false));
  const onTooltipOpenChange = (open: boolean): void => {
    const label = labelRef.current;
    const isLabelCut = label !== null && label.scrollWidth > label.clientWidth;
    setTooltipOpen(open && (presentation.tooltip !== null || isLabelCut));
  };
  // A selected tab shows its prompts in its content, so only another tab needs the mark.
  const showsPromptMark = presentation.hasPrompts && !isSelected;
  const profiles = useHostRuntimeProfiles();
  const runtimeLabel =
    presentation.child && resolveSessionProfileBadge({ ...presentation.child, profiles }).ariaLabel;
  const baseAriaLabel = [view?.ariaLabel ?? presentation.ariaLabel, runtimeLabel]
    .filter(Boolean)
    .join(", ");
  const ariaLabel = hasUnsavedEdits ? `${baseAriaLabel}, unsaved changes` : baseAriaLabel;
  const trigger = (
    <TabsTrigger
      value={entryId}
      {...tabLinkIds(idBase, entryId).trigger}
      aria-label={showsPromptMark ? `${ariaLabel}, ${PROMPTS_DESCRIPTION}` : ariaLabel}
      className={cn(PANEL_TAB_TRIGGER_CLASS_NAME, "pr-7")}
    >
      <PanelTabIcon presentation={presentation} showsPromptMark={showsPromptMark}>
        {view?.indicator}
      </PanelTabIcon>
      <span ref={labelRef} className={cn("min-w-0 truncate", presentation.isPreview && "italic")}>
        {presentation.label}
        {presentation.detail ? (
          <span className="ml-1.5 font-normal text-muted-foreground">{presentation.detail}</span>
        ) : null}
      </span>
      {hasUnsavedEdits ? (
        <span
          aria-hidden="true"
          data-panel-tab-mark="unsaved"
          className="size-1.5 shrink-0 rounded-full bg-foreground"
        />
      ) : null}
      {presentation.badge ? <PanelTabBadgeView badge={presentation.badge} /> : null}
    </TabsTrigger>
  );
  if (presentation.child) return trigger;
  return (
    <Tooltip open={isTooltipOpen} onOpenChange={onTooltipOpenChange}>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side={tooltipSide} className="max-w-80 break-words">
        {presentation.label}
        {presentation.isPreview ? <span className="opacity-80"> (preview)</span> : null}
        {presentation.tooltip ? (
          <span className="block whitespace-pre-line opacity-80">{presentation.tooltip}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

function SessionPanelTabCloseButton({
  label,
  isSelected,
  isClosing,
  onClose,
}: {
  label: string;
  isSelected: boolean;
  isClosing: boolean;
  onClose: () => void;
}): ReactElement {
  return (
    <ShortcutButton
      shortcutId={isSelected ? "close-panel-tab" : undefined}
      type="button"
      size="icon"
      variant="ghost"
      aria-label={`Close ${label}`}
      aria-busy={isClosing}
      disabled={isClosing}
      className={cn(
        "absolute right-1 size-5 rounded-sm text-muted-foreground opacity-0 hover:bg-background/70 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
        (isSelected || isClosing) && "opacity-100",
      )}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {isClosing ? (
        <Loader2 className="size-3 animate-spin" aria-hidden="true" />
      ) : (
        <X className="size-3" aria-hidden="true" />
      )}
    </ShortcutButton>
  );
}
