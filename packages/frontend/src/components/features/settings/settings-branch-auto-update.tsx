import {
  type BranchAutoUpdate,
  MAX_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES,
  MIN_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES,
} from "@openducktor/contracts";
import { useBranchAutoUpdateSupport } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { type ReactElement, useId } from "react";
import { BranchAutoUpdateCard } from "@/components/features/repository/branch-auto-update-card";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { NumberInput } from "@/components/ui/number-input";

const INTERVAL_LABEL = "Update interval (minutes)";

/** The automatic update of the default target branch and its interval. Runners shows its results. */
export function BranchAutoUpdateSettings({
  value,
  disabled,
  onChange,
}: {
  value: BranchAutoUpdate;
  disabled: boolean;
  onChange: (next: BranchAutoUpdate) => void;
}): ReactElement | null {
  const supported = useBranchAutoUpdateSupport();
  const hintId = useId();
  if (!supported) return null;
  return (
    <BranchAutoUpdateCard
      description="Adds new remote commits to the repository folder. A folder with local work does not change. Git hooks run."
      checked={value.enabled}
      disabled={disabled}
      onCheckedChange={(enabled) => onChange({ ...value, enabled })}
    >
      <CssPresenceReveal open={value.enabled}>
        <div className="flex items-center justify-between gap-4 border-t border-border p-4">
          <div className="grid min-w-0 gap-1">
            <p className="text-sm font-medium leading-5 text-foreground">{INTERVAL_LABEL}</p>
            <p id={hintId} className="text-xs text-muted-foreground">
              How often OpenDucktor checks for new commits.
            </p>
          </div>
          <NumberInput
            label={INTERVAL_LABEL}
            aria-describedby={hintId}
            value={value.intervalMinutes}
            min={MIN_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES}
            max={MAX_BRANCH_AUTO_UPDATE_INTERVAL_MINUTES}
            disabled={disabled}
            onValueChange={(intervalMinutes) => onChange({ ...value, intervalMinutes })}
          />
        </div>
      </CssPresenceReveal>
    </BranchAutoUpdateCard>
  );
}
