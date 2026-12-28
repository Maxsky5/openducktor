// A session moves out of the way until later: the open sidebar next to a chat. The visitor snoozes
// the Builder from its row, and the Builder wakes when it asks a question. Sources:
// session-navigation-list.tsx, session-row-snooze-button.tsx, session-snooze-menu.tsx, and
// session-motion-scope.tsx in packages/frontend/src/components/layout/sidebar. The markup holds the
// last frame: the Builder is in Needs you, and the notification shows its question.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { SnoozeMenu } from "../../replicas/shell/SnoozeMenu";
import { Toast } from "../../replicas/shell/Toast";
import { ToastStack } from "../../replicas/shell/ToastStack";
import { Composer } from "../../replicas/studio/Composer";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { SessionWindow } from "../../replicas/studio/SessionWindow";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { AgentText } from "../../replicas/transcript/AgentText";
import { ToolRun } from "../../replicas/transcript/ToolRun";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { CHAT_TITLES } from "../../sample/chats";
import { TASKS } from "../../sample/tasks";
import {
  ASKED_NAV,
  CALLS,
  CHOICES,
  FINDING,
  MESSAGE,
  QUESTION,
  SESSION,
  type SnoozeTemplate,
} from "./sample";
import "./view.css";

export function SnoozeView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="snooze"
      alt={`The sidebar shows the sessions in the groups Needs you, Running, Recent, and Snoozed, next to an open chat. The Builder of the task ${TASKS.b8t1.title} runs at the top of Running. The visitor points to its row, and an alarm clock shows. The visitor selects the alarm clock, and a menu shows 1 hour, 3 hours, This evening, Tomorrow, and Next week with their wake times, then Indefinitely and Custom. The visitor selects Tomorrow, Fri 9:00 AM. The row glides down to Snoozed and shows an alarm clock and 19h. The Builder continues to run, and the chat moves up to the top of Running. Then the Builder asks a question. Its session wakes, and the row glides up to Needs you with the Question badge. A notification shows the question: ${QUESTION.body}`}
      stock={
        <Stock name={"menu" satisfies SnoozeTemplate}>
          <SnoozeMenu choices={CHOICES} />
        </Stock>
      }
    >
      <SessionWindow
        nav={ASKED_NAV}
        keys={props.keys}
        session={SESSION}
        pane="sidebar"
        className="nz-window"
        dialog={
          <ToastStack>
            <Toast {...QUESTION} />
          </ToastStack>
        }
      >
        <SessionPane
          header={<WorkspaceSessionHeader title={CHAT_TITLES.tags} />}
          chat={
            <>
              <UserMessage time={MESSAGE.time}>{MESSAGE.text}</UserMessage>
              <ToolRun calls={CALLS} folded />
              <AgentText row="finding">
                <p>{FINDING}</p>
              </AgentText>
            </>
          }
          composer={<Composer session={SESSION} keys={props.keys} activity="working" />}
        />
      </SessionWindow>
    </SceneFrame>
  );
}
