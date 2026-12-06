import type { WorkflowStepPresentation } from "@openducktor/frontend-core/types/agent-workflow";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Circle,
  CircleDashed,
  CircleDotDashed,
  LoaderCircle,
} from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  AGENT_SESSION_BACKGROUND_DESCRIPTION,
  isAgentSessionActivityWorking,
} from "@openducktor/frontend-core/lib/agent-session-activity-state";
import {
  AGENT_SESSION_BACKGROUND_ICON,
  AGENT_SESSION_BACKGROUND_TEXT_CLASS,
} from "@/lib/agent-session-background-styles";
import {
  AGENT_WORKFLOW_TONE_ICON_CLASSES,
  AGENT_WORKFLOW_TONE_TEXT_CLASSES,
} from "@/lib/agent-workflow-styles";
import { cn } from "@/lib/utils";
import type { WorkflowRailStep } from "@/types/agent-workflow";

type WorkflowRailProps = {
  steps: readonly WorkflowRailStep[];
  selectedStepId: string | null;
  disabled?: boolean;
  onStepSelect: (stepId: string) => void;
};

export function WorkflowRail({
  steps,
  selectedStepId,
  disabled = false,
  onStepSelect,
}: WorkflowRailProps): ReactElement {
  return (
    <div className="flex w-max min-w-full items-center justify-center py-0.5">
      <div className="flex items-center gap-1">
        {steps.map((step, index) => {
          const nextStep = steps[index + 1] ?? null;
          return (
            <div
              key={step.id}
              className="flex min-w-0 items-center gap-2 @max-[480px]/workflow:gap-1"
            >
              <WorkflowStepButton
                step={step}
                isSelected={selectedStepId === step.id}
                disabled={disabled || step.human === true}
                onSelect={onStepSelect}
              />
              {nextStep ? (
                <ChevronRight
                  className={cn(
                    "size-4 shrink-0 @max-[480px]/workflow:size-3",
                    WORKFLOW_CONNECTOR_CLASS,
                  )}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Compact navigation using the same steps as the Agent Studio header. */
export function WorkflowRailPreview({
  steps,
  selectedStepId,
  onStepSelect,
}: Pick<WorkflowRailProps, "steps" | "selectedStepId" | "onStepSelect">): ReactElement {
  return (
    <ol aria-label="Task workflow" className="flex items-center gap-1 py-1">
      {steps.map((step, index) => (
        <li key={step.id} className="flex min-w-0 flex-1 items-center gap-1">
          <WorkflowStepButton
            step={step}
            isSelected={selectedStepId === step.id}
            disabled={false}
            onSelect={onStepSelect}
            compact
          />
          {index < steps.length - 1 ? (
            <ChevronRight
              aria-hidden="true"
              className={cn("size-3 shrink-0", WORKFLOW_CONNECTOR_CLASS)}
            />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function WorkflowStepButton({
  step,
  isSelected,
  disabled,
  onSelect,
  compact = false,
}: {
  step: WorkflowRailStep;
  isSelected: boolean;
  disabled: boolean;
  onSelect: (stepId: string) => void;
  compact?: boolean;
}): ReactElement {
  return (
    <Button
      type="button"
      size={compact ? "xs" : "sm"}
      variant="outline"
      className={cn(
        "border transition-none",
        compact
          ? "h-7 min-w-0 flex-1 gap-1 rounded-md px-1.5 text-[11px] [&_svg]:size-3 [&_svg]:shrink-0"
          : "h-9 shrink-0 gap-2 rounded-lg px-4 text-sm @max-[480px]/workflow:gap-1 @max-[480px]/workflow:px-1.5 @max-[480px]/workflow:text-xs @max-[480px]/workflow:[&_svg]:size-3",
        workflowStepClassName(step.state),
        AGENT_WORKFLOW_TONE_TEXT_CLASSES[step.state.tone],
        workflowBorderStyleClassName(step.state),
        workflowSelectionClassName(isSelected, step.state),
      )}
      disabled={disabled || step.human}
      aria-pressed={isSelected}
      aria-current={isSelected && compact ? "step" : undefined}
      title={step.hint}
      onClick={() => {
        onSelect(step.id);
      }}
    >
      <WorkflowStepContent step={step} />
    </Button>
  );
}

/** A still mark: the agent writes no reply and waits on its background tasks. */
function BackgroundMark(): ReactElement {
  const BackgroundIcon = AGENT_SESSION_BACKGROUND_ICON;
  return (
    <BackgroundIcon
      className={cn("size-3.5", AGENT_SESSION_BACKGROUND_TEXT_CLASS)}
      role="img"
      aria-label={AGENT_SESSION_BACKGROUND_DESCRIPTION}
    />
  );
}

/** A running session that waits on background tasks shows the still Background mark. */
function InProgressMark({ state }: { state: WorkflowRailStep["state"] }): ReactElement {
  if (state.waitingOnBackground) return <BackgroundMark />;
  if (state.liveSession !== "none" && isAgentSessionActivityWorking(state.liveSession)) {
    return <LoaderCircle className="size-3.5 animate-spin" />;
  }
  return <CircleDotDashed className="size-3.5" />;
}

/** The mark of the workflow state of a step. */
function WorkflowToneMark({ state }: { state: WorkflowRailStep["state"] }): ReactElement | null {
  switch (state.tone) {
    case "done":
      return <Check className="size-3.5 text-success-accent" />;
    case "in_progress":
      return <InProgressMark state={state} />;
    case "available":
      return <Circle className="size-3" />;
    case "optional":
      return <CircleDashed className="size-3" />;
    case "rejected":
    case "failed":
      return <AlertTriangle className="size-3.5" />;
    default:
      return null;
  }
}

function WorkflowAttentionMark({
  variant,
}: {
  variant: WorkflowRailStep["attentionVariant"];
}): ReactElement | null {
  if (variant === "session_waiting_input") return <CircleDashed className="size-3.5" />;
  if (variant === "blocked_task") return <AlertTriangle className="size-3.5" />;
  return null;
}

function WorkflowStepContent({ step }: { step: WorkflowRailStep }): ReactElement {
  const Icon = step.icon;
  // The workflow state and the session state are separate: a done step, such as a Builder in AI
  // review, can still wait on background tasks. An in-progress step shows it in place of its mark.
  const backgroundBesideTone = step.state.waitingOnBackground && step.state.tone !== "in_progress";

  return (
    <>
      <Icon className={cn("size-4", AGENT_WORKFLOW_TONE_ICON_CLASSES[step.state.tone])} />
      {step.label}
      <WorkflowToneMark state={step.state} />
      <WorkflowAttentionMark variant={step.attentionVariant} />
      {backgroundBesideTone ? <BackgroundMark /> : null}
    </>
  );
}

// A step shows its tone in a tint, and only the viewed step has a solid fill. A hover changes no fill.
const WORKFLOW_STEP_CLASSES = {
  in_progress: "border-info-border bg-info-tint hover:bg-info-tint shadow-sm",
  done: "border-success-border bg-success-tint hover:bg-success-tint shadow-sm",
  available: "border-input bg-card hover:bg-card",
  optional: "border-input bg-card hover:bg-card",
  rejected: "border-rejected-border bg-rejected-tint shadow-sm hover:bg-rejected-tint",
  waiting_input: "border-warning-border bg-warning-tint hover:bg-warning-tint shadow-sm",
  failed: "border-destructive-border bg-destructive-tint hover:bg-destructive-tint shadow-sm",
  blocked: "border-border bg-muted hover:bg-muted",
} satisfies Record<WorkflowStepPresentation["tone"], string>;

// The chevrons between the steps are neutral, so the steps carry the tone.
const WORKFLOW_CONNECTOR_CLASS = "text-muted-foreground";

// The viewed step takes the solid fill of its tone, and its text and icons take the foreground of that
// fill. A step without a tone, such as an available or a blocked step, takes the foreground fill.
const SOLID_TEXT = "border-transparent text-solid-foreground [&_svg]:text-solid-foreground";
const NEUTRAL_VIEWED = `${SOLID_TEXT} bg-foreground hover:bg-foreground`;
const DESTRUCTIVE_VIEWED =
  "border-transparent bg-destructive-fill hover:bg-destructive-fill text-destructive-foreground [&_svg]:text-destructive-foreground";

const WORKFLOW_SELECTION_CLASSES = {
  done: `${SOLID_TEXT} bg-solid-success hover:bg-solid-success`,
  in_progress: `${SOLID_TEXT} bg-solid-info hover:bg-solid-info`,
  available: NEUTRAL_VIEWED,
  optional: NEUTRAL_VIEWED,
  rejected: DESTRUCTIVE_VIEWED,
  waiting_input:
    "border-transparent bg-solid-warning hover:bg-solid-warning text-solid-warning-foreground [&_svg]:text-solid-warning-foreground",
  failed: DESTRUCTIVE_VIEWED,
  blocked: NEUTRAL_VIEWED,
} satisfies Record<WorkflowStepPresentation["tone"], string>;

const requireWorkflowToneClass = (
  classes: Record<WorkflowStepPresentation["tone"], string>,
  tone: WorkflowStepPresentation["tone"],
  context: string,
): string => {
  const className = classes[tone];
  if (!className) {
    throw new Error(`Unknown workflow tone for ${context}: ${tone}`);
  }
  return className;
};

const workflowStepClassName = (state: WorkflowStepPresentation): string =>
  requireWorkflowToneClass(WORKFLOW_STEP_CLASSES, state.tone, "workflow step");

const workflowSelectionClassName = (
  isSelected: boolean,
  state: WorkflowStepPresentation,
): string => {
  if (!isSelected) {
    return "";
  }
  return requireWorkflowToneClass(WORKFLOW_SELECTION_CLASSES, state.tone, "workflow selection");
};

const workflowBorderStyleClassName = (state: WorkflowStepPresentation): string =>
  state.tone === "optional" ? "border-dashed" : "";
