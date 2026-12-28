// The data of a Kanban board in a view: the cards of each lane, with the task and the button or
// the session of each card.
import type { TaskKey } from "../../sample/tasks";
import type { CardAction, LaneId, Role, SessionStatus } from "../vocabulary";

/** The agent session of a card. */
type CardSession = { role: Role; status: SessionStatus };

/** The action group of a card: the button of its next step, or its running session. */
export type CardActionsData = {
  action?: CardAction | undefined;
  session?: CardSession | undefined;
  /**
   * The menu of the other actions of the task. Without a value, the card shows it as a planned
   * feature does: a Spec or a Planner step has no other action, and each later step has one.
   */
  menu?: boolean | undefined;
};

export type CardData = {
  task: TaskKey;
  /** The name that the scene of the view uses to find the card. */
  name?: string;
  action?: CardAction;
  session?: CardSession;
  menu?: boolean;
  /** The number of the pull request of the task. */
  pr?: number;
  /** The last QA review rejected the build. */
  rejected?: boolean;
  /**
   * The target branch holds the work of the task branch. The card shows the Merged badge and
   * proposes Close Task.
   */
  merged?: boolean;
  /**
   * The roles of the saved sessions that the card links to, in the order of the workflow, without
   * the role of its running session.
   */
  links?: readonly Role[];
};

/** The cards of a board by lane. A lane without cards is collapsed. */
export type BoardData = Partial<Record<LaneId, readonly CardData[]>>;
