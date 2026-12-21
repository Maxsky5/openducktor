import { useChildTabs } from "./session-child-tabs";
import { SessionChildRows } from "./session-child-list";
import type { ResolvedPanelTab } from "./session-panel-layout";
import { ArrowRight } from "lucide-react";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { useShortcutTitle } from "@/features/shortcuts/shortcut-controls";
import { type ReactElement, useId } from "react";
import { FileSearch } from "@/features/file-tabs/file-search";
import { useSessionFileTabs } from "@/features/file-tabs/session-file-tabs-context";
import { Button } from "@/components/ui/button";
import { PANEL_TAB_KIND_RULES, type PanelTabKind } from "./panel-tab-kinds";
import type { PanelLauncherEntry } from "./use-session-panels";

/** The file search of a launcher. A page without file tabs gives none. */
export type LauncherFileSearch = {
  isActive: boolean;
  focusRequest: number;
  onFocusDone: () => void;
  onPickFile: (file: ChatLinkedFile) => void;
};

/**
 * Shows a file search, and one card for each tab kind that a panel can open now, with the recovery
 * of a blocked card. The search results replace the cards while the search field has text.
 */
export function SessionPanelLauncher({
  tabs,
  entries,
  onPick,
  search,
}: {
  tabs?: readonly ResolvedPanelTab[] | undefined;
  entries: readonly PanelLauncherEntry[];
  onPick: (kind: PanelTabKind) => void;
  search: LauncherFileSearch;
}): ReactElement {
  const fileTabs = useSessionFileTabs();
  const cards = <SessionPanelLauncherCards tabs={tabs} entries={entries} onPick={onPick} />;
  return (
    <section aria-label="Open a tab" className="h-full min-h-0 bg-panel">
      {fileTabs ? (
        <FileSearch context={fileTabs.context} {...search}>
          {cards}
        </FileSearch>
      ) : (
        <div className="h-full overflow-y-auto">{cards}</div>
      )}
    </section>
  );
}

function SessionPanelLauncherCards({
  tabs,
  entries,
  onPick,
}: {
  tabs?: readonly ResolvedPanelTab[] | undefined;
  entries: readonly PanelLauncherEntry[];
  onPick: (kind: PanelTabKind) => void;
}): ReactElement {
  const child = useChildTabs();
  const closed =
    child?.sideChats.rows.filter(
      (row) => !tabs?.some((tab) => tab.kind === "side_chat" && tab.sideChatId === row.sideChat.id),
    ) ?? [];
  return (
    <div className="p-4">
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">All tabs that this panel can show are open.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
          {entries.map((entry) => (
            <li key={entry.kind}>
              <SessionPanelLauncherCard entry={entry} onPick={onPick} />
              {entry.recovery ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={entry.recovery.disabled}
                  onClick={entry.recovery.onRun}
                >
                  {entry.recovery.label}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {entries.some((entry) => entry.kind === "side_chat") && (
        <SessionChildRows title="Side chats" rows={closed} onOpen={child?.open} />
      )}
    </div>
  );
}

function SessionPanelLauncherCard({
  entry,
  onPick,
}: {
  entry: PanelLauncherEntry;
  onPick: (kind: PanelTabKind) => void;
}): ReactElement {
  const id = useId();
  const rule = PANEL_TAB_KIND_RULES[entry.kind];
  const title = useShortcutTitle(
    entry.kind === "side_chat" || entry.kind === "subagents" ? undefined : `panel:${entry.kind}`,
    rule.label,
    entry.disabledReason === null,
  );
  const Icon = rule.icon;
  return (
    <button
      title={title}
      type="button"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-description`}
      className="group relative flex h-full w-full items-center gap-3.5 rounded-xl border border-border bg-muted/20 py-3.5 pr-10 pl-3.5 text-left transition-[background-color,border-color,scale] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none enabled:hover:border-selected-accent/40 enabled:hover:bg-muted/50 enabled:active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:enabled:active:scale-100"
      disabled={entry.disabledReason !== null}
      onClick={() => onPick(entry.kind)}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border ring-inset transition-colors duration-150 group-enabled:group-hover:text-selected-accent group-enabled:group-hover:ring-selected-accent/30">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-medium text-foreground">
          {rule.label}
        </span>
        <span id={`${id}-description`} className="text-xs leading-relaxed text-muted-foreground">
          {entry.disabledReason ?? rule.description}
        </span>
      </span>
      <ArrowRight
        className="absolute right-3.5 size-4 -translate-x-1 text-muted-foreground opacity-0 transition-[opacity,translate] duration-150 ease-out group-focus-visible:translate-x-0 group-focus-visible:opacity-100 group-enabled:group-hover:translate-x-0 group-enabled:group-hover:opacity-100 motion-reduce:translate-x-0"
        aria-hidden="true"
      />
    </button>
  );
}
