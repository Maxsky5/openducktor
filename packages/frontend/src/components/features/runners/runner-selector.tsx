import type { RunnerSummary } from "@openducktor/contracts";
import { CircleAlert, Lock, TriangleAlert } from "lucide-react";
import { type ReactElement, useId } from "react";
import { Badge } from "@/components/ui/badge";
import { Combobox, type ComboboxGroup, type ComboboxOption } from "@/components/ui/combobox";
import { SelectFieldTrigger } from "@/components/ui/select-field-trigger";
import { toneBadgeClassName } from "@/lib/task-status-presentation";
import { cn } from "@/lib/utils";
import { useRuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  runnerPlatform,
  runnerStatusLabel,
} from "@openducktor/frontend-core/connection/runner-selection";
import { useHostConnectionState } from "@openducktor/frontend-core/connection/use-host-connection-state";
import {
  collectRunnerProblems,
  type RunnerProblem,
} from "@openducktor/frontend-core/diagnostics/runner-problems";
import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { useHostRuntimeStatusDirectory } from "@openducktor/frontend-core/sessions/session-contexts";
import { RunnerIdentity } from "./runner-identity";
import { RunnerIcon } from "./runner-owner";

const NO_PROBLEMS: ReadonlyMap<string, RunnerProblem> = new Map();

function useRunnerProblems(runners: readonly RunnerSummary[]): ReadonlyMap<string, RunnerProblem> {
  const { runtimeDefinitions } = useRuntimeDefinitionsContext();
  const { forRunner } = useHostRuntimeStatusDirectory();
  // Without a live connection, every read fails. These failures say nothing about a runner.
  const connectionLive = useHostConnectionState() === "connected";
  return connectionLive
    ? collectRunnerProblems({ runners, forRunner, runtimeDefinitions })
    : NO_PROBLEMS;
}

/** The end of a row: the problem, or the platform. The runner icon shows an offline runner. */
function RunnerRowDetail({
  runner,
  problem,
}: {
  runner: RunnerSummary;
  problem: RunnerProblem | undefined;
}): ReactElement {
  if (!problem || runner.status !== "online") {
    const text =
      runner.status === "online" || runner.status === "offline"
        ? runnerPlatform(runner.platform)
        : runnerStatusLabel(runner);
    return <span className="shrink-0 text-xs text-muted-foreground">{text}</span>;
  }
  const isCritical = problem.tone === "critical";
  const Icon = isCritical ? CircleAlert : TriangleAlert;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium",
        isCritical ? "text-destructive-muted" : "text-warning-muted",
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {problem.label}
    </span>
  );
}

function runnerOption(
  runner: RunnerSummary,
  problem: RunnerProblem | undefined,
  disabled: boolean,
): ComboboxOption {
  const status = runnerStatusLabel(runner);
  const state = problem?.label ?? status;
  return {
    value: runner.runnerId,
    label: runner.displayName,
    disabled,
    icon: <RunnerIcon status={runner.status} attention={problem?.tone} className="size-4" />,
    trailing: <RunnerRowDetail runner={runner} problem={problem} />,
    ariaLabel: `${runner.displayName} ${state}`,
    searchKeywords: [runnerPlatform(runner.platform) ?? "", status, state],
  };
}

/** The current runner stays first, so a long list opens on it with the problems in view. */
function runnerGroups(
  rows: ComboboxOption[],
  problems: ReadonlyMap<string, RunnerProblem>,
  runnerId: string | null,
): ComboboxGroup[] {
  const others = rows.filter(({ value }) => value !== runnerId);
  return [
    { label: "", options: rows.filter(({ value }) => value === runnerId) },
    { label: "Needs attention", options: others.filter(({ value }) => problems.has(value)) },
    { label: "Other runners", options: others.filter(({ value }) => !problems.has(value)) },
  ];
}

/** The runner that the closed selector shows. */
function SelectedRunner({
  runner,
  attention,
  compact,
}: {
  runner: RunnerSummary | undefined;
  attention: RunnerProblem["tone"] | undefined;
  compact: boolean;
}): ReactElement {
  if (runner && !compact) return <RunnerIdentity runner={runner} attention={attention} />;
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 text-left",
        !compact && "min-h-10 px-1",
      )}
    >
      {runner ? (
        <RunnerIcon
          status={runner.status}
          attention={attention}
          className="size-4 text-muted-foreground"
        />
      ) : null}
      <span className="truncate">{runner?.displayName ?? "Select a runner"}</span>
    </span>
  );
}

type RunnerSelectorProps = {
  choice: RunnerChoice;
  onSelect?: (runnerId: string) => void;
  disabled?: boolean;
  /** Why the user cannot change the runner now. The list still opens and shows it. */
  lockedReason?: string | undefined;
  /** One line for the top of a sidebar. Without it, the selector also shows the computer details. */
  compact?: boolean;
};

/** Chooses the runner of a whole view, and tells when another runner needs attention. */
export function RunnerSelector(props: RunnerSelectorProps): ReactElement | null {
  const { options, runner, showRunner } = props.choice;
  const problems = useRunnerProblems(options);
  if (!showRunner) return null;
  if (options.length > 1) return <RunnerList {...props} problems={problems} />;
  return runner ? (
    <OnlyRunner runner={runner} problem={problems.get(runner.runnerId)} compact={props.compact} />
  ) : null;
}

function OnlyRunner({
  runner,
  problem,
  compact = false,
}: {
  runner: RunnerSummary;
  problem: RunnerProblem | undefined;
  compact?: boolean | undefined;
}): ReactElement {
  return (
    <div
      className={cn("flex min-w-0 items-center gap-3", compact && "h-9 px-2 text-sm font-medium")}
      title={runner.displayName}
    >
      <SelectedRunner runner={runner} attention={problem?.tone} compact={compact} />
      {compact ? <span className="sr-only">{runnerStatusLabel(runner)}</span> : null}
    </div>
  );
}

/** The text of the notice about the runners other than the current one. */
function othersNotice(problems: ReadonlyMap<string, RunnerProblem>, runnerId: string | null) {
  const count = [...problems.keys()].filter((id) => id !== runnerId).length;
  if (count === 0) return null;
  return count === 1 ? "1 other needs attention" : `${count} others need attention`;
}

function LockNotice({ reason }: { reason: string }): ReactElement {
  return (
    <p className="flex items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
      <Lock className="size-3.5 shrink-0" aria-hidden />
      {reason}
    </p>
  );
}

function RunnerList({
  choice,
  problems,
  onSelect,
  disabled = false,
  lockedReason,
  compact = false,
}: RunnerSelectorProps & { problems: ReadonlyMap<string, RunnerProblem> }): ReactElement {
  const id = useId();
  const { options, runner, runnerId, select } = choice;
  const problem = runner && problems.get(runner.runnerId);
  const rows = options.map((row) =>
    runnerOption(row, problems.get(row.runnerId), lockedReason !== undefined),
  );
  const notice = othersNotice(problems, runnerId);
  const current = runner && `${runner.displayName}, ${problem?.label ?? runnerStatusLabel(runner)}`;
  return (
    <div className="min-w-0">
      <span id={id} className="sr-only">
        Runner
      </span>
      <Combobox
        triggerAriaLabelledBy={id}
        options={rows}
        groups={runnerGroups(rows, problems, runnerId)}
        value={runnerId ?? ""}
        onValueChange={onSelect ?? select}
        disabled={disabled}
        searchPlaceholder="Find a runner"
        searchable={options.length > 5}
        wrapOptionLabels
        // A sidebar is narrower than a row with a problem.
        className="min-w-[min(21rem,var(--radix-popover-content-available-width))]"
        footer={lockedReason ? <LockNotice reason={lockedReason} /> : null}
        trigger={
          <SelectFieldTrigger
            aria-labelledby={id}
            aria-description={[current, notice, lockedReason].filter(Boolean).join(". ")}
            disabled={disabled}
            className={
              compact
                ? "border-transparent bg-transparent px-2 font-medium shadow-none disabled:bg-transparent"
                : "h-auto gap-3 rounded-xl p-2 pr-3"
            }
          >
            <SelectedRunner runner={runner} attention={problem?.tone} compact={compact} />
            {lockedReason ? (
              <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
            {notice && !compact ? (
              <Badge
                variant="outline"
                className={cn("shrink-0 gap-1.5", toneBadgeClassName("warning"))}
              >
                <TriangleAlert className="size-3" aria-hidden />
                {notice}
              </Badge>
            ) : null}
          </SelectFieldTrigger>
        }
      />
      <p role="status" className="sr-only">
        {lockedReason}
      </p>
    </div>
  );
}
