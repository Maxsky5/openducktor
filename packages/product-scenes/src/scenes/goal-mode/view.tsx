// Goal mode: the session page of the sample task, from the Planner session in Ready for dev to a
// Builder session that works toward a goal on OpenCode. The start dialog of Start Implementation is a
// template. Its Goal mode switch shows the default goal, and Generate goal replaces it. The goal row
// above the composer shows the goal, and OpenCode starts each next turn by itself until the goal is met.
// Sources: session-start-goal-field.tsx and agent-chat-goal-row.tsx in
// packages/frontend/src/components/features/agents, and agent-session-goal-row.ts in
// packages/frontend-core. The markup holds the last frame.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { ArtifactPanel } from "../../replicas/studio/ArtifactPanel";
import { GitPanel } from "../../replicas/studio/GitPanel";
import { GoalRow } from "../../replicas/studio/GoalRow";
import { StartDialog } from "../../replicas/studio/StartDialog";
import { StartupProgress } from "../../replicas/studio/StartupProgress";
import { PlanDocument } from "../../replicas/studio/StoryDocuments";
import { StudioWindow } from "../../replicas/studio/StudioWindow";
import { Transcript } from "../../replicas/transcript/Transcript";
import { ARTIFACTS, FRAMES, TASK_STARTUP_STEPS } from "../../sample/studio";
import { storySessions } from "../../sample/transcripts";
import {
  DEFAULT_GOAL,
  GENERATED_GOAL,
  GOAL_FILES,
  GOAL_SESSION,
  GOAL_TRANSCRIPT,
  type GoalModeTemplate,
  ORIGIN,
} from "./sample";
import "./view.css";

export function GoalModeView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="goal-mode"
      alt={`The session page of the task Open search with a keyboard shortcut, in Ready for dev. The Planner session is open, and its plan shows in the Artifacts tab. The visitor clicks Start Implementation. The dialog Start Builder session opens with the target branch origin/main, the model Vega 2 Pro on OpenCode, the MCP servers, two switches, Goal mode and Customize first message, and the buttons Cancel, Run in background, and Start session. The visitor turns Goal mode on. The Goal field opens with the default goal: implement the task as its description, spec, and plan define, until each requirement works, every required check passes, and the build is reported as completed. Customize first message goes away. The visitor clicks Generate goal. The button shows Generating goal, and Run in background and Start session are disabled until the goal is ready. A sharper goal replaces the text: Cmd+K on macOS and Ctrl+K on Windows and Linux open the search dialog, the shortcut does nothing with Shift, in a text field, in the note editor, or while another dialog is open, and the search tests pass. The visitor clicks Start session. The fields are disabled, and the button shows Starting. The dialog shows the startup steps, then the Builder session opens. A goal row shows above the composer: Goal, Active, and the first line of the goal, with Pause goal and Clear goal. The goal shows in the chat with the Goal chip, in place of a first message. The Builder reads the task, writes the hook and the app shell, and ends its turn. OpenCode starts the next turn by itself: the Builder writes the tests and runs them. In a third turn, the Builder runs lint and the type check, commits the change, and reports the build as completed. The goal row shows Complete in green, with only Clear goal. The task moves to AI Review.`}
      stock={
        <Stock name={"builder-dialog" satisfies GoalModeTemplate}>
          <StartDialog
            role="Builder"
            session={GOAL_SESSION}
            target="origin/main"
            goal
            goalText={DEFAULT_GOAL}
            progress={<StartupProgress origin={ORIGIN} steps={TASK_STARTUP_STEPS} />}
          />
        </Stock>
      }
    >
      <StudioWindow
        className="gm-window"
        frame={{ ...FRAMES.build, session: GOAL_SESSION }}
        keys={props.keys}
        panels={{
          document: (
            <ArtifactPanel labels={ARTIFACTS.plan}>
              <PlanDocument />
            </ArtifactPanel>
          ),
          diffs: <GitPanel files={GOAL_FILES} ahead={1} />,
        }}
        composer={{ goal: <GoalRow objective={GENERATED_GOAL} status="complete" /> }}
      >
        <Transcript
          sessions={[...storySessions([{ id: "planner", turns: 1 }]), GOAL_TRANSCRIPT]}
          shown={GOAL_TRANSCRIPT.id}
        />
      </StudioWindow>
    </SceneFrame>
  );
}
