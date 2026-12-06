import type { PullRequestSearchItem } from "@openducktor/contracts";
import {
  PULL_REQUEST_PICKER_TEXT,
  type PullRequestPickerState,
  pullRequestPickerNoticeText,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { PULL_REQUEST_STATE_LABELS } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { LoaderCircle } from "lucide-react";
import {
  PULL_REQUEST_STATE_ICON_CLASS_NAMES,
  PULL_REQUEST_STATE_ICONS,
} from "@/components/features/pull-request-state-icon";
import {
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
  useRef,
} from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { AgentChatComposerMenu, AgentChatComposerMenuRow } from "./agent-chat-composer-menu";
import { getComposerPopupOptionId } from "./agent-chat-composer-menu-state";

/**
 * The editor and the notice actions of the picker form one focus group. The picker stays open
 * while the focus moves inside the group. A focus outside the group closes it, as a click outside
 * does, and the picker opens again when the focus comes back to the `#` text, such as after Open
 * Settings. Escape on an action dismisses it until the caret leaves the `#` text, as Escape in
 * the editor does, and returns the focus to the editor.
 */
export const usePullRequestMenuFocus = (
  editorRef: RefObject<HTMLElement | null>,
  { close, dismiss }: { close: () => void; dismiss: () => void },
) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const inMenu = (target: EventTarget | null): boolean =>
    target instanceof Node && menuRef.current?.contains(target) === true;
  return {
    menuRef,
    onEditorBlur: (event: FocusEvent<HTMLElement>): void => {
      if (!inMenu(event.relatedTarget)) close();
    },
    onMenuBlur: (event: FocusEvent<HTMLElement>): void => {
      if (event.relatedTarget === editorRef.current || inMenu(event.relatedTarget)) return;
      close();
    },
    onMenuEscape: (event: KeyboardEvent<HTMLElement>): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss();
      editorRef.current?.focus();
    },
  };
};

/** A notice button keeps the focus in the editor, so the picker stays open until the action runs. */
const keepEditorFocus = (event: PointerEvent): void => event.preventDefault();

function OpenGitSettingsButton({ repositoryPath }: { repositoryPath: string }): ReactElement {
  const { openSettings } = useSettingsModal();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 shrink-0 px-2"
      onPointerDown={keepEditorFocus}
      onClick={() => openSettings({ deepLink: { kind: "repository-git", repositoryPath } })}
    >
      {PULL_REQUEST_PICKER_TEXT.openSettings}
    </Button>
  );
}

function PullRequestNotice({
  picker,
  repositoryPath,
}: {
  picker: Exclude<PullRequestPickerState, { kind: "pending" | "results" }>;
  repositoryPath: string;
}): ReactElement {
  const text = pullRequestPickerNoticeText(picker);
  const isError = picker.kind === "read_failed" || picker.kind === "provider_unavailable";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={cn(
        "flex items-center justify-between gap-2 px-3 py-2 text-sm",
        isError ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        {picker.kind === "loading" ? <LoaderCircle className="size-4 animate-spin" /> : null}
        <span className="min-w-0">{text}</span>
      </span>
      {picker.kind === "setup_required" ? (
        <OpenGitSettingsButton repositoryPath={repositoryPath} />
      ) : null}
      {picker.kind === "read_failed" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 shrink-0 px-2"
          onPointerDown={keepEditorFocus}
          onClick={picker.retry}
        >
          {PULL_REQUEST_PICKER_TEXT.retry}
        </Button>
      ) : null}
    </div>
  );
}

type AgentChatComposerPullRequestMenuProps = {
  listboxId: string;
  picker: Exclude<PullRequestPickerState, { kind: "pending" }>;
  activeIndex: number;
  repositoryPath: string;
  onSelect: (item: PullRequestSearchItem) => void;
  /** The focus group of the picker, from `usePullRequestMenuFocus`. */
  menuRef: RefObject<HTMLDivElement | null>;
  onMenuBlur: (event: FocusEvent<HTMLElement>) => void;
  onMenuEscape: (event: KeyboardEvent<HTMLElement>) => void;
};

/** The `#` picker: pull requests of the current repository, or why it cannot show them. */
export function AgentChatComposerPullRequestMenu({
  listboxId,
  picker,
  activeIndex,
  repositoryPath,
  onSelect,
  menuRef,
  onMenuBlur,
  onMenuEscape,
}: AgentChatComposerPullRequestMenuProps): ReactElement {
  const items = picker.kind === "results" ? picker.items : [];
  return (
    // The wrapper only groups the focus of the notice actions. It adds no box of its own.
    <div ref={menuRef} className="contents" onBlur={onMenuBlur} onKeyDown={onMenuEscape}>
      <AgentChatComposerMenu
        listboxId={listboxId}
        label="Pull requests"
        activeIndex={activeIndex}
        items={items}
        isBusy={picker.kind === "loading"}
        feedback={
          picker.kind === "results" ? (
            picker.recentOnly ? (
              <div
                role="status"
                className="border-b border-border px-3 py-2 text-xs text-muted-foreground"
              >
                {PULL_REQUEST_PICKER_TEXT.recentOnly}
              </div>
            ) : null
          ) : (
            <PullRequestNotice picker={picker} repositoryPath={repositoryPath} />
          )
        }
      >
        {items.map((item, index) => {
          const StateIcon = PULL_REQUEST_STATE_ICONS[item.state];
          return (
            <AgentChatComposerMenuRow
              key={item.url}
              optionId={getComposerPopupOptionId(listboxId, index)}
              isActive={index === activeIndex}
              onSelect={() => onSelect(item)}
            >
              {/* The round icon tile and the two text lines follow the other composer menus. */}
              <span
                className={cn(
                  "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted",
                  PULL_REQUEST_STATE_ICON_CLASS_NAMES[item.state],
                )}
              >
                <StateIcon className="size-3.5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                {/* Two lines of title help the user tell similar pull requests apart. */}
                <span className="line-clamp-2 break-words text-sm font-medium text-foreground">
                  {item.title}
                </span>
                <span className="block text-xs tabular-nums text-muted-foreground">
                  #{item.number} · {PULL_REQUEST_STATE_LABELS[item.state]}
                </span>
              </span>
            </AgentChatComposerMenuRow>
          );
        })}
      </AgentChatComposerMenu>
    </div>
  );
}
