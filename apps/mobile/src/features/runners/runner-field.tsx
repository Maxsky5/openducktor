import { type RunnerChoice, useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  runnerUnavailable,
  runnerCaption,
} from "@openducktor/frontend-core/connection/runner-selection";
import { FormField, MenuSelect } from "@/ui/form-rows";
import { Text } from "@/ui/text";

export function TaskRunnerLabel({
  task,
}: {
  task: { runnerId: string | null; pendingRunnerId: string | null };
}) {
  const runnerId = task.runnerId ?? task.pendingRunnerId;
  return runnerId ? (
    <RunnerLabel runnerId={runnerId} pending={Boolean(task.pendingRunnerId)} />
  ) : null;
}
export function RunnerLabel({
  runnerId,
  pending = false,
}: {
  runnerId: string;
  pending?: boolean;
}) {
  const label = useRunnerLabel(runnerId);
  return (
    <Text variant="footnote" tone="secondary">
      {pending ? `Start pending. ${label}` : label}
    </Text>
  );
}

export function useRunnerLabel(runnerId: string | null | undefined) {
  const { data, error } = useRunners();
  if (!runnerId) return null;
  const runner = data?.runners.find((row) => row.runnerId === runnerId);
  return runner
    ? (runnerUnavailable(runner) ?? runnerCaption(runner))
    : (error?.message ?? (data ? `Runner ${runnerId} unavailable` : "Loading runners…"));
}

export function RunnerField({
  choice,
  disabled = false,
  showReason = true,
  onSelect,
}: {
  choice: RunnerChoice;
  disabled?: boolean;
  showReason?: boolean;
  onSelect?: (id: string) => void;
}) {
  return (
    <FormField label="Runner" hint={showReason ? choice.reason : null}>
      <MenuSelect
        title="Runner"
        placeholder={choice.isPending ? "Loading runners…" : "Select a runner"}
        icon={choice.runner?.kind === "embedded" ? "monitor" : "server"}
        choices={choice.options.map((item) => ({
          value: item.runnerId,
          label: runnerCaption(item),
        }))}
        selected={choice.runnerId}
        disabled={disabled || choice.locked}
        onSelect={onSelect ?? choice.select}
      />
    </FormField>
  );
}
