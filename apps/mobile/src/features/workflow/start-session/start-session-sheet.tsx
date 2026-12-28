import type { WorkspaceRecord } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  isPullRequestLaunch,
  type ResolvedTaskCard,
  type WorkflowLaunchActionId as SessionLaunchActionId,
} from "@openducktor/workflows";
import { usePreventRemove } from "expo-router";
import { type ReactElement, useCallback, useState } from "react";
import { useFeedbackStore } from "@/app-shell/app-services";
import { useConfirmDiscard } from "@/ui/confirm-discard";
import { EmptyState } from "@/ui/states";
import { useTaskStartFlow } from "../use-task-start-flow";
import { useWorkflowSheetLifecycle } from "../use-workflow-sheet-lifecycle";
import { GroupedSheet } from "@/navigation/grouped-sheet";
import { useWorkflowSheetParams, WorkflowSheetFrame } from "../workflow-sheet-frame";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import { SessionStartSheet } from "./session-start-sheet";

const TITLE = "Start session";

/** The sheet cannot collect feedback for its launch. */
const assertLaunchNeedsNoFeedback = (task: ResolvedTaskCard, launch: SessionLaunchActionId) => {
  if (task.taskWorkflow.launchDefinition(launch).context === "human_feedback")
    throw new Error("Use Request Changes to provide feedback before this session.");
};

/**
 * The start sheet of a quick action. Its params name the workspace, the task, and the session
 * launch action.
 */
export function StartSessionRoute(): ReactElement {
  const { workspaceId, taskId, launch } = useWorkflowSheetParams();
  if (!launch) {
    return (
      <GroupedSheet title={TITLE}>
        <EmptyState
          icon="link-off"
          title="Action unavailable"
          message="Close this sheet and start the action from the task again."
        />
      </GroupedSheet>
    );
  }
  return (
    <WorkflowSheetFrame title={TITLE} workspaceId={workspaceId} taskId={taskId}>
      {(workspace, id) => <StartSessionContent workspace={workspace} taskId={id} launch={launch} />}
    </WorkflowSheetFrame>
  );
}

function StartSessionContent({
  workspace,
  taskId,
  launch,
}: {
  workspace: WorkspaceRecord;
  taskId: string;
  launch: SessionLaunchActionId;
}): ReactElement {
  const { flow, navigation, tasks, settings, branchesFailure } = useTaskStartFlow(
    workspace,
    taskId,
  );
  const { feedback } = useFeedbackStore();
  const task = tasks.find((entry) => entry.id === taskId) ?? null;
  const modal = flow.sessionStartModal;

  // The launch opens the start choices, or opens an existing session directly, as the desktop
  // quick actions do.
  const run = () => {
    if (!task) return;
    try {
      assertLaunchNeedsNoFeedback(task, launch);
      if (isPullRequestLaunch(launch)) {
        void flow.onPullRequestGenerate(task.id).catch((cause) =>
          feedback.show("error", "Could not start pull request session", {
            description: errorMessage(cause),
          }),
        );
      } else flow.onLaunch(task.id, launch);
    } catch (cause) {
      feedback.show("error", "Could not start session", { description: errorMessage(cause) });
      navigation.close();
    }
  };
  // The sheet closes when the start choices close.
  useWorkflowSheetLifecycle({
    ready: task !== null,
    run,
    anyOpen: modal?.open === true,
    close: navigation.close,
  });

  const choicesClose = useStartChoicesClose(modal, navigation.close);

  if (!task) {
    return (
      <GroupedSheet title={TITLE}>
        <EmptyState
          icon="search-x"
          title="Task not found"
          message={`${taskId} is no longer in this workspace.`}
        />
      </GroupedSheet>
    );
  }
  if (!modal) {
    return <GroupedSheet title={TITLE} />;
  }
  return (
    <SessionStartSheet
      model={modal}
      settings={settings}
      branchesFailure={branchesFailure}
      onClose={choicesClose.close}
      onEdit={choicesClose.markEdited}
    />
  );
}

/**
 * Cancel leaves the start choices as Back does: the route closes at once, with the form in place
 * during the exit, and the unmount cancels the pending start. Closing the choices first would
 * render the sheet without its form and close the route one effect later.
 */
const useStartChoicesClose = (modal: SessionStartModalModel | null, closeSheet: () => void) => {
  const confirmDiscard = useConfirmDiscard();
  const [edited, setEdited] = useState(false);
  const markEdited = useCallback(() => setEdited(true), []);
  const asksBeforeClose =
    modal?.phase.kind !== "progress" && edited && modal?.open === true && !modal.isStarting;
  // oxlint-disable-next-line react/immutability -- usePreventRemove calls back into the close that needs its result; the hook memoizes by hand
  const allowRemoval = usePreventRemove(asksBeforeClose, () => close());
  const leave = () => {
    // A start in progress closes through its model, which dismisses or keeps its startup attempt.
    if (modal?.phase.kind === "progress") modal.onOpenChange(false);
    else closeSheet();
  };
  const close = () => {
    if (!asksBeforeClose) {
      leave();
      return;
    }
    void confirmDiscard({
      title: "Discard changes?",
      message: "Your choices have not been saved.",
    }).then((confirmed) => {
      if (!confirmed) return;
      allowRemoval();
      leave();
    });
  };
  return { close, markEdited };
};
