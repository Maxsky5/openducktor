import { ShortcutButton } from "@/features/shortcuts/shortcut-controls";
import { Settings } from "lucide-react";
import type { ReactElement } from "react";

type SettingsModalOpenButtonProps = {
  className?: string | undefined;
  iconOnly: boolean;
  label: string;
  onClick: () => void;
};

export function SettingsModalOpenButton({
  className,
  iconOnly,
  label,
  onClick,
}: SettingsModalOpenButtonProps): ReactElement {
  return (
    <ShortcutButton
      shortcutId="settings"
      type="button"
      variant="outline"
      size={iconOnly ? "icon" : "sm"}
      className={className}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
      onClick={onClick}
    >
      <Settings />
      {iconOnly ? null : label}
    </ShortcutButton>
  );
}
