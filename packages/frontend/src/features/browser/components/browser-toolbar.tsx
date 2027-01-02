import type { RunnerSummary, ShortcutActionId } from "@openducktor/contracts";
import { runnerCaption } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { ShortcutScope, ShortcutText } from "@/features/shortcuts/shortcut-controls";
import {
  BROWSER_BLANK_URL,
  type BrowserNavigation,
  type BrowserTabSummary,
  type BrowserViewport,
} from "@openducktor/contracts";

import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CodeXml,
  Download,
  ExternalLink,
  type LucideIcon,
  MessageSquareText,
  Monitor,
  Proportions,
  RotateCw,
  SlidersHorizontal,
  SquareDashedMousePointer,
  X,
} from "lucide-react";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { useRef, type ReactElement, type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import {
  BROWSER_ADDRESS_INPUT_CLASS_NAME,
  BROWSER_ADDRESS_PLACEHOLDER,
  BrowserAddressBar,
} from "./browser-address-bar";
import { browserViewportLabel } from "../browser-page-geometry";
import { BrowserPageSizeMenu } from "./browser-page-size-menu";

/** The tools of an Electron tab: site settings, annotations, sharing, DevTools, and downloads. */
export type BrowserPageTools = {
  supportsDevTools: boolean;
  preview?: (() => void) | undefined;
  openExternal?: (() => void) | undefined;
  pickerActive: boolean;
  /** The pending annotations of the tab owner. */
  annotationCount: number;
  /** The annotation list. The popover mounts it only while it is open. */
  annotationsContent: ReactNode;
  /** The site menu. The popover mounts it only while it is open. */
  siteMenuContent: ReactNode;
  /** The downloads menu, or null to hide the downloads button. */
  downloadsContent: ReactNode | null;
  onTogglePicker: () => void;
  /** A rejected promise shows its message under the toolbar. */
  onSetShared: (shared: boolean) => Promise<void>;
  /** Sets the page size, or clears it with null. A rejected promise shows under the toolbar. */
  onSetViewport: (viewport: BrowserViewport | null) => Promise<void>;
  /** True while the docked DevTools of the tab show. */
  devToolsOpen: boolean;
  onToggleDevTools: () => void;
};

export type BrowserToolbarProps = {
  tab: BrowserTabSummary | null;
  /** When it changes to a value above zero, the address bar takes focus and selects its text. */
  addressFocusRequest: number;
  /** A rejected promise shows its message under the toolbar. */
  onNavigate: (navigation: BrowserNavigation) => Promise<void>;
  /** Moves the keyboard focus into the page on F6 in the address bar, or null. */
  onFocusPage: (() => void) | null;
  /** Runs after Enter loads a typed address. It moves the focus into the page, as in a browser. */
  onAddressLoad: () => void;
  /**
   * The tools of an Electron tab, or null for a web runner tab. A web runner page uses the
   * permissions, downloads, and DevTools of this browser, and agents cannot use it.
   */
  tools: BrowserPageTools | null;
  /** The runner that serves a page which this computer draws. An icon before the address shows it. */
  servedBy?: RunnerSummary | undefined;
};

type ToolbarError = {
  message: string;
  /** True when the message is about the typed address. */
  invalidAddress: boolean;
  /** The page URL when the error happened. A new page URL hides the error. */
  url: string;
};

const ICON_BUTTON_CLASS_NAME = "size-7 shrink-0 text-muted-foreground hover:text-foreground";
const PRESSED_CLASS_NAME =
  "aria-pressed:bg-info-hover aria-pressed:text-info-surface-foreground aria-pressed:hover:bg-info-surface-hover";

function useBrowserToolbarShortcuts(
  tab: BrowserTabSummary | null,
  tools: BrowserPageTools | null,
  navigate: (navigation: BrowserNavigation) => void,
  showError: (cause: unknown) => void,
) {
  const root = useRef<HTMLDivElement>(null);
  const shortcutOwner = useLocalShortcuts(
    root,
    [
      {
        id: "browser-back" as const,
        run: () => navigate({ kind: "back" }),
        disabledReason: tab?.canGoBack ? null : "No previous page.",
      },
      {
        id: "browser-forward" as const,
        run: () => navigate({ kind: "forward" }),
        disabledReason: tab?.canGoForward ? null : "No next page.",
      },
      {
        id: "browser-reload" as const,
        disabledReason: tab ? null : "Open a page first.",
        run: () => navigate({ kind: "reload" }),
      },
      {
        id: "browser-stop" as const,
        run: () => navigate({ kind: "stop" }),
        disabledReason: tab?.loading ? null : "The page is not loading.",
      },
      {
        id: "browser-address" as const,
        run: () => root.current?.querySelector<HTMLInputElement>("input")?.focus(),
      },
      {
        id: "browser-devtools" as const,
        run: () => tools?.onToggleDevTools(),
        disabledReason: tools?.supportsDevTools ? null : "Developer tools are unavailable.",
      },
      {
        id: "browser-picker" as const,
        run: () => tools?.onTogglePicker(),
        disabledReason: tools ? null : "The element picker is unavailable.",
      },
      {
        id: "browser-share" as const,
        run: () => {
          void tools?.onSetShared(!tab?.shared).catch(showError);
        },
        disabledReason: tools ? null : "Sharing is unavailable.",
      },
      ...(
        [
          ["browser-downloads", "Downloads"],
          ["browser-permissions", "Site settings"],
        ] as const
      ).map(([id, label]) => ({
        id,
        label,
        run: () =>
          root.current?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click(),
        disabledReason: tools ? null : "Browser tools are unavailable.",
      })),
    ],
    '[data-testid="browser-tab-view"]',
  );
  return { root, shortcutOwner };
}

/** The controls of a browser tab: navigation, address bar, annotations, sharing, and tools. */
export function BrowserToolbar({
  tab,
  addressFocusRequest,
  onNavigate,
  onFocusPage,
  onAddressLoad,
  tools,
  servedBy,
}: BrowserToolbarProps): ReactElement {
  const [storedError, setStoredError] = useState<ToolbarError | null>(null);
  const errorId = useId();
  const url = tab?.url ?? BROWSER_BLANK_URL;
  const error = storedError?.url === url ? storedError : null;

  const showError = (cause: unknown): void => {
    setStoredError({ message: errorMessage(cause), invalidAddress: false, url });
  };

  const navigate = (navigation: BrowserNavigation): void => {
    setStoredError(null);
    void onNavigate(navigation).catch(showError);
  };

  const { root, shortcutOwner } = useBrowserToolbarShortcuts(tab, tools, navigate, showError);

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <TooltipProvider>
        <div
          ref={root}
          className="@container/browser-toolbar flex shrink-0 flex-col border-b border-border bg-card"
        >
          <div
            role="group"
            aria-label="Browser controls"
            // The icon buttons have their own room, and the address field keeps room at the end.
            className="flex h-9 items-center gap-0.5 pl-1 pr-2"
          >
            <ToolbarButton
              shortcutId="browser-back"
              icon={ArrowLeft}
              label="Back"
              disabled={!tab?.canGoBack}
              onClick={() => navigate({ kind: "back" })}
            />
            <ToolbarButton
              shortcutId="browser-forward"
              icon={ArrowRight}
              label="Forward"
              disabled={!tab?.canGoForward}
              onClick={() => navigate({ kind: "forward" })}
            />
            {tab?.loading ? (
              <ToolbarButton
                shortcutId="browser-stop"
                icon={X}
                label="Stop"
                onClick={() => navigate({ kind: "stop" })}
              />
            ) : (
              <ToolbarButton
                shortcutId="browser-reload"
                icon={RotateCw}
                label="Reload"
                disabled={!tab}
                onClick={() => navigate({ kind: "reload" })}
              />
            )}
            {tools?.siteMenuContent ? (
              <ToolbarPopoverButton
                shortcutId="browser-permissions"
                icon={SlidersHorizontal}
                label="Site settings"
                align="start"
              >
                {tools.siteMenuContent}
              </ToolbarPopoverButton>
            ) : null}
            <BrowserAddressBar
              url={url}
              icon={servedBy ? <ServedByIcon runner={servedBy} /> : null}
              focusRequest={addressFocusRequest}
              onFocusPage={onFocusPage}
              errorId={error ? errorId : null}
              invalid={error?.invalidAddress ?? false}
              onError={(message) =>
                setStoredError(message ? { message, invalidAddress: true, url } : null)
              }
              onSubmit={(url) => {
                navigate({ kind: "address", address: url });
                onAddressLoad();
              }}
            />
            {tools && tab ? (
              <PageTools
                tab={tab}
                tools={tools}
                onStart={() => setStoredError(null)}
                onError={showError}
              />
            ) : null}
          </div>
          {error ? (
            <p id={errorId} role="alert" className="px-2 pb-1.5 text-xs text-destructive">
              {error.message}
            </p>
          ) : null}
        </div>
      </TooltipProvider>
    </ShortcutScope>
  );
}

/** Tells a loopback page of a runner from a page of this computer, which has the same address. */
function ServedByIcon({ runner }: { runner: RunnerSummary }): ReactElement {
  const text =
    runner.status === "online"
      ? `Served by ${runner.displayName}, drawn by this computer`
      : runnerCaption(runner);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={text} className="inline-flex text-muted-foreground">
          <RunnerIcon status={runner.status} />
        </span>
      </TooltipTrigger>
      <TooltipContent side={TOOLBAR_TOOLTIP_SIDE}>{text}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The toolbar of a tab before its host summary comes. It has the layout of the toolbar of a new
 * tab and takes no input, so the real toolbar replaces it without a visible change.
 */
export function BrowserToolbarPlaceholder(): ReactElement {
  return (
    <div className="flex shrink-0 flex-col border-b border-border bg-card" inert>
      <div className="flex h-9 items-center gap-0.5 pl-1 pr-2">
        <PlaceholderButton icon={ArrowLeft} disabled />
        <PlaceholderButton icon={ArrowRight} disabled />
        <PlaceholderButton icon={RotateCw} disabled={false} />
        <Input
          readOnly
          aria-label="Address"
          placeholder={BROWSER_ADDRESS_PLACEHOLDER}
          className={BROWSER_ADDRESS_INPUT_CLASS_NAME}
        />
      </div>
    </div>
  );
}

function PlaceholderButton({
  icon: Icon,
  disabled,
}: {
  icon: LucideIcon;
  disabled: boolean;
}): ReactElement {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      disabled={disabled}
      className={ICON_BUTTON_CLASS_NAME}
    >
      <Icon className="size-4" aria-hidden="true" />
    </Button>
  );
}

/** The tools after the address bar of an Electron tab. */
function PageTools({
  tab,
  tools,
  onStart,
  onError,
}: {
  tab: BrowserTabSummary;
  tools: BrowserPageTools;
  /** A tool action starts, so an older toolbar error goes away. */
  onStart: () => void;
  onError: (cause: unknown) => void;
}): ReactElement {
  const [isSharing, setIsSharing] = useState(false);
  const { annotationCount } = tools;

  const toggleShared = async (): Promise<void> => {
    onStart();
    setIsSharing(true);
    try {
      await tools.onSetShared(!tab.shared);
    } catch (cause) {
      onError(cause);
    } finally {
      setIsSharing(false);
    }
  };

  const setViewport = (viewport: BrowserViewport | null): void => {
    onStart();
    void tools.onSetViewport(viewport).catch(onError);
  };

  return (
    <>
      {/* A popup window page follows its own window, so it has no page size. */}
      {tab.surface === "panel" && <PageSizeMenu viewport={tab.viewport} onChoose={setViewport} />}
      <ToolbarButton
        shortcutId="browser-picker"
        icon={SquareDashedMousePointer}
        label="Annotate"
        tooltip={tools.pickerActive ? "Stop annotating (Esc)" : "Annotate page elements"}
        pressed={tools.pickerActive}
        onClick={tools.onTogglePicker}
      />
      <ToolbarPopoverButton
        icon={MessageSquareText}
        label={
          annotationCount > 0 ? `Pending annotations: ${annotationCount}` : "Pending annotations"
        }
        align="end"
        count={annotationCount}
        contentClassName="w-96"
      >
        {tools.annotationsContent}
      </ToolbarPopoverButton>
      <SharingControl tab={tab} isSharing={isSharing} onToggle={() => void toggleShared()} />
      {tools.preview && (
        <ToolbarButton icon={Monitor} label="Open local preview" onClick={tools.preview} />
      )}
      {tools.openExternal ? (
        <ToolbarButton
          icon={ExternalLink}
          label="Open in system browser"
          onClick={tools.openExternal}
        />
      ) : null}
      {tools.supportsDevTools ? (
        <ToolbarButton
          shortcutId="browser-devtools"
          icon={CodeXml}
          label="DevTools"
          tooltip={tools.devToolsOpen ? "Hide DevTools" : "Show DevTools"}
          pressed={tools.devToolsOpen}
          onClick={tools.onToggleDevTools}
        />
      ) : null}
      {tools.downloadsContent !== null ? (
        <ToolbarPopoverButton
          shortcutId="browser-downloads"
          icon={Download}
          label="Downloads"
          align="end"
          activity={tab.downloads.some((download) => download.state === "in_progress")}
        >
          {tools.downloadsContent}
        </ToolbarPopoverButton>
      ) : null}
    </>
  );
}

/**
 * The toolbar tooltips open above the toolbar, over the panel tabs. Below, they would cover the
 * native page, which then hides behind a fresh snapshot on each hover.
 */
const TOOLBAR_TOOLTIP_SIDE = "top";

/** A toolbar button that opens a menu or a popover, with room for a short text after its icon. */
const MENU_TRIGGER_CLASS =
  "h-7 min-w-7 shrink-0 gap-1 px-1.5 text-muted-foreground hover:text-foreground";

/**
 * The page size of the tab. The button shows the size while the tab has one. The user and the
 * agents write the same value, so the button follows an agent change at once.
 */
function PageSizeMenu({
  viewport,
  onChoose,
}: {
  viewport: BrowserViewport | null;
  onChoose: (viewport: BrowserViewport | null) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <ToolbarPopoverButton
      icon={Proportions}
      label="Page size"
      text={viewport === null ? null : browserViewportLabel(viewport)}
      align="end"
      open={open}
      onOpenChange={setOpen}
      contentClassName="w-72"
    >
      <BrowserPageSizeMenu
        viewport={viewport}
        onChoose={(next) => {
          setOpen(false);
          onChoose(next);
        }}
      />
    </ToolbarPopoverButton>
  );
}

/** Share with agents for a user tab, and the agent badge for an agent tab. */
function SharingControl({
  tab,
  isSharing,
  onToggle,
}: {
  tab: BrowserTabSummary;
  isSharing: boolean;
  onToggle: () => void;
}): ReactElement {
  if (tab.createdBy !== "user") return <AgentBadge />;
  return (
    <ToolbarButton
      shortcutId="browser-share"
      icon={Bot}
      label="Share with agents"
      tooltip={
        tab.shared ? "Agents can use this tab. Click to stop sharing." : "Let agents use this tab."
      }
      pressed={tab.shared}
      disabled={isSharing}
      onClick={onToggle}
    />
  );
}

function ToolbarButton({
  shortcutId,
  icon: Icon,
  label,
  tooltip,
  pressed,
  disabled,
  onClick,
}: {
  shortcutId?: ShortcutActionId;
  icon: LucideIcon;
  /** The accessible name. The tooltip shows it unless `tooltip` is set. */
  label: string;
  tooltip?: string;
  /** Makes the button a toggle with this state. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
          className={cn(ICON_BUTTON_CLASS_NAME, PRESSED_CLASS_NAME)}
          onClick={onClick}
        >
          <Icon className="size-4" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={TOOLBAR_TOOLTIP_SIDE}>
        {shortcutId ? (
          <ShortcutText id={shortcutId} available={!disabled}>
            {tooltip ?? label}
          </ShortcutText>
        ) : (
          (tooltip ?? label)
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function ToolbarPopoverButton({
  shortcutId,
  icon: Icon,
  label,
  align,
  text = null,
  count = 0,
  activity = false,
  open,
  onOpenChange,
  contentClassName,
  children,
}: {
  shortcutId?: ShortcutActionId;
  icon: LucideIcon;
  label: string;
  align: "start" | "end";
  /** A short text after the icon, such as the current value. */
  text?: string | null;
  /** Shows a count next to the icon when it is above zero. */
  count?: number;
  /** Shows a mark over the icon, such as for a download in progress. */
  activity?: boolean;
  /** Set both to close the popover from its content, such as after a choice. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  contentClassName?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={label}
              className={cn("relative", MENU_TRIGGER_CLASS)}
            >
              <Icon className="size-4" aria-hidden="true" />
              {/* A narrow toolbar keeps its room for the address. The popover shows the value too. */}
              {text === null ? null : (
                <span className="text-[11px] font-medium tabular-nums @max-[32rem]/browser-toolbar:hidden">
                  {text}
                </span>
              )}
              {count > 0 ? (
                <span
                  aria-hidden="true"
                  className="rounded-full bg-sky-300 px-1.5 text-[10px] leading-4 font-semibold text-neutral-950 tabular-nums"
                >
                  {count}
                </span>
              ) : null}
              {activity ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-info-accent motion-safe:animate-pulse"
                />
              ) : null}
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side={TOOLBAR_TOOLTIP_SIDE}>
          <ShortcutText id={shortcutId}>{label}</ShortcutText>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align={align}
        aria-label={label}
        className={cn(
          "max-h-[min(32rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto p-0",
          contentClassName,
        )}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

function AgentBadge(): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-sm bg-info-surface px-1.5 text-[11px] font-medium text-info-surface-foreground ring-1 ring-info-border/40 ring-inset">
          <Bot className="size-3" aria-hidden="true" />
          Agent
        </span>
      </TooltipTrigger>
      <TooltipContent side={TOOLBAR_TOOLTIP_SIDE}>
        An agent opened this tab. Agents can use it.
      </TooltipContent>
    </Tooltip>
  );
}
