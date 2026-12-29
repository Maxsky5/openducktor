import type { IssueType } from "@openducktor/contracts";
import type { CatalogWorkflow } from "@openducktor/workflows";
import { workflowOptions } from "@openducktor/frontend-core/tasks/create/workflow-options";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { type ReactElement, useId } from "react";
import { Badge } from "@/components/ui/badge";
import { OptionCard, OptionCardMark } from "@/components/ui/option-card";
import { RepositoryWorkflowBadge } from "@/features/workflows/repository-workflow-badge";
import { WorkflowTrack } from "./workflow-track";
import { type WorkflowTrackModel, workflowTrackModel } from "./workflow-track-model";

function WorkflowOption({
  workflow,
  track,
  isDefault,
  isRepository,
  slots,
  onContinue,
}: {
  workflow: CatalogWorkflow;
  track: WorkflowTrackModel;
  isDefault: boolean;
  isRepository: boolean;
  /** The station count of the longest track, which sets the pitch of every track. */
  slots: number;
  onContinue: () => void;
}): ReactElement {
  const nameId = useId();
  const pathId = useId();
  // The mark and the name sit centered on the line of the track.
  return (
    <OptionCard
      value={workflow.reference.id}
      aria-labelledby={nameId}
      aria-describedby={pathId}
      // A pointer click picks the workflow and goes on to the details, as a click on an issue type
      // does. Radix clicks the item when an arrow key moves the pick, with a detail of 0, so the
      // arrow keys only move the pick and a keyboard user can compare the workflows first.
      onClick={(event) => {
        if (event.detail > 0) onContinue();
      }}
      // A radio ignores Enter, so Enter goes on to the details as a click does.
      onKeyDown={(event) => {
        if (event.key === "Enter") onContinue();
      }}
      className="grid grid-cols-[auto_minmax(0,14rem)_minmax(0,1fr)] items-start gap-x-5 rounded-xl pt-4 pb-3 pr-5 pl-5 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
    >
      <OptionCardMark className="mt-2" />
      {/* A long name wraps to a second line, so names that start alike stay apart. */}
      <span id={nameId} className="mt-1.5 flex min-w-0 items-start gap-2">
        <span
          className="line-clamp-2 text-sm leading-5 font-semibold text-foreground"
          title={workflow.definition.label}
        >
          {workflow.definition.label}
        </span>
        {isDefault ? (
          <Badge variant="outline" className="shrink-0 px-2 py-0 leading-4 text-muted-foreground">
            Default
          </Badge>
        ) : null}
        {isRepository ? <RepositoryWorkflowBadge /> : null}
      </span>
      <WorkflowTrack track={track} slots={slots} />
      <span id={pathId} className="sr-only">
        {track.text}
      </span>
    </OptionCard>
  );
}

/**
 * The workflows that take the picked type, one under the other, each with the track of a new
 * task at the same pitch, so the paths compare at a glance. A click goes on to the details.
 */
export function WorkflowPicker({
  workflows,
  defaultWorkflowId,
  issueType,
  selectedWorkflowId,
  reservedRows = 0,
  onSelect,
  onContinue,
}: {
  workflows: readonly CatalogWorkflow[];
  defaultWorkflowId: string | undefined;
  issueType: IssueType;
  selectedWorkflowId: string | undefined;
  /** The rows that the list keeps room for, so another list does not resize the dialog. */
  reservedRows?: number | undefined;
  onSelect: (workflowId: string) => void;
  onContinue: () => void;
}): ReactElement {
  const options = workflowOptions({ workflows, defaultWorkflowId, issueType }).map((option) => ({
    ...option,
    track: workflowTrackModel(option.track),
  }));
  const slots = Math.max(...options.map(({ track }) => track.stations.length));
  return (
    <RadioGroupPrimitive.Root
      aria-label="Workflows"
      value={selectedWorkflowId ?? ""}
      onValueChange={onSelect}
      className="flex flex-col gap-2.5"
      style={{ minHeight: `calc(${reservedRows} * 6rem - 0.625rem)` }}
    >
      {options.map(({ workflow, track, isDefault, isRepository }) => (
        <WorkflowOption
          key={workflow.reference.id}
          workflow={workflow}
          track={track}
          isDefault={isDefault}
          isRepository={isRepository}
          slots={slots}
          onContinue={onContinue}
        />
      ))}
    </RadioGroupPrimitive.Root>
  );
}
