import {
  isSharedCommandSetting,
  jsonValuesEqual,
  type SharedSettingTarget,
  type SharedSettingValue,
} from "@openducktor/contracts";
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
  inherited,
}: SharingTargetProps & {
  /** The name of the setting, for screen readers. */
  readonly label: string;
  /** Only the icon, for a list row. */
  readonly iconOnly?: boolean;
  /** The value that applies while the repository has none. The user can save it in the repository. */
  readonly inherited?: SharedSettingValue | undefined;
}): ReactElement | null {
  const setting = useSharedSetting(target);
  if (!setting) return null;
  const { share, shareInherited } = setting;
  const saveInherited =
    shareInherited && inherited !== undefined ? () => shareInherited(inherited) : null;
  const items = menuItems(setting).flatMap(({ label: itemLabel, run }): RepositoryControlItem[] =>
    run ? [{ label: itemLabel, run }] : [],
  );
  return (
    <RepositoryControl
      status={setting.status}
      subject={label}
      items={items}
      onSave={share ?? saveInherited}
      disabled={setting.disabled}
      iconOnly={iconOnly}
    />
  );
}

/** The text button in a line under a setting. */
export function HintAction({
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

/** Another value of the setting and the action that uses it in place of the shown value. */
function OtherValue({
  label,
  value,
  onUse,
  disabled,
  className,
}: {
  label: string;
  value: string;
  /** Null while the value applies. The action stays, so the line keeps its width. */
  onUse: (() => void) | null;
  disabled: boolean;
  className?: string | undefined;
}): ReactElement {
  return (
    <p className={cn("min-w-0 text-xs text-muted-foreground", className)}>
      {label}: <span className="font-medium text-foreground">{value}</span> ·{" "}
      <HintAction disabled={disabled || !onUse} onClick={() => onUse?.()}>
        Use it
      </HintAction>
    </p>
  );
}

/** The cause of a block, or the review of the commands that changed. */
function BlockHint({
  target,
  setting,
  className,
}: SharingTargetProps & {
  readonly setting: SharedSetting;
  readonly className: string | undefined;
}): ReactElement {
  const commandsChanged =
    setting.status === "blocked" &&
    setting.review.trust === "commands_changed" &&
    isSharedCommandSetting(target.name);
  return (
    <p className={cn("text-xs text-destructive-muted", className)}>
      {commandsChanged ? (
        <>
          The repository commands changed. Review them to use them.{" "}
          <HintAction disabled={setting.disabled} onClick={setting.openTrustReview}>
            Review commands
          </HintAction>
        </>
      ) : (
        setting.review.blocked?.problem.nextAction
      )}
    </p>
  );
}

/**
 * A line under the field of a setting, for each value that the field does not show: the repository
 * value under a server value, the value of an untrusted repository, the value of the runner that a
 * server value replaces, or the cause of a block. An edit of the field does not add or remove the line.
 */
export function SharingHint({
  target,
  className,
  showUntrusted = true,
  inUse,
}: SharingTargetProps & {
  /** The value that applies. An equal repository value needs no line. */
  readonly inUse?: SharedSettingValue | undefined;
  readonly className?: string;
  /** False for a list row: the trust banner of the page names the untrusted values already. */
  readonly showUntrusted?: boolean;
}): ReactElement | null {
  const setting = useSharedSetting(target);
  if (!setting) return null;
  const kept =
    setting.keptValue === undefined ? null : (
      <OtherValue
        label="Local value"
        value={sharedValueText(target, setting.keptValue, setting.names)}
        onUse={setting.followKept}
        disabled={setting.disabled}
        className={className}
      />
    );
  const value =
    setting.repositoryValue === undefined
      ? null
      : sharedValueText(target, setting.repositoryValue, setting.names);
  const isInUse = inUse !== undefined && jsonValuesEqual(setting.repositoryValue, inUse);
  if (setting.status === "untrusted" && showUntrusted && value !== null && !isInUse)
    return (
      <>
        {kept}
        <p className={cn("text-xs text-muted-foreground", className)}>
          Repository value: {value}. Trust the repository to use it.{" "}
          <HintAction disabled={setting.disabled} onClick={setting.openTrustReview}>
            Review and trust
          </HintAction>
        </p>
      </>
    );
  if (kept) return kept;
  // A server value under a file that OpenDucktor cannot read keeps the cause of the block.
  if (setting.status === "blocked" || (setting.status === "override" && value === null))
    return <BlockHint target={target} setting={setting} className={className} />;
  if (setting.status === "override" && value !== null)
    return (
      <OtherValue
        label="Repository value"
        value={value}
        onUse={setting.followRepository}
        disabled={setting.disabled}
        className={className}
      />
    );
  return null;
}
