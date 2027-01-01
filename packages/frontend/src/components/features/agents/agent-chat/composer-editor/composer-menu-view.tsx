import {
  PULL_REQUEST_PICKER_TEXT,
  type PullRequestPickerState,
  pullRequestPickerNoticeText,
} from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { referenceMenuSectionHeaders } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { useSettingsModal } from "@/components/features/settings/settings-modal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  ComposerMenuEmptyState,
  ComposerMenuError,
  ComposerMenuList,
  ComposerMenuSectionHeader,
  composerMenuOptionId,
} from "./composer-menu-list";
import {
  type ComposerMenuRowProps,
  PullRequestMenuRow,
  ReferenceMenuRow,
  SkillMenuRow,
  SlashCommandMenuRow,
} from "./composer-menu-rows";
import type { ComposerMenu } from "./use-composer-menu";

const MENU_LABELS = {
  pull_request: "Pull requests",
  reference: "References",
  slash: "Slash commands",
  skill: "Skills",
} satisfies Record<ComposerMenu["kind"], string>;

/** The open menu of the editor: its rows, and what it reads, misses, or failed to read. */
export function ComposerMenuView({
  menu,
  listboxId,
  workspaceId,
  onSelect,
}: {
  menu: ComposerMenu;
  listboxId: string;
  /** The workspace whose Git settings the `#` menu opens. */
  workspaceId: string | null;
  onSelect: (index: number) => void;
}): ReactElement | null {
  const { activeIndex, items, key, kind, status } = menu;
  if (!status.isVisible) return null;
  return (
    <ComposerMenuList
      listboxId={listboxId}
      label={MENU_LABELS[kind]}
      activeIndex={activeIndex}
      items={items}
      loadsLateRows={status.loadsLateRows}
      menuKey={key}
      loading={status.loading}
      feedback={
        <>
          {status.errors.map(({ message, retry }) => (
            <ComposerMenuError key={message} message={message} retry={retry} />
          ))}
          {status.empty ? <ComposerMenuEmptyState title={status.empty} /> : null}
          {menu.kind === "pull_request" ? (
            <PullRequestFeedback picker={menu.picker} workspaceId={workspaceId} />
          ) : null}
        </>
      }
    >
      {renderRows(menu, (index) => ({
        optionId: composerMenuOptionId(listboxId, index),
        isActive: index === activeIndex,
        onSelect: () => onSelect(index),
      }))}
    </ComposerMenuList>
  );
}

const renderRows = (
  menu: ComposerMenu,
  rowProps: (index: number) => ComposerMenuRowProps,
): ReactNode => {
  switch (menu.kind) {
    case "slash":
      return menu.items.map((command, index) => (
        <SlashCommandMenuRow key={command.id} command={command} {...rowProps(index)} />
      ));
    case "skill":
      return menu.items.map((skill, index) => (
        <SkillMenuRow key={skill.id} skill={skill} {...rowProps(index)} />
      ));
    case "pull_request":
      return menu.items.map((item, index) => (
        <PullRequestMenuRow key={item.url} pullRequest={item} {...rowProps(index)} />
      ));
    case "reference": {
      const headers = referenceMenuSectionHeaders(menu.items);
      return menu.items.map((item, index) => {
        const label = headers.get(index);
        return (
          <Fragment key={item.id}>
            {label ? <ComposerMenuSectionHeader label={label} isFirst={index === 0} /> : null}
            <ReferenceMenuRow item={item} {...rowProps(index)} />
          </Fragment>
        );
      });
    }
  }
};

/** Why the `#` menu cannot show pull requests, or that it searched only the recent ones. */
function PullRequestFeedback({
  picker,
  workspaceId,
}: {
  picker: PullRequestPickerState;
  workspaceId: string | null;
}): ReactElement | null {
  if (picker.kind === "pending" || picker.kind === "loading") return null;
  if (picker.kind === "results") {
    return picker.recentOnly ? (
      <div role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
        {PULL_REQUEST_PICKER_TEXT.recentOnly}
      </div>
    ) : null;
  }
  const isError = picker.kind === "read_failed" || picker.kind === "provider_unavailable";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={cn(
        "flex items-center justify-between gap-2 px-3 py-2 text-sm",
        isError ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span className="min-w-0">{pullRequestPickerNoticeText(picker)}</span>
      {picker.kind === "setup_required" && workspaceId !== null ? (
        <OpenGitSettingsButton workspaceId={workspaceId} />
      ) : null}
      {picker.kind === "read_failed" ? (
        <NoticeButton label={PULL_REQUEST_PICKER_TEXT.retry} onClick={picker.retry} />
      ) : null}
    </div>
  );
}

function OpenGitSettingsButton({ workspaceId }: { workspaceId: string }): ReactElement {
  const { openSettings } = useSettingsModal();
  return (
    <NoticeButton
      label={PULL_REQUEST_PICKER_TEXT.openSettings}
      onClick={() => openSettings({ deepLink: { kind: "repository-git", workspaceId } })}
    />
  );
}

/** A notice button keeps the focus in the editor, so the menu stays open until the action runs. */
function NoticeButton({ label, onClick }: { label: string; onClick: () => void }): ReactElement {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 shrink-0 px-2"
      onPointerDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}
