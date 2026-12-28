import { isSharedCommandSetting, type SharedSettingTarget } from "@openducktor/contracts";
import type { ReactElement, ReactNode } from "react";
import {
  RepositoryControl,
  type RepositoryControlItem,
} from "@/components/features/repository/repository-control";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type SharedSetting, useSharedSetting } from "./repository-sharing-context";
import { sharedValueText } from "./shared-setting-text";

type MenuItem = { readonly label: string; readonly run: (() => void) | null };

const REMOVE_LABEL = "Remove from repository";

/** The menu items of each status that has a menu. An item without `run` does not show. */
const menuItems = (setting: SharedSetting): readonly MenuItem[] => {
  const remove = { label: REMOVE_LABEL, run: setting.removeFromRepository };
  switch (setting.status) {
    case "local":
      return [];
    case "untrusted":
      return [{ label: "Review and trust", run: setting.openTrustReview }, remove];
    case "override":
      return [{ label: "Use the repository value", run: setting.followRepository }, remove];
    case "shared":
    case "blocked":
      return [{ label: "Use a server value", run: setting.overrideLocally }, remove];
  }
};

type SharingTargetProps = {
  readonly target: SharedSettingTarget;
};

/**
 * Where a setting takes its value from, for the header of the setting: a button that saves a local
 * setting in the repository, or a menu for a setting of the repository. It shows nothing outside
 * Repository settings and on a host without shared files.
 */
export function SharingControl({
  target,
  label,
  iconOnly = false,
}: SharingTargetProps & {
  /** The name of the setting, for screen readers. */
  readonly label: string;
  /** Only the icon, for a list row. */
  readonly iconOnly?: boolean;
}): ReactElement | null {
  const setting = useSharedSetting(target);
  if (!setting) return null;
  const items = menuItems(setting).flatMap(({ label: itemLabel, run }): RepositoryControlItem[] =>
    run ? [{ label: itemLabel, run }] : [],
  );
  return (
    <RepositoryControl
      status={setting.status}
      subject={label}
      items={items}
      onSave={setting.share}
      disabled={setting.disabled}
      iconOnly={iconOnly}
    />
  );
}

function HintAction({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="-my-1 h-5 px-1 text-xs font-medium text-primary-emphasis underline-offset-2 hover:bg-transparent hover:underline"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/**
 * One line under the field of a setting, for a repository value that does not apply: the value of
 * a local value, of an untrusted repository, or the cause of a block.
 */
export function SharingHint({
  target,
  className,
  showUntrusted = true,
}: SharingTargetProps & {
  readonly className?: string;
  /** False for a list row: the trust banner of the page names the untrusted values already. */
  readonly showUntrusted?: boolean;
}): ReactElement | null {
  const setting = useSharedSetting(target);
  if (!setting) return null;
  const value =
    setting.repositoryValue === undefined
      ? null
      : sharedValueText(target, setting.repositoryValue, setting.names);
  if (setting.status === "local" && setting.followRepository)
    return (
      <p className={cn("text-xs text-muted-foreground", className)}>
        Server override{" "}
        <HintAction disabled={setting.disabled} onClick={setting.followRepository}>
          Clear server override
        </HintAction>
      </p>
    );
  if (setting.status === "untrusted" && showUntrusted && value !== null)
    return (
      <p className={cn("text-xs text-muted-foreground", className)}>
        Repository value: {value}. Trust the repository to use it.{" "}
        <HintAction disabled={setting.disabled} onClick={setting.openTrustReview}>
          Review and trust
        </HintAction>
      </p>
    );
  if (setting.status === "blocked") {
    if (setting.review.trust === "commands_changed" && isSharedCommandSetting(target.name))
      return (
        <p className={cn("text-xs text-destructive-muted", className)}>
          The repository commands changed. Review them to use them.{" "}
          <HintAction disabled={setting.disabled} onClick={setting.openTrustReview}>
            Review commands
          </HintAction>
        </p>
      );
    return (
      <p className={cn("text-xs text-destructive-muted", className)}>
        {setting.review.blocked?.problem.nextAction}
      </p>
    );
  }
  const { followRepository } = setting;
  if (setting.status === "override" && value !== null && followRepository)
    return (
      <p className={cn("min-w-0 text-xs text-muted-foreground", className)}>
        Repository value: <span className="font-medium text-foreground">{value}</span> ·{" "}
        <HintAction disabled={setting.disabled} onClick={followRepository}>
          Use it
        </HintAction>
      </p>
    );
  return null;
}
